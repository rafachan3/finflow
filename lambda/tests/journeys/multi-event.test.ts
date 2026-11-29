import { describe, expect, it, vi } from "vitest";
import { golden } from "../golden/golden.js";
import { BUCKET, chat, gemini, labels, ledger, uploads, useJourneys } from "./harness.js";

vi.mock("../../src/config.js", async () => {
  const { journeyConfig } = await import("./harness.js");
  const config = journeyConfig();
  return { getConfig: async () => config, getDbUrl: async () => config.databaseUrl };
});

useJourneys();

const REVIEW = ["Confirm", "Discard", "Edit", "Fix date"];

/** The cells after the Item cell (`$`, Category, Bucket) of the card's row for this item. */
function rowOf(text: string, item: string): string[] | undefined {
  // Only a table row has cells: the description line can carry the same name.
  const row = text.split("\n").find((l) => l.includes(" | ") && l.split(" | ")[0].split(" / ")[0] === item);
  return row?.split(" | ").slice(1);
}

describe("several purchases in one message", () => {
  it("two stores become two labelled cards, each saved on its own Confirm", async () => {
    gemini.extract = golden("two-stores").recorded;
    await chat.text("3 at Dollar Corner and 5 at Acme Mart Pharmacy");

    const [first, second] = chat.replies();
    expect(chat.replies()).toHaveLength(2);
    expect(first.text.split("\n")[0]).toBe("Dollar Corner · $3.00 (1 of 2)");
    expect(second.text.split("\n")[0]).toBe("Acme Mart Pharmacy · $5.00 (2 of 2)");
    expect(labels(first)).toEqual(REVIEW);
    expect(labels(second)).toEqual(REVIEW);

    await chat.tap(first, "Confirm");
    await chat.tap(second, "Confirm");
    expect(chat.acks()).toEqual(["Saved: Dollar Corner · $3.00.", "Saved: Acme Mart Pharmacy · $5.00."]);
    const saved = await ledger.transactions();
    expect(saved.map((t) => t.amount)).toEqual(["3.00", "5.00"]);
  });

  it("discarding the second of two cards says which one, in the toast and the chat", async () => {
    gemini.extract = golden("two-stores").recorded;
    await chat.text("3 at Dollar Corner and 5 at Acme Mart Pharmacy");

    await chat.tap(chat.replies()[1], "Discard");
    expect(chat.acks()).toEqual(["Discarded: Acme Mart Pharmacy · $5.00."]);
    expect(chat.last().text).toBe("Discarded: Acme Mart Pharmacy · $5.00.");
  });

  it("two items at one store stay one card with two lines", async () => {
    const recorded = golden("same-place-lines").recorded as {
      events: { items: object[] }[];
    };
    const [event] = recorded.events;
    gemini.extract = {
      events: [{ ...event, items: [{ ...event.items[0], bucket: "needs" }, event.items[1]] }],
    };
    await chat.text("a burger 16.00 and a poutine 6.00 from Maple Burger on DoorDash");

    expect(chat.replies()).toHaveLength(1);
    const card = chat.last();
    expect(card.text).not.toMatch(/of \d\)/);
    // The recording's service fee and tip are shared into the two lines.
    expect(rowOf(card.text, "Burger")?.[0]).toBe("21.31");
    expect(rowOf(card.text, "Poutine")?.[0]).toBe("7.99");

    await chat.tap(card, "Confirm");
    expect(await ledger.transactions()).toMatchObject([{ amount: "29.30", lines: 2 }]);
    expect(await ledger.items()).toMatchObject([
      { description: "Burger", bucket: "needs" },
      { description: "Poutine", bucket: "wants" },
    ]);
  });

  it("two items with no place stay one card with two lines", async () => {
    gemini.extract = golden("no-place-lines").recorded;
    await chat.text("12 lunch and 4 coffee");

    expect(chat.replies()).toHaveLength(1);
    await chat.tap(chat.last(), "Confirm");
    expect(await ledger.transactions()).toMatchObject([{ amount: "16.00", lines: 2 }]);
  });

  it("a message mixing funders gives one card per funder, each header the sum of its own lines, and warns on a replaced total", async () => {
    const [event] = (golden("no-place-lines").recorded as { events: { items: object[] }[] }).events;
    const [meal, drink] = event.items;
    const line = (base: object, description: string, amount: string) => ({ ...base, description, amount });
    // The #96 answer: the message's total leaked onto the card another person paid for.
    gemini.extract = {
      events: [
        {
          ...event,
          date: "2026-08-18",
          funded_by: "family",
          description: "Fees",
          amount: "126.00",
          items: [line(meal, "Fee A", "20.00"), line(meal, "Fee B", "100.00")],
        },
        {
          ...event,
          date: "2026-08-18",
          funded_by: null,
          description: "Coffee and snack",
          amount: "6.00",
          items: [line(drink, "Coffee", "4.00"), line(meal, "Snack", "2.00")],
        },
      ],
    };
    await chat.text("On 18 Aug: 20 Fee A and 100 Fee B funded by another person, 4 coffee, 2 snack");

    const [first, second] = chat.replies();
    expect(chat.replies()).toHaveLength(2);
    expect(first.text.split("\n")[0]).toBe("Fees · $120.00 (1 of 2)");
    const [{ funded_by: funder }] = (gemini.extract as { events: { funded_by: string }[] }).events;
    expect(first.text.split("\n")[1]).toContain(` · paid by ${funder} · `);
    expect(second.text.split("\n")[0]).toBe("Coffee and snack · $6.00 (2 of 2)");
    expect(first.text + second.text).not.toContain("✗");
    expect(first.text).toContain("! total 126.00 included 6.00 from the other funder's card; using 120.00");
    expect(second.text).not.toContain("! total");
    expect(labels(first)).toEqual(REVIEW);
    expect(labels(second)).toEqual(REVIEW);

    await chat.tap(first, "Confirm");
    await chat.tap(second, "Confirm");
    expect(await ledger.transactions()).toMatchObject([
      { funder: "family", amount: "120.00", lines: 2 },
      { funder: "self", amount: "6.00", lines: 2 },
    ]);
  });

  it("a mixed-funder header that matches no other funder's lines cannot be confirmed", async () => {
    const [event] = (golden("no-place-lines").recorded as { events: { items: object[] }[] }).events;
    gemini.extract = {
      events: [
        { ...event, funded_by: "family", amount: "17.00" },
        { ...event, funded_by: null, description: "Snack", amount: "2.00", items: [{ ...event.items[0], description: "Snack", amount: "2.00" }] },
      ],
    };
    await chat.text("12 lunch and 4 coffee funded by another person, 2 snack");

    const [first] = chat.replies();
    expect(labels(first)).not.toContain("Confirm");
    expect(first.text).toContain("✗ lines sum 16.00 != header 17.00");
    expect(await ledger.ingestions()).toHaveLength(1);
  });

  it("a purchase and a paycheque become an expense card and an income card", async () => {
    gemini.extract = golden("expense-and-income").recorded;
    await chat.text("groceries at Acme Mart Wholesale 40, and got paid 200 salary");

    const [expense, income] = chat.replies();
    expect(expense.text).toMatch(/^.* \(1 of 2\)\nExpense · /);
    expect(income.text).toMatch(/^.* \(2 of 2\)\nIncome · /);
    expect(income.text.split("\n")[1]).toContain(" · from Salary · ");

    await chat.tap(expense, "Confirm");
    await chat.tap(income, "Confirm");
    expect(await ledger.transactions()).toMatchObject([
      { type: "expense", amount: "40.00", funder: "self", lines: 1 },
      { type: "income", amount: "200.00", income_source: "Salary", funder: null, lines: 0 },
    ]);
  });

  it("a receipt with a caption purchase becomes two cards sharing one archived photo", async () => {
    gemini.extract = golden("receipt-with-caption").recorded;
    await chat.photo("also 5 at Corner Pharmacy");

    expect(chat.replies()).toHaveLength(2);
    const rows = await ledger.ingestions();
    expect(rows.map((r) => [r.event_index, r.source])).toEqual([
      [0, "photo"],
      [1, "photo"],
    ]);
    expect(uploads()).toEqual([
      expect.objectContaining({ Bucket: BUCKET, Key: rows[0].media_path, ContentType: "image/jpeg" }),
    ]);
    expect(rows[1].media_path).toBe(rows[0].media_path);
  });

  const caption = () => {
    const [receipt, pharmacy] = (golden("receipt-with-caption").recorded as { events: Record<string, unknown>[] }).events;
    return { receipt, pharmacy, noItems: { ...pharmacy, date: "2026-10-25", items: [] } };
  };
  const kinds = () => gemini.calls.map((c) => c.kind);

  it("a caption purchase the reader gave no items is read again, and its card has the real category and no warning", async () => {
    const { receipt, pharmacy, noItems } = caption();
    gemini.extract = { events: [receipt, noItems] };
    gemini.reask = { events: [{ ...pharmacy, date: "2026-10-25" }] };
    await chat.photo("also 5 at Corner Pharmacy");

    expect(kinds()).toEqual(["extract", "reask"]);
    const [, card] = chat.replies();
    expect(labels(card)).toEqual(REVIEW);
    expect(rowOf(card.text, "Pharmacy items")?.slice(0, 2)).toEqual(["5.00", "Medical"]);
    expect(card.text).not.toContain("the reader gave no items");
    expect(card.text).not.toContain("✗");

    await chat.tap(card, "Confirm");
    expect(await ledger.transactions()).toMatchObject([{ type: "expense", amount: "5.00", lines: 1 }]);
  });

  it("a caption purchase still has no items after the re-ask fails: a confirmable card with the one warning, and one Edit fixes its category", async () => {
    const { receipt, pharmacy, noItems } = caption();
    gemini.extract = { events: [receipt, noItems] };
    gemini.reaskFails = true;
    await chat.photo("also 5 at Corner Pharmacy");

    expect(kinds()).toEqual(["extract", "reask", "reask", "reask"]);
    const [, card] = chat.replies();
    expect(labels(card)).toEqual(REVIEW);
    const warnings = card.text.split("\n").filter((l) => l.startsWith("! the reader gave no items"));
    expect(warnings).toEqual([
      "! the reader gave no items for this purchase; one item was made from its total: check its category",
    ]);
    expect(rowOf(card.text, "Corner Pharmacy purchase")).toEqual(["5.00", "Other shopping", "wants"]);
    expect(card.text).not.toContain("✗");

    await chat.tap(card, "Edit");
    gemini.patch = {
      ...noItems,
      items: [{ ...(pharmacy.items as object[])[0], description: "Pharmacy items", amount: "5.00" }],
    };
    await chat.text("it was medicine");
    const fixed = chat.last();
    expect(rowOf(fixed.text, "Pharmacy items")?.[1]).toBe("Medical");
    expect(fixed.text).not.toContain("the reader gave no items");

    await chat.tap(fixed, "Confirm");
    expect(await ledger.transactions()).toMatchObject([{ type: "expense", amount: "5.00", lines: 1 }]);
  });

  it("the warning stays through an Edit that leaves the made-up category alone, and goes when the category changes", async () => {
    const { receipt, pharmacy, noItems } = caption();
    gemini.extract = { events: [receipt, noItems] };
    gemini.reaskFails = true;
    await chat.photo("also 5 at Corner Pharmacy");

    const made = {
      description: "Corner Pharmacy purchase",
      price: "5.00",
      taxable: false,
      category: "Shopping",
      subcategory: "Other shopping",
      item_type: null,
      tags: [],
      bucket_why: "no items were read; defaulted to wants",
      bucket: "wants",
    };
    await chat.tap(chat.replies()[1], "Edit");
    gemini.patch = { ...noItems, notes: "needed it today", items: [made] };
    await chat.text("add a note: needed it today");
    const edited = chat.last();
    expect(edited.text.split("\n")).toContain("📝 needed it today");
    expect(edited.text).toContain("! the reader gave no items for this purchase; one item was made from its total: check its category");

    await chat.tap(edited, "Edit");
    gemini.patch = { ...noItems, items: [{ ...made, category: "Health and wellness", subcategory: "Medical" }] };
    await chat.text("it was medicine");
    expect(rowOf(chat.last().text, "Corner Pharmacy purchase")?.[1]).toBe("Medical");
    expect(chat.last().text).not.toContain("the reader gave no items");
  });

  it("an ordinary answer makes one Gemini call, so a receipt with a caption purchase is not read again", async () => {
    gemini.extract = golden("receipt-with-caption").recorded;
    await chat.photo("also 5 at Corner Pharmacy");

    expect(kinds()).toEqual(["extract"]);
    expect(chat.replies()).toHaveLength(2);
  });

  it("an event that fails checks is shown without buttons and is not saved", async () => {
    const [good, other] = (golden("two-stores").recorded as { events: object[] }).events;
    gemini.extract = {
      events: [good, { ...other, items: [{ ...(other as { items: object[] }).items[0], subcategory: "Not a subcategory" }] }],
    };
    await chat.text("3 at Dollar Corner and 5 at Acme Mart Pharmacy");

    const [first, second] = chat.replies();
    expect(labels(first)).toEqual(REVIEW);
    expect(second.buttons).toEqual([]);
    expect(second.text).toContain("✗ unknown Health and wellness / Not a subcategory");
    expect(await ledger.ingestions()).toHaveLength(1);
  });

  it("Telegram resending the same message saves nothing new and sends no new cards", async () => {
    gemini.extract = golden("two-stores").recorded;
    await chat.text("3 at Dollar Corner and 5 at Acme Mart Pharmacy");
    const result = await chat.retry();

    expect(result.body).toBe("duplicate");
    expect(chat.replies()).toHaveLength(2);
    expect(await ledger.ingestions()).toHaveLength(2);
  });
});
