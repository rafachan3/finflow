import { beforeEach, describe, expect, it, vi } from "vitest";
import * as cardModule from "../../src/card.js";
import { GEMINI_FALLBACK_MODEL, GEMINI_LITE_MODEL, GEMINI_MODEL } from "../../src/gemini.js";
import type { Extraction } from "../../src/extraction.js";
import { golden } from "../golden/golden.js";
import { sql, withClient } from "../integration/db-helpers.js";
import {
  chat,
  gemini,
  labels,
  ledger,
  shownDate,
  takeTelegramRejections,
  todayToronto,
  useJourneys,
  whileGeminiHangs,
  type Reply,
} from "./harness.js";

vi.mock("../../src/config.js", async () => {
  const { journeyConfig } = await import("./harness.js");
  const config = journeyConfig();
  return { getConfig: async () => config, getDbUrl: async () => config.databaseUrl };
});

useJourneys();
beforeEach(() => chat.topicMode(true));

// The corrected lunch card's title and details line.
const LUNCH_1450 = ["Sandwich Shop · $14.50", `Expense · ${shownDate("2026-10-25")} · Fast Food · paid by you · not recurring`];
const TOPIC_HAS_TWO =
  "This topic holds two purchases, so I can't tell which one to change. Reply to its first card to change that one; the other card has its own Edit button.";
const ALL_MODELS = [GEMINI_MODEL, GEMINI_FALLBACK_MODEL, GEMINI_LITE_MODEL];

async function lunchCard(): Promise<Reply> {
  gemini.extract = golden("text-with-note").recorded;
  await chat.text("14 lunch at Sandwich Shop on Oct 25, didnt pak it, was to tierd, my lunch i mean");
  return chat.last();
}

/** Each ingestion's stored extraction, oldest first. */
async function extractions(): Promise<Extraction[]> {
  const rows = await sql<{ extraction: Extraction }>("select extraction from ingestions order by created_at, event_index");
  return rows.map((r) => r.extraction);
}

/** The bot's latest message in this topic. */
function lastIn(thread: number): Reply {
  return chat.replies().filter((r) => r.thread === thread).at(-1)!;
}

const CHANGING = "✏️ What's changing";
const TABLE_HEAD = [CHANGING, "Item | Field | Before | After", "— | Amount | $14.00 | $14.50", "Sub | Amount | 14.00 | 14.50"];
// The saved lunch's note is the one the text-with-note golden read.
const NOTE_ROW = "— | Note | I was too tired and didn't pack my lunch. | paid at the counter";

/** Every What's changing table the bot sent in this topic, as sent. */
function tablesIn(thread: number): Reply[] {
  return chat.replies().filter((r) => r.thread === thread && r.text.split("\n")[0] === CHANGING);
}

/** The latest What's changing table in this topic, as sent; read it through chat.current() after taps. */
function changesIn(thread: number): Reply {
  return tablesIn(thread).at(-1)!;
}

describe("correcting an unsaved card by writing in its topic", () => {
  it("a reply to an unsaved card corrects it in place: same message, buttons kept, topic renamed", async () => {
    const card = await lunchCard();
    const sends = chat.calls("sendMessage").length;
    gemini.patch = golden("edit-amount").recorded;

    await chat.reply(card, "it was 14.50");

    expect(chat.current(card).text.split("\n").slice(0, 2)).toEqual(LUNCH_1450);
    expect(chat.current(card).rich).toBe(true);
    expect(labels(chat.current(card))).toEqual(labels(card));
    expect(chat.calls("sendRichMessage")).toHaveLength(1);
    expect(chat.calls("sendMessage")).toHaveLength(sends);
    expect(chat.topicName(card.thread!)).toBe("Sandwich Shop · $14.50");
    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "👍"]);

    await chat.tap(chat.current(card), "Confirm");
    expect(await ledger.transactions()).toMatchObject([{ amount: "14.50" }]);
  });

  it("a text in the purchase's topic without a reply corrects it the same way", async () => {
    const card = await lunchCard();
    const sends = chat.calls("sendMessage").length;
    gemini.patch = golden("edit-amount").recorded;

    await chat.inTopic(card.thread!).text("it was 14.50");

    expect(chat.current(card).text.split("\n").slice(0, 2)).toEqual(LUNCH_1450);
    expect(chat.current(card).rich).toBe(true);
    expect(labels(chat.current(card))).toEqual(labels(card));
    expect(chat.calls("sendRichMessage")).toHaveLength(1);
    expect(chat.calls("sendMessage")).toHaveLength(sends);
    expect(chat.topicName(card.thread!)).toBe("Sandwich Shop · $14.50");
    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "👍"]);

    await chat.tap(chat.current(card), "Confirm");
    expect(await ledger.transactions()).toMatchObject([{ amount: "14.50" }]);
  });

  it("a voice note in the purchase's topic is transcribed and corrects it", async () => {
    const card = await lunchCard();
    gemini.transcript = "it was 14.50";
    gemini.patch = golden("edit-amount").recorded;

    await chat.inTopic(card.thread!).voice();

    expect(chat.current(card).text.split("\n").slice(0, 2)).toEqual(LUNCH_1450);
    expect(gemini.lastUserText[1]).toBe("it was 14.50");
  });

  it("a correction that fails its checks leaves the card as it was", async () => {
    const card = await lunchCard();
    const patched = golden("edit-amount").recorded as { amount: string };
    gemini.patch = { ...patched, amount: "99.00" };

    await chat.inTopic(card.thread!).text("it was 99");

    expect(chat.current(card).text).toBe(card.text);
    expect(labels(chat.current(card))).toEqual(labels(card));
    expect(chat.last().rich).toBeUndefined();
    expect(chat.last().text).toContain("✗");
    expect(chat.last().buttons).toEqual([]);
    expect((await extractions())[0].amount).toBe("14.00");
    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "😢"]);
  });

  it("Telegram resending a correction applies it once", async () => {
    const card = await lunchCard();
    gemini.patch = golden("edit-amount").recorded;
    await chat.inTopic(card.thread!).text("it was 14.50");
    gemini.patch = golden("edit-tip").recorded;
    const n = gemini.calls.length;

    await chat.retry();

    expect(gemini.calls).toHaveLength(n);
    expect(chat.current(card).text.split("\n")[0]).toBe("Sandwich Shop · $14.50");
    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "👍", "👍"]);
  });

  it("Telegram resending the purchase's own message in its topic is not a correction", async () => {
    const card = await lunchCard();
    const sends = chat.calls("sendMessage").length + chat.calls("sendRichMessage").length;

    await chat.retry();

    expect(gemini.calls.filter((c) => c.kind === "patch")).toEqual([]);
    expect(chat.calls("sendMessage").length + chat.calls("sendRichMessage").length).toBe(sends);
    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "👍", "👀", "👍"]);
    expect(chat.current(card)).toEqual(card);
  });

  it("a correction racing Confirm never changes the saved purchase", async () => {
    const card = await lunchCard();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      gemini.patch = golden("edit-amount").recorded;
      gemini.hang = new Set([GEMINI_MODEL]);
      const slow = chat.inTopic(card.thread!).text("it was 14.50");
      while (gemini.hanging === 0) await new Promise((resolve) => setImmediate(resolve));
      await chat.tap(card, "Confirm");
      const answer = await whileGeminiHangs(slow);

      expect(answer.statusCode).toBe(200);
      expect(await ledger.transactions()).toMatchObject([{ amount: "14.00" }]);
      // It is offered for the saved purchase, with no second Gemini call: its table, then its card.
      const [table, fix] = chat.replies().filter((r) => r.thread === card.thread).slice(-2);
      expect(table.text.split("\n")).toContain("— | Amount | $14.00 | $14.50");
      expect(fix).toEqual(lastIn(card.thread!));
      expect(fix.text.split("\n")[0]).toBe("Sandwich Shop · $14.50");
      // Two patch requests: the hung model and the one that answered. The race adds none.
      expect(gemini.calls.filter((c) => c.kind === "patch")).toHaveLength(2);
      expect(chat.reactions(chat.lastOwnMessage()).at(-1)).toBe("👍");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a correction racing Discard changes nothing and sends nothing into the deleted topic", async () => {
    const card = await lunchCard();
    const errors = vi.spyOn(console, "error");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      gemini.patch = golden("edit-amount").recorded;
      gemini.hang = new Set([GEMINI_MODEL]);
      const slow = chat.inTopic(card.thread!).text("it was 14.50");
      while (gemini.hanging === 0) await new Promise((resolve) => setImmediate(resolve));
      await chat.tap(card, "Discard");
      const replies = chat.replies().length;
      const answer = await whileGeminiHangs(slow);

      expect(answer.statusCode).toBe(200);
      expect(chat.topicExists(card.thread!)).toBe(false);
      expect(chat.replies()).toHaveLength(replies);
      expect(takeTelegramRejections()).toEqual(["sendMessage: message thread not found"]);
      expect(errors.mock.calls.map((c) => c[0])).toContain("correction reply error");
      expect(await ledger.ingestions()).toMatchObject([{ status: "discarded" }]);
      expect((await extractions())[0].amount).toBe("14.00");
      expect(await ledger.transactions()).toEqual([]);
    } finally {
      vi.useRealTimers();
      errors.mockRestore();
    }
  });

  it("a correction overtaken by another one is not applied and asks to be sent again", async () => {
    const card = await lunchCard();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const patched = golden("edit-amount").recorded as Extraction;
      gemini.patch = { ...patched, amount: "15.00", items: [{ ...patched.items[0], amount: "15.00" }] };
      gemini.hang = new Set([GEMINI_MODEL]);
      const slow = chat.inTopic(card.thread!).text("it was 15");
      const slowId = chat.lastOwnMessage();
      while (gemini.hanging === 0) await new Promise((resolve) => setImmediate(resolve));
      gemini.hang = new Set();
      gemini.patch = patched;
      await chat.inTopic(card.thread!).text("it was 14.50");
      gemini.patch = { ...patched, amount: "15.00", items: [{ ...patched.items[0], amount: "15.00" }] };
      await whileGeminiHangs(slow);

      expect(chat.current(card).text.split("\n").slice(0, 2)).toEqual(LUNCH_1450);
      expect((await extractions())[0].amount).toBe("14.50");
      expect(lastIn(card.thread!).text).toBe("That card changed while I was reading your message. Send the change again.");
      expect(chat.reactions(slowId)).toEqual(["👀", "😢"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Telegram resending a correction while the first delivery still waits applies it once", async () => {
    const card = await lunchCard();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      gemini.patch = golden("edit-amount").recorded;
      gemini.hang = new Set([GEMINI_MODEL]);
      const slow = chat.inTopic(card.thread!).text("it was 14.50");
      const slowId = chat.lastOwnMessage();
      while (gemini.hanging === 0) await new Promise((resolve) => setImmediate(resolve));
      gemini.hang = new Set();
      await chat.retry();
      const replies = chat.replies().length;
      await whileGeminiHangs(slow);

      expect(chat.current(card).text.split("\n").slice(0, 2)).toEqual(LUNCH_1450);
      expect(chat.replies()).toHaveLength(replies);
      expect(chat.reactions(slowId)).toEqual(["👀", "👀", "👍", "👍"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a later Edit or Fix date keeps the mark that stops a resent correction applying twice", async () => {
    const card = await lunchCard();
    gemini.patch = golden("edit-amount").recorded;
    await chat.inTopic(card.thread!).text("it was 14.50");
    const mark = (await extractions())[0].correction_update_id;
    expect(mark).toBeGreaterThan(0);

    await chat.oldButton(chat.current(card), "Edit");
    await chat.inTopic(card.thread!).text("it was 14.50");
    expect((await extractions())[0].correction_update_id).toBe(mark);

    const [{ id }] = await ledger.ingestions();
    await chat.press(chat.last(), `f:${id}`);
    await chat.inTopic(card.thread!).text("2026-10-24");
    expect((await extractions())[0]).toMatchObject({ date: "2026-10-24", correction_update_id: mark });
  });

  it("a Gemini failure on a correction leaves the card and says so", async () => {
    const card = await lunchCard();
    gemini.overloaded = new Set(ALL_MODELS);

    await chat.inTopic(card.thread!).text("it was 14.50");

    expect(chat.last().text).toBe("Gemini is overloaded right now. Send it again in a minute.");
    expect(chat.last().thread).toBe(card.thread);
    expect(chat.last().buttons).toEqual([]);
    expect(chat.current(card)).toEqual(card);
    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "😢"]);
  });

  it("if Telegram refuses the in-place edit, the corrected card is sent anew and the old one loses its buttons", async () => {
    const card = await lunchCard();
    gemini.patch = golden("edit-amount").recorded;
    chat.failNextEdits(1);

    await chat.inTopic(card.thread!).text("it was 14.50");

    const fresh = chat.last();
    expect(fresh.messageId).not.toBe(card.messageId);
    expect(fresh.rich).toBe(true);
    expect(fresh.thread).toBe(card.thread);
    expect(fresh.text.split("\n").slice(0, 2)).toEqual(LUNCH_1450);
    expect(labels(fresh)).toEqual(labels(card));
    expect(labels(chat.current(card))).toEqual([]);
    expect((await ledger.ingestions())[0].card_message_id).toBe(fresh.messageId);
  });

  it("an in-place edit that gets no answer is not resent, and /pending brings the card back", async () => {
    const card = await lunchCard();
    gemini.patch = golden("edit-amount").recorded;
    chat.dropNextEdits(1);
    const sends = chat.attempts("sendMessage") + chat.attempts("sendRichMessage");

    await chat.inTopic(card.thread!).text("it was 14.50");

    expect(chat.attempts("sendMessage") + chat.attempts("sendRichMessage")).toBe(sends);
    expect((await ledger.ingestions())[0].card_message_id).toBeNull();
    expect(chat.reactions(chat.lastOwnMessage()).at(-1)).toBe("👍");

    await chat.text("/pending");
    const resent = chat.replies().filter((r) => r.rich && r.thread === card.thread).at(-1)!;
    expect(resent.messageId).not.toBe(card.messageId);
    expect(resent.text.split("\n").slice(0, 2)).toEqual(LUNCH_1450);
  });

  it("a date written alone in the purchase's topic sets its date with no Gemini call", async () => {
    gemini.extract = golden("receipt-no-date").recorded;
    await chat.photo();
    const card = chat.last();
    expect(labels(card)).not.toContain("Confirm");
    const n = gemini.calls.length;

    await chat.inTopic(card.thread!).text("2026-10-20");

    expect(gemini.calls).toHaveLength(n);
    expect(chat.current(card).text.split("\n")[1]).toContain(` · ${shownDate("2026-10-20")} · `);
    expect(labels(chat.current(card))).toContain("Confirm");
    const [row] = await sql<{ status: string; date_source: string }>(
      "select status, extraction->>'date_source' as date_source from ingestions",
    );
    expect(row).toEqual({ status: "pending", date_source: "fix" });
    expect(chat.reactions(chat.lastOwnMessage())).toEqual([]);

    // A resend of the date message neither reacts nor edits the card again.
    const edits = chat.calls("editMessageText").length;
    await chat.retry();
    expect(gemini.calls).toHaveLength(n);
    expect(chat.calls("editMessageText")).toHaveLength(edits);
    expect(chat.reactions(chat.lastOwnMessage())).toEqual([]);

    const lunch = await lunchCard();
    const calls = gemini.calls.length;
    const [y, m, d] = todayToronto().split("-").map(Number);
    const yesterday = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
    await chat.inTopic(lunch.thread!).text("yesterday");
    expect(chat.current(lunch).text.split("\n")[1]).toContain(` · ${shownDate(yesterday)} · `);
    expect(gemini.calls).toHaveLength(calls);
  });

  it("a date inside a correction sentence goes through the patch", async () => {
    gemini.extract = golden("receipt-with-tip").recorded;
    await chat.photo();
    const card = chat.last();
    gemini.patch = golden("edit-tip").recorded;

    await chat.inTopic(card.thread!).text("the tip was 6.00, not 4.50, and it was on Oct 23");

    expect(gemini.calls.filter((c) => c.kind === "patch")).toHaveLength(1);
    const current = chat.current(card).text.split("\n");
    expect(current[0]).toBe("Riverside Diner · $34.74");
    expect(current[1]).toContain(` · ${shownDate("2026-10-23")} · `);
    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "👍"]);
  });

  it("a date overtaken by another correction is not applied and asks to be sent again", async () => {
    gemini.extract = golden("receipt-no-date").recorded;
    await chat.photo();
    const card = chat.last();
    const before = chat.current(card).text;

    await withClient(async (db) => {
      // Holding the row lock stops the date's write; the other correction lands first.
      await db.query("begin");
      await db.query("select id from ingestions for update");
      const date = chat.inTopic(card.thread!).text("2026-10-20");
      while ((await sql("select 1 from pg_stat_activity where wait_event_type = 'Lock'")).length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await db.query("update ingestions set extraction = jsonb_set(extraction, '{correction_update_id}', '999999')");
      await db.query("commit");
      await date;
    });

    expect(chat.current(card).text).toBe(before);
    expect((await extractions())[0].date).toBe("");
    expect(lastIn(card.thread!).text).toBe("That card changed while I was reading your message. Send the change again.");
    expect(chat.reactions(chat.lastOwnMessage())).toEqual([]);
  });

  it("a date that fails its checks leaves the card as it was", async () => {
    const card = await lunchCard();
    // Reachable only by taxonomy drift: the bot never stores a pending row whose other checks fail.
    const broken = { ...(golden("edit-amount").recorded as object), amount: "99.00" };
    await sql("update ingestions set extraction = $1::jsonb", [JSON.stringify(broken)]);

    await chat.inTopic(card.thread!).text("2026-10-20");

    expect(chat.current(card).text).toBe(card.text);
    expect(chat.last().text).toContain("✗");
    expect(chat.last().buttons).toEqual([]);
    expect((await extractions())[0].date).toBe("2026-10-25");
    expect(chat.reactions(chat.lastOwnMessage())).toEqual([]);
  });

  it("a topic holding two purchases takes no correction by reply", async () => {
    gemini.extract = golden("two-stores").recorded;
    chat.refuseNextTopicCreates(1);
    await chat.text("3 at Dollar Corner and 5 at Acme Mart Pharmacy");
    expect(takeTelegramRejections()).toEqual(["createForumTopic: refused"]);
    const [first, second] = chat.replies().filter((r) => r.rich);
    const thread = first.thread!;
    expect(second.thread).toBe(thread);
    const before = await extractions();
    const calls = gemini.calls.length;

    await chat.inTopic(thread).text("it was 3.50");
    expect(chat.last().text).toBe(TOPIC_HAS_TWO);
    expect(gemini.calls).toHaveLength(calls);
    expect(await extractions()).toEqual(before);
    expect(chat.reactions(chat.lastOwnMessage())).toEqual([]);

    await chat.reply(second, "it was 3.50");
    expect(chat.last().text).toBe(TOPIC_HAS_TWO);
    expect(gemini.calls).toHaveLength(calls);
    expect(await extractions()).toEqual(before);

    const [event] = (golden("two-stores").recorded as { events: Extraction[] }).events;
    gemini.patch = { ...event, date: before[0].date, amount: "3.50", items: [{ ...event.items[0], amount: "3.50" }] };
    await chat.reply(first, "it was 3.50");
    expect(chat.current(first).text.split("\n")[0]).toBe("Dollar Corner · $3.50");
    const after = await extractions();
    expect(after[0].amount).toBe("3.50");
    expect(after[1]).toEqual(before[1]);
  });

  it("a correction reply Telegram refuses, in a topic holding two or on an unsaved card, still answers 200", async () => {
    gemini.extract = golden("two-stores").recorded;
    chat.refuseNextTopicCreates(1);
    await chat.text("3 at Dollar Corner and 5 at Acme Mart Pharmacy");
    takeTelegramRejections();
    const [first] = chat.replies().filter((r) => r.rich);
    const before = await extractions();
    const replies = chat.replies().length;

    chat.failNextSends(1);
    let attempts = chat.attempts("sendMessage");
    const two = await chat.inTopic(first.thread!).text("it was 3.50");
    expect(two.statusCode).toBe(200);
    expect(chat.attempts("sendMessage")).toBe(attempts + 1);
    expect(chat.reactions(chat.lastOwnMessage())).toEqual([]);

    const [event] = (golden("two-stores").recorded as { events: Extraction[] }).events;
    gemini.patch = { ...event, date: before[0].date, amount: "99.00" };
    chat.failNextSends(1);
    attempts = chat.attempts("sendMessage");
    const failed = await chat.reply(first, "it was 99");
    expect(failed.statusCode).toBe(200);
    // Only the preview was tried: no second "Couldn't apply that" reply for a send that failed.
    expect(chat.attempts("sendMessage")).toBe(attempts + 1);
    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "😢"]);
    expect(chat.replies()).toHaveLength(replies);
    expect(await extractions()).toEqual(before);
  });

  it("a date written alone whose taxonomy cannot be read says so and answers 200", async () => {
    const card = await lunchCard();
    await sql("alter table item_types rename to item_types_gone");
    let answer;
    try {
      answer = await chat.inTopic(card.thread!).text("2026-10-20");
    } finally {
      await sql("alter table item_types_gone rename to item_types");
    }

    expect(answer.statusCode).toBe(200);
    expect(lastIn(card.thread!).text).toBe("Couldn't apply that. Try again.");
    expect((await extractions())[0].date).toBe("2026-10-25");
    expect(chat.reactions(chat.lastOwnMessage())).toEqual([]);
  });

  it("while a card waits for a date, a text in another purchase's topic corrects that purchase", async () => {
    gemini.extract = golden("receipt-no-date").recorded;
    await chat.photo();
    const cardA = chat.last();
    const [{ id: idA }] = await ledger.ingestions();
    await chat.press(cardA, `f:${idA}`);
    const cardB = await lunchCard();
    gemini.patch = golden("edit-amount").recorded;

    await chat.inTopic(cardB.thread!).text("it was 14.50");

    expect(chat.current(cardB).text.split("\n").slice(0, 2)).toEqual(LUNCH_1450);
    expect((await ledger.ingestions())[0].status).toBe("awaiting_date");
  });
});

describe("a card in its own topic shows only Confirm and Discard", () => {
  // The last card line before the collapsed reasons block.
  const lastLine = (r: Reply) => {
    const lines = r.text.split("\n");
    const why = lines.indexOf("Why these buckets");
    return lines.slice(0, why < 0 ? undefined : why).at(-1);
  };

  it("a card in its own topic has only Confirm and Discard and no write-here line", async () => {
    const card = await lunchCard();

    expect(labels(card)).toEqual(["Confirm", "Discard"]);
    expect(card.text).not.toContain("✏️");
    expect(card.buttons.map((b) => b.style)).toEqual(["success", "danger"]);
  });

  it("a card with no date in its own topic has only Discard and says the date is missing, and a date written there brings Confirm", async () => {
    gemini.extract = golden("receipt-no-date").recorded;
    await chat.photo();
    const card = chat.last();
    expect(labels(card)).toEqual(["Discard"]);
    expect(lastLine(card)).toBe("✗ date missing: send YYYY-MM-DD, Aug 10, or yesterday");
    const n = gemini.calls.length;

    await chat.inTopic(card.thread!).text("2026-10-20");

    expect(labels(chat.current(card))).toEqual(["Confirm", "Discard"]);
    expect(chat.current(card).text).not.toContain("✏️");
    expect(gemini.calls).toHaveLength(n);
  });

  it("a card whose own topic was refused keeps Edit and Fix date", async () => {
    gemini.extract = golden("two-stores").recorded;
    chat.refuseNextTopicCreates(1);
    await chat.text("3 at Dollar Corner and 5 at Acme Mart Pharmacy");
    takeTelegramRejections();
    const [first, second] = chat.replies().filter((r) => r.rich);

    expect(labels(first)).toEqual(["Confirm", "Discard"]);
    expect(labels(second)).toEqual(["Confirm", "Discard", "Edit", "Fix date"]);
    expect(second.text).not.toContain("✏️");
  });

  it("an old card's Edit and Fix date in its topic still work as before", async () => {
    const card = await lunchCard();
    const thread = card.thread!;

    await chat.oldButton(card, "Fix date");
    expect(chat.acks().at(-1)).toBe("Send the date.");
    const prompt = lastIn(thread);
    expect(prompt.text).toBe("Send the date as YYYY-MM-DD, Aug 10, or yesterday.");
    expect(labels(prompt)).toEqual(["Keep as is", "Discard"]);

    await chat.inTopic(thread).text("2026-10-20");
    const dated = lastIn(thread);
    expect(dated.text.split("\n")[1]).toContain(` · ${shownDate("2026-10-20")} · `);
    expect(labels(dated)).toEqual(["Confirm", "Discard"]);

    await chat.oldButton(dated, "Edit");
    expect(chat.acks().at(-1)).toBe("Send the correction.");
    gemini.patch = golden("edit-amount").recorded;
    await chat.inTopic(thread).text("it was 14.50");
    const fixed = lastIn(thread);
    expect(fixed.text.split("\n")[0]).toBe("Sandwich Shop · $14.50");
    expect(labels(fixed)).toEqual(["Confirm", "Discard"]);

    await chat.oldButton(fixed, "Fix date");
    await chat.tap(lastIn(thread), "Keep as is");
    expect(lastIn(thread).text.split("\n")[0]).toBe("Sandwich Shop · $14.50");
    expect(labels(lastIn(thread))).toEqual(["Confirm", "Discard"]);
  });
});

describe("correcting a saved purchase by writing in its topic", () => {
  const CORRECTION_STALE = "This purchase changed since that card was made. Reply again with the correction.";

  async function savedLunch(): Promise<Reply> {
    const card = await lunchCard();
    await chat.tap(card, "Confirm");
    return card;
  }

  /** The saved transaction's id, amount and line amounts. */
  async function savedTx(): Promise<{ id: string; date: string; amount: string; lines: string[] }[]> {
    return sql(
      `select t.id::text, t.occurred_on::text as date, t.amount::text,
              array(select i.amount::text from transaction_items i where i.transaction_id = t.id order by i.amount) as lines
       from transactions t order by t.created_at`,
    );
  }

  /** Text in a saved lunch's topic, patched to $14.50: the correction card. */
  async function offeredFix(card: Reply): Promise<Reply> {
    gemini.patch = golden("edit-amount").recorded;
    await chat.reply(card, "it was 14.50");
    return chat.last();
  }

  it("a reply in a saved purchase's topic offers a correction card and changes nothing until Confirm", async () => {
    const card = await savedLunch();
    const savedCard = chat.current(card);

    const fix = await offeredFix(card);

    expect(chat.current(card)).toEqual(savedCard);

    const table = changesIn(card.thread!);
    expect(table.rich).toBe(true);
    expect(table.buttons).toEqual([]);
    expect(chat.replies().filter((r) => r.thread === card.thread).slice(-2)).toEqual([table, fix]);
    expect(table.text.split("\n")).toEqual(TABLE_HEAD);

    expect(fix.rich).toBe(true);
    expect(fix.thread).toBe(card.thread);
    expect(fix.text.split("\n")[0]).toBe("Sandwich Shop · $14.50");
    expect(fix.text.split("\n").filter((l) => l.includes("→"))).toEqual([]);
    expect(labels(fix)).toEqual(["Confirm", "Discard"]);
    expect(await ledger.transactions()).toMatchObject([{ amount: "14.00" }]);
    expect(chat.topicName(card.thread!)).toBe("✅ Sandwich Shop · $14.00");
    expect(await ledger.corrections()).toMatchObject([{ status: "pending" }]);
    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "👍"]);
  });

  it("Confirm on the correction card updates the saved purchase in place", async () => {
    const card = await savedLunch();
    const [before] = await savedTx();
    const fix = await offeredFix(card);
    const table = changesIn(card.thread!);

    await chat.tap(fix, "Confirm");

    expect(chat.current(table).text.split("\n")).toEqual(["✅ Changed", ...TABLE_HEAD.slice(1)]);
    expect(chat.current(table).rich).toBe(true);
    const after = await savedTx();
    expect(after).toEqual([{ id: before.id, date: before.date, amount: "14.50", lines: ["14.50"] }]);
    expect(labels(chat.current(fix))).toEqual(["✅ Saved"]);
    expect(chat.current(card).text.split("\n")[0]).toBe("Sandwich Shop · $14.50");
    expect(labels(chat.current(card))).toEqual(["✅ Saved"]);
    expect(chat.topicName(card.thread!)).toBe("✅ Sandwich Shop · $14.50");
    expect(chat.acks().at(-1)).toBe("Saved: Sandwich Shop · $14.50.");
    expect(await ledger.ingestions()).toMatchObject([{ status: "confirmed" }]);
    expect(await ledger.corrections()).toMatchObject([
      { status: "confirmed", correction: "it was 14.50", has_before: true, has_after: true },
    ]);
  });

  it("Discard on the correction card leaves the saved purchase and its topic as they were", async () => {
    const card = await savedLunch();
    const fix = await offeredFix(card);

    await chat.tap(fix, "Discard");

    expect(chat.current(changesIn(card.thread!)).text.split("\n")).toEqual(["Not applied", ...TABLE_HEAD.slice(1)]);
    expect(await ledger.transactions()).toMatchObject([{ amount: "14.00" }]);
    expect(chat.topicExists(card.thread!)).toBe(true);
    expect(chat.topicName(card.thread!)).toBe("✅ Sandwich Shop · $14.00");
    expect(chat.calls("deleteForumTopic")).toEqual([]);
    expect(labels(chat.current(fix))).toEqual([]);
    expect(chat.acks().at(-1)).toBe("Correction discarded: Sandwich Shop · $14.00 stays as saved.");
    expect(await ledger.corrections()).toMatchObject([{ status: "discarded" }]);
  });

  it("a correction keeps the recurring link and a merchant linked by review", async () => {
    const card = await savedLunch();
    const [{ id }] = await savedTx();
    await ledger.track("Lunch plan", "monthly", [id]);
    await sql("update transactions set is_recurring = true");
    await sql("insert into merchants (name) values ('Deli Corner')");
    await sql("update transactions set merchant_id = (select id from merchants where name = 'Deli Corner')");
    // Gemini patches what is saved, so the merchant it returns is the linked one.
    gemini.patch = { ...(golden("edit-amount").recorded as Extraction), merchant: "Deli Corner" };

    await chat.reply(card, "it was 14.50");
    const fix = chat.last();
    const details = fix.text.split("\n").find((l) => l.startsWith("Expense · "));
    expect(details).toContain("recurring: Lunch plan");
    await chat.tap(fix, "Confirm");

    expect(Object.values(await ledger.links())).toEqual([{ series: "Lunch plan", flagged: true }]);
    expect(await ledger.transactions()).toMatchObject([{ amount: "14.50", merchant: "Deli Corner" }]);
  });

  it("a correction that would change the kind is refused", async () => {
    const card = await savedLunch();
    gemini.patch = {
      ...(golden("edit-amount").recorded as Extraction),
      type: "income",
      income_source: "Salary",
      funded_by: null,
      items: [],
    };

    await chat.reply(card, "it was salary");

    expect(chat.last().text).toBe(
      "Can't turn an expense into income by reply. Send it as a new message in the main view instead; Sandwich Shop · $14.00 stays as saved.",
    );
    expect(chat.last().buttons).toEqual([]);
    expect(await ledger.corrections()).toEqual([]);
    expect(chat.reactions(chat.lastOwnMessage()).at(-1)).toBe("😢");
  });

  it("a correction that changes nothing says so and offers no card", async () => {
    const card = await savedLunch();
    gemini.patch = (await extractions())[0];

    await chat.reply(card, "it was 14");

    expect(chat.last().text).toBe("Nothing to change: Sandwich Shop · $14.00 stays as saved.");
    expect(await ledger.corrections()).toEqual([]);
    expect(chat.reactions(chat.lastOwnMessage()).at(-1)).toBe("😢");
  });

  it("a correction to a saved purchase that fails its checks offers no card", async () => {
    const card = await savedLunch();
    const before = await savedTx();
    gemini.patch = { ...(golden("edit-amount").recorded as Extraction), amount: "99.00" };

    await chat.reply(card, "it was 99");

    expect(chat.last().text).toContain("✗");
    expect(chat.last().buttons).toEqual([]);
    expect(await ledger.corrections()).toEqual([]);
    expect(await savedTx()).toEqual(before);
    expect(chat.reactions(chat.lastOwnMessage()).at(-1)).toBe("😢");
  });

  it("a second reply while a correction card is open builds on it and edits that card in place", async () => {
    const card = await savedLunch();
    const fix = await offeredFix(card);
    const table = changesIn(card.thread!);
    const rich = chat.calls("sendRichMessage").length;
    gemini.patch = { ...(golden("edit-amount").recorded as Extraction), notes: "paid at the counter" };

    await chat.inTopic(card.thread!).text("add a note: paid at the counter");

    expect(chat.calls("sendRichMessage")).toHaveLength(rich);
    expect(chat.current(table).text.split("\n")).toEqual(expect.arrayContaining(["— | Amount | $14.00 | $14.50", NOTE_ROW]));
    expect(chat.current(fix).text).toContain("paid at the counter");
    expect(JSON.parse(gemini.lastUserText[0])).toMatchObject({ amount: "14.50" });
    expect((await ledger.corrections()).map((c) => c.status)).toEqual(["superseded", "pending"]);
    const [newest] = await sql<{ id: string }>("select id::text from transaction_corrections where status = 'pending'");
    expect(chat.current(fix).buttons.map((b) => b.data)).toEqual([`sc:${newest.id}`, `sd:${newest.id}`]);

    await chat.tap(chat.current(fix), "Confirm");
    expect(await ledger.transactions()).toMatchObject([{ amount: "14.50", notes: "paid at the counter" }]);
  });

  it("Telegram resending a correction to a saved purchase offers one card", async () => {
    const card = await savedLunch();
    await offeredFix(card);
    const sends = chat.calls("sendMessage").length + chat.calls("sendRichMessage").length;
    const n = gemini.calls.length;

    await chat.retry();

    expect(await ledger.corrections()).toHaveLength(1);
    expect(tablesIn(card.thread!)).toHaveLength(1);
    expect(chat.calls("sendMessage").length + chat.calls("sendRichMessage").length).toBe(sends);
    expect(gemini.calls).toHaveLength(n);
    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "👍", "👍"]);
  });

  it("Telegram resending a saved purchase's own message in its topic is not a correction", async () => {
    const card = await lunchCard();
    const original = chat.lastUpdate();
    await chat.tap(card, "Confirm");
    const sends = chat.calls("sendMessage").length + chat.calls("sendRichMessage").length;

    await chat.retry(original);

    expect(gemini.calls.filter((c) => c.kind === "patch")).toEqual([]);
    expect(chat.calls("sendMessage").length + chat.calls("sendRichMessage").length).toBe(sends);
    expect(await ledger.corrections()).toEqual([]);
    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "👍", "👀", "👍"]);
    expect(chat.topicName(card.thread!)).toBe("✅ Sandwich Shop · $14.00");
  });

  it("Confirm on a correction whose purchase changed since is refused", async () => {
    const card = await savedLunch();
    const fix = await offeredFix(card);
    const table = changesIn(card.thread!);
    await sql("update transactions set notes = 'changed elsewhere'");

    await chat.tap(fix, "Confirm");

    expect(chat.acks().at(-1)).toBe(CORRECTION_STALE);
    // Its rows are not recomputed: against the purchase as it is now, they would offer to undo the change made since.
    expect(chat.current(table).text.split("\n")).toEqual(["Not applied", "This purchase changed since."]);
    expect(await ledger.transactions()).toMatchObject([{ amount: "14.00", notes: "changed elsewhere" }]);
    expect(labels(chat.current(fix))).toEqual([]);
    expect(await ledger.corrections()).toMatchObject([{ status: "discarded" }]);

    // The reply it asks for starts from the transaction as it is now, so the change made elsewhere stays.
    gemini.patch = { ...(golden("edit-amount").recorded as Extraction), notes: "changed elsewhere" };
    await chat.inTopic(card.thread!).text("it was 14.50");
    expect(JSON.parse(gemini.lastUserText[0])).toMatchObject({ amount: "14.00", notes: "changed elsewhere" });
    const again = chat.last();
    expect(again.text.split("\n")[0]).toBe("Sandwich Shop · $14.50");
    const fresh = changesIn(card.thread!);
    expect(fresh.messageId).not.toBe(table.messageId);
    expect(fresh.text.split("\n")).toEqual(TABLE_HEAD);
    await chat.tap(again, "Confirm");
    expect(await ledger.transactions()).toMatchObject([{ amount: "14.50", notes: "changed elsewhere" }]);
  });

  it("Confirm on a stale correction whose table cannot be edited rich retitles it in plain text", async () => {
    const savedCard = await savedLunch();
    const fix = await offeredFix(savedCard);
    const table = changesIn(savedCard.thread!);
    await sql("update transactions set notes = 'changed elsewhere'");
    chat.failNextEdits(1);

    await chat.tap(fix, "Confirm");

    expect(chat.current(table).text).toBe("Not applied\nThis purchase changed since.");
    expect(chat.current(table).rich).toBeUndefined();
  });

  it("a What's changing retitle that throws after Confirm does not fail the tap or skip the saved card and topic", async () => {
    const savedCard = await savedLunch();
    const fix = await offeredFix(savedCard);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(cardModule, "correctionChanges").mockImplementationOnce(() => {
      throw new Error("render broke");
    });

    await chat.tap(fix, "Confirm");

    expect(error).toHaveBeenCalledWith("changes retitle error", expect.any(Error));
    expect(chat.acks().at(-1)).toBe("Saved: Sandwich Shop · $14.50.");
    expect(await ledger.corrections()).toMatchObject([{ status: "confirmed" }]);
    expect(chat.current(savedCard).text.split("\n")[0]).toBe("Sandwich Shop · $14.50");
    expect(chat.topicName(savedCard.thread!)).toBe("✅ Sandwich Shop · $14.50");
    vi.restoreAllMocks();
  });

  it("a reply after the purchase changed elsewhere while a correction card was open starts from the transaction as it is now", async () => {
    const card = await savedLunch();
    const fix = await offeredFix(card);
    const table = changesIn(card.thread!);
    const rich = chat.calls("sendRichMessage").length;
    await sql("update transactions set notes = 'changed elsewhere'");

    gemini.patch = { ...(golden("edit-amount").recorded as Extraction), notes: "changed elsewhere" };
    await chat.inTopic(card.thread!).text("it was 14.50");

    expect(JSON.parse(gemini.lastUserText[0])).toMatchObject({ amount: "14.00", notes: "changed elsewhere" });
    // The superseded correction's table and card are both edited in place. The
    // table's rows are the same, so Telegram answers "not modified": done, never resent.
    expect(chat.calls("sendRichMessage")).toHaveLength(rich);
    expect(takeTelegramRejections()).toEqual(["editMessageText: message is not modified"]);
    expect(chat.current(table).text.split("\n")).toEqual(TABLE_HEAD);
    const again = chat.current(fix);
    expect(again.text.split("\n")[0]).toBe("Sandwich Shop · $14.50");
    expect((await ledger.corrections()).map((c) => c.status)).toEqual(["superseded", "pending"]);
    await chat.tap(again, "Confirm");
    expect(await ledger.transactions()).toMatchObject([{ amount: "14.50", notes: "changed elsewhere" }]);
  });

  it("/addmerchant links a corrected purchase by its corrected merchant, never by the one first read", async () => {
    const card = await savedLunch();
    gemini.patch = { ...(golden("edit-amount").recorded as Extraction), merchant: "Deli Corner" };
    await chat.reply(card, "it was 14.50 at Deli Corner");
    await chat.tap(chat.last(), "Confirm");
    // A name read off a photo is the first reading too.
    await sql("update ingestions set media_merchant = 'Sandwich Shop'");

    await chat.text("/addmerchant Sandwich Shop");
    expect(await ledger.transactions()).toMatchObject([{ amount: "14.50", merchant: null }]);

    await chat.text("/addmerchant Deli Corner");
    expect(await ledger.transactions()).toMatchObject([{ amount: "14.50", merchant: "Deli Corner" }]);
  });

  it("a refusal whose reply Telegram refuses still answers 200", async () => {
    const card = await savedLunch();
    gemini.patch = (await extractions())[0];
    chat.failNextSends(1);
    const attempts = chat.attempts("sendMessage");
    const replies = chat.replies().length;

    const answer = await chat.reply(card, "it was 14");

    expect(answer.statusCode).toBe(200);
    expect(chat.attempts("sendMessage")).toBe(attempts + 1);
    expect(chat.replies()).toHaveLength(replies);
    expect(await ledger.corrections()).toEqual([]);
    expect(chat.reactions(chat.lastOwnMessage()).at(-1)).toBe("😢");
  });

  it("Confirm on a correction that no longer passes its checks is refused and closed", async () => {
    const card = await savedLunch();
    const fix = await offeredFix(card);
    // Reachable only by taxonomy drift: the bot offers no correction that fails its checks.
    await sql("update transaction_corrections set extraction = jsonb_set(extraction, '{amount}', '\"99.00\"')");

    const answer = await chat.tap(fix, "Confirm");

    expect(answer.statusCode).toBe(200);
    expect(chat.acks().at(-1)).toBe("Couldn't save this correction: it no longer passes its checks. Reply again with the correction.");
    expect(chat.current(changesIn(card.thread!)).text.split("\n")[0]).toBe("Not applied");
    expect(await ledger.transactions()).toMatchObject([{ amount: "14.00" }]);
    expect(labels(chat.current(fix))).toEqual([]);
    expect(await ledger.corrections()).toMatchObject([{ status: "discarded" }]);
  });

  it("a voice note in a saved purchase's topic offers a correction card", async () => {
    const card = await savedLunch();
    gemini.transcript = "it was 14.50";
    gemini.patch = golden("edit-amount").recorded;

    await chat.inTopic(card.thread!).voice();

    const fix = chat.last();
    const table = changesIn(card.thread!);
    expect(table.rich).toBe(true);
    expect(table.buttons).toEqual([]);
    expect(chat.replies().filter((r) => r.thread === card.thread).slice(-2)).toEqual([table, fix]);
    expect(table.text.split("\n")).toEqual(TABLE_HEAD);
    expect(fix.thread).toBe(card.thread);
    expect(fix.text.split("\n")[0]).toBe("Sandwich Shop · $14.50");
    expect(labels(fix)).toEqual(["Confirm", "Discard"]);
  });

  it("a purchase saved before topics takes no correction by reply", async () => {
    chat.topicMode(false);
    const card = await savedLunch();
    const before = await savedTx();
    const n = gemini.calls.length;

    await chat.reply(card, "it was 14.50");

    expect(gemini.calls.slice(n).map((c) => c.kind)).toContain("extract");
    expect(gemini.calls.slice(n).map((c) => c.kind)).not.toContain("patch");
    expect(await ledger.corrections()).toEqual([]);
    expect((await savedTx())[0]).toEqual(before[0]);
  });

  it("a date written alone in a saved purchase's topic offers a correction card with no Gemini call", async () => {
    const card = await savedLunch();
    const n = gemini.calls.length;

    await chat.inTopic(card.thread!).text("2026-10-24");

    const fix = chat.last();
    expect(gemini.calls).toHaveLength(n);
    expect(changesIn(card.thread!).text.split("\n")).toContain(`— | Date | ${shownDate("2026-10-25")} | ${shownDate("2026-10-24")}`);
    expect((await savedTx())[0].date).toBe("2026-10-25");
    expect(chat.reactions(chat.lastOwnMessage())).toEqual([]);

    // A resend of the date message neither reacts nor offers again.
    const edits = chat.calls("editMessageText").length;
    const sends = chat.calls("sendRichMessage").length;
    await chat.retry();
    expect(chat.calls("editMessageText")).toHaveLength(edits);
    expect(chat.calls("sendRichMessage")).toHaveLength(sends);
    expect(chat.reactions(chat.lastOwnMessage())).toEqual([]);

    await chat.tap(fix, "Confirm");
    expect((await savedTx())[0].date).toBe("2026-10-24");
  });

  it("if Telegram refuses the What's changing table, its plain lines go out, the correction card follows, and Confirm still retitles it", async () => {
    const card = await savedLunch();
    chat.failNextSends(1);

    const fix = await offeredFix(card);

    const table = changesIn(card.thread!);
    expect(table.rich).toBeUndefined();
    expect(table.text).toBe("✏️ What's changing\nAmount: $14.00 → $14.50\nSub · Amount: 14.00 → 14.50");
    expect(chat.replies().filter((r) => r.thread === card.thread).slice(-2)).toEqual([table, fix]);
    expect(fix.rich).toBe(true);
    expect(labels(fix)).toEqual(["Confirm", "Discard"]);

    // The rich retitle is refused too: the same message is edited to plain lines.
    chat.failNextEdits(1);
    await chat.tap(fix, "Confirm");

    expect(chat.current(table).text).toBe("✅ Changed\nAmount: $14.00 → $14.50\nSub · Amount: 14.00 → 14.50");
    expect(await ledger.transactions()).toMatchObject([{ amount: "14.50" }]);
  });

  it("a What's changing table that gets no answer is not resent, and the next reply sends a new one", async () => {
    const card = await savedLunch();
    const sends = chat.attempts("sendMessage") + chat.attempts("sendRichMessage");
    chat.dropNextSends(1);

    const fix = await offeredFix(card);

    // One attempt at the table, none again, then the card.
    expect(chat.attempts("sendMessage") + chat.attempts("sendRichMessage")).toBe(sends + 2);
    expect(tablesIn(card.thread!)).toEqual([]);
    expect(fix.text.split("\n")[0]).toBe("Sandwich Shop · $14.50");
    expect(labels(fix)).toEqual(["Confirm", "Discard"]);
    expect(chat.reactions(chat.lastOwnMessage()).at(-1)).toBe("👍");

    const rich = chat.calls("sendRichMessage").length;
    gemini.patch = { ...(golden("edit-amount").recorded as Extraction), notes: "paid at the counter" };
    await chat.inTopic(card.thread!).text("add a note: paid at the counter");

    expect(chat.calls("sendRichMessage")).toHaveLength(rich + 1);
    expect(tablesIn(card.thread!)).toHaveLength(1);
    expect(changesIn(card.thread!).text.split("\n")).toContain(NOTE_ROW);
    expect(chat.current(fix).text).toContain("paid at the counter");
    expect(labels(chat.current(fix))).toEqual(["Confirm", "Discard"]);
  });

  it("if Telegram refuses the in-place edit of the What's changing table, a new one goes out and the old one is deleted", async () => {
    const card = await savedLunch();
    const fix = await offeredFix(card);
    const old = changesIn(card.thread!);
    chat.failNextEdits(1);
    gemini.patch = { ...(golden("edit-amount").recorded as Extraction), notes: "paid at the counter" };

    await chat.inTopic(card.thread!).text("add a note: paid at the counter");

    const live = tablesIn(card.thread!).filter((r) => chat.exists(r));
    expect(live).toHaveLength(1);
    expect(live[0].messageId).not.toBe(old.messageId);
    expect(live[0].text.split("\n")).toContain(NOTE_ROW);
    expect(chat.current(fix).text).toContain("paid at the counter");

    await chat.tap(chat.current(fix), "Confirm");
    expect(chat.current(live[0]).text.split("\n")[0]).toBe("✅ Changed");
  });
});
