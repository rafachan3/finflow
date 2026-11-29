import { describe, expect, it, vi } from "vitest";
import { golden } from "../golden/golden.js";
import { sql } from "../integration/db-helpers.js";
import { chat, gemini, labels, ledger, shownDate, useJourneys } from "./harness.js";

vi.mock("../../src/config.js", async () => {
  const { journeyConfig } = await import("./harness.js");
  const config = journeyConfig();
  return { getConfig: async () => config, getDbUrl: async () => config.databaseUrl };
});

useJourneys();

const REVIEW = ["Confirm", "Discard", "Edit", "Fix date"];
const TABLE = "Item | $ | Category | Bucket";
const LUNCH = "14 lunch at Sandwich Shop on Oct 25, didnt pak it, was to tierd, my lunch i mean";

async function lunch() {
  gemini.extract = golden("text-with-note").recorded;
  await chat.text(LUNCH);
  return chat.last();
}

/** A lunch card that Telegram refused as rich, so it went out as plain text. */
async function plainLunch() {
  chat.failNextSends(1);
  return lunch();
}

describe("the confirmation card", () => {
  it("a purchase's card is a rich message: title, details, tags, note, one row per item with its own tags and note, the checks, and the bucket reasons", async () => {
    const receipt = golden("receipt-line-tag");
    gemini.extract = receipt.recorded;
    await chat.photo((receipt.input as { caption: string }).caption);

    const card = chat.last();
    expect(card.rich).toBe(true);
    expect(labels(card)).toEqual(REVIEW);
    const lines = card.text.split("\n");
    expect(lines.slice(0, 5)).toEqual([
      "Pinewood Grocer · $18.59",
      `Expense · ${shownDate("2026-10-25")} · Supermarket · paid by you · not recurring`,
      "🏷 Travel",
      "📝 we left before sunrise",
      TABLE,
    ]);
    const bananas =
      "Bananas / 🏷 Partner / 📝 she skipped breakfast | 1.95 | Groceries › Ingredients & Staples | wants";
    expect(lines.filter((l) => l === bananas)).toHaveLength(1);
    expect(lines.filter((l) => l !== bananas && (l.includes("🏷 Partner") || l.includes("📝 she skipped breakfast")))).toEqual([]);
    // After the checks line come the `!` warnings (Pinewood Grocer is not in the lookup), then the reasons block.
    const checks = lines.findIndex((l) => l.startsWith("✓ "));
    expect(lines[checks]).toMatch(/ = 18\.59 · ✓ categories · ✓ buckets$/);
    const why = lines.indexOf("Why these buckets");
    expect(why).toBeGreaterThan(checks);
    expect(lines.slice(checks + 1, why).every((l) => l.startsWith("! "))).toBe(true);
    const reasons = lines.slice(why + 1).filter(Boolean);
    expect(reasons.length).toBeGreaterThan(0);
    expect(reasons.every((l) => / · (needs|wants): /.test(l))).toBe(true);
    expect(card.html).toContain("<details>");
    expect(card.html).not.toContain("<details open");

    await chat.tap(card, "Confirm");
    expect(await ledger.transactions()).toHaveLength(1);
    expect(labels(chat.current(card))).toEqual(["✅ Saved"]);
    expect(chat.current(card).text).toBe(card.text);
  });

  it("Gemini's bucket reasons are kept off the item rows, one tap away", async () => {
    const receipt = golden("receipt-line-tag");
    gemini.extract = receipt.recorded;
    await chat.photo((receipt.input as { caption: string }).caption);

    const lines = chat.last().text.split("\n");
    const why = lines.indexOf("Why these buckets");
    expect(why).toBeGreaterThan(0);
    const reason = "default bucket for Groceries has no hint";
    expect(lines.slice(0, why).filter((l) => l.includes(reason))).toEqual([]);
    const items = (await sql<{ extraction: { items: { bucket_why?: string }[] } }>("select extraction from ingestions"))[0]!.extraction.items;
    const withReason = items.filter((i) => i.bucket_why);
    expect(withReason.length).toBeGreaterThan(0);
    expect(lines.slice(why + 1).filter((l) => l.includes(reason))).toHaveLength(withReason.filter((i) => i.bucket_why === reason).length);
    expect(lines.slice(why + 1).filter((l) => / · (needs|wants): /.test(l))).toHaveLength(withReason.length);
  });

  it("a plain fallback card keeps Gemini's bucket reasons under their items", async () => {
    const receipt = golden("receipt-line-tag");
    gemini.extract = receipt.recorded;
    chat.failNextSends(1);
    await chat.photo((receipt.input as { caption: string }).caption);

    const plain = chat.last();
    expect(plain.rich).toBeUndefined();
    expect(plain.text.split("\n")).toContain("  default bucket for Groceries has no hint");
    expect(plain.text).not.toContain("Why these buckets");
  });

  it("an income card and a transfer card show no item table", async () => {
    gemini.extract = golden("expense-and-income").recorded;
    await chat.text("groceries at Acme Mart Wholesale 40, and got paid 200 salary");
    const income = chat.last();
    expect(income.text).toContain("from Salary");
    expect(income.text.split("\n")).not.toContain(TABLE);

    const [, withdrawal] = (golden("transfer-withdrawal").recorded as { events: object[] }).events;
    gemini.extract = { events: [withdrawal] };
    await chat.text("took 200 out of my emergency fund on Oct 27");
    const transfer = chat.last();
    expect(transfer.text).toContain("Emergency fund → chequing");
    expect(transfer.text.split("\n")).not.toContain(TABLE);
  });

  it("a purchase with &, < or > in its text still gets its rich card", async () => {
    const [event] = (golden("text-with-note").recorded as { events: object[] }).events;
    gemini.extract = {
      events: [{ ...event, merchant: "Acme Mart", description: "Snacks & <drinks>", notes: "cheaper than 2 > 1 deals" }],
    };
    await chat.text("14 snacks and drinks at Acme Mart on Oct 25");

    const card = chat.last();
    expect(card.rich).toBe(true);
    expect(card.text).toContain("Snacks & <drinks>");
    expect(card.text).toContain("📝 cheaper than 2 > 1 deals");
  });

  it("if Telegram refuses the rich card, today's plain card arrives and Confirm saves it", async () => {
    const error = vi.spyOn(console, "error");
    try {
      const card = await plainLunch();
      expect(card.rich).toBeUndefined();
      expect(card.text.split("\n")[0]).toBe("Expense · 2026-10-25 · CAD 14.00");
      expect(labels(card)).toEqual(REVIEW);
      expect(error).toHaveBeenCalledWith("rich card refused", expect.anything());

      await chat.tap(card, "Confirm");
      expect(await ledger.transactions()).toHaveLength(1);
      expect(labels(chat.current(card))).toEqual(["✅ Saved"]);
      expect((await ledger.ingestions())[0].card_message_id).toBe(card.messageId);
    } finally {
      error.mockRestore();
    }
  });

  it("a rich card send that gets no answer is not repeated as plain text, and /pending brings it back", async () => {
    chat.dropNextSends(1);
    gemini.extract = golden("text-with-note").recorded;
    await chat.text(LUNCH);
    expect(chat.attempts("sendRichMessage")).toBe(1);
    expect(chat.replies()).toEqual([]);
    expect(chat.calls("sendMessage")).toEqual([]);
    expect((await ledger.ingestions())[0].card_message_id).toBeNull();

    await chat.text("/pending");
    const resent = chat.replies().find((r) => r.rich);
    expect(resent).toBeDefined();
    expect(labels(resent!)).toContain("Confirm");
  });

  it("a rich card answered with a 5xx is not repeated as plain text", async () => {
    // A gateway error may come after Telegram delivered the card.
    chat.failNextSends(1, 502);
    gemini.extract = golden("text-with-note").recorded;
    await chat.text(LUNCH);
    expect(chat.attempts("sendRichMessage")).toBe(1);
    expect(chat.attempts("sendMessage")).toBe(0);
    expect(chat.replies()).toEqual([]);
    expect((await ledger.ingestions())[0].card_message_id).toBeNull();
  });

  it("a plain card from before the rich card confirms in place and keeps its text", async () => {
    const card = await plainLunch();
    await chat.tap(card, "Confirm");
    expect(chat.current(card).text).toBe(card.text);
    expect(chat.current(card).rich).toBeUndefined();
    expect(labels(chat.current(card))).toEqual(["✅ Saved"]);

    chat.failNextSends(1);
    gemini.extract = golden("no-place-lines").recorded;
    await chat.text("12 lunch and 4 coffee");
    const second = chat.last();
    expect(second.rich).toBeUndefined();
    await chat.tap(second, "Discard");
    expect((await ledger.ingestions())[1].status).toBe("discarded");
    expect(chat.acks().at(-1)).toMatch(/^Discarded: /);
  });

  it("Fix date, Edit and Keep as is on a plain card bring back a rich card", async () => {
    const a = await plainLunch();
    expect(a.rich).toBeUndefined();
    await chat.tap(a, "Fix date");
    await chat.text("2026-10-20");
    expect(chat.last().rich).toBe(true);
    expect(chat.last().messageId).not.toBe(a.messageId);
    expect(labels(chat.current(a))).toEqual([]);

    const b = await plainLunch();
    expect(b.rich).toBeUndefined();
    await chat.tap(b, "Edit");
    gemini.patch = golden("edit-amount").recorded;
    await chat.text("it was 14.50");
    expect(chat.last().rich).toBe(true);
    expect(chat.last().text.split("\n")[0]).toBe("Sandwich Shop · $14.50");

    const c = await plainLunch();
    expect(c.rich).toBeUndefined();
    await chat.tap(c, "Fix date");
    await chat.tap(chat.last(), "Keep as is");
    expect(chat.last().rich).toBe(true);
    expect(labels(chat.last())).toEqual(REVIEW);
  });
});
