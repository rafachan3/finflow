import { describe, expect, it, vi } from "vitest";
import { golden } from "../golden/golden.js";
import { chat, gemini, labels, ledger, shownDate, takeTelegramRejections, useJourneys } from "./harness.js";

vi.mock("../../src/config.js", async () => {
  const { journeyConfig } = await import("./harness.js");
  const config = journeyConfig();
  return { getConfig: async () => config, getDbUrl: async () => config.databaseUrl };
});

useJourneys();

const ALL_MODELS = ["gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite"];
const OVERLOADED = "Gemini is overloaded right now. Send it again in a minute.";

/** Where in the bot's accepted calls the first one matching comes. */
function position(match: (call: { method: string; body: Record<string, unknown> }) => boolean): number {
  const at = chat.history().findIndex(match);
  if (at < 0) throw new Error("no such call");
  return at;
}

const reaction = (emoji: string) => (c: { method: string; body: Record<string, unknown> }) =>
  c.method === "setMessageReaction" && JSON.stringify(c.body.reaction) === JSON.stringify([{ type: "emoji", emoji }]);

async function lunch() {
  gemini.extract = golden("text-with-note").recorded;
  await chat.text("14 lunch at Sandwich Shop on Oct 25, didnt pak it, was to tierd, my lunch i mean");
}

describe("the owner sees that a message was received", () => {
  it("a receipt photo gets 👀 before it is downloaded, then 👍 once its card is out", async () => {
    gemini.extract = golden("receipt-with-tip").recorded;
    await chat.photo();

    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "👍"]);
    expect(position(reaction("👀"))).toBeLessThan(position((c) => c.method === "getFile"));
    const cardSent = chat.history().map((c) => c.method).lastIndexOf("sendRichMessage");
    expect(position(reaction("👍"))).toBeGreaterThan(cardSent);
    expect(labels(chat.last())).toContain("Confirm");
  });

  it("a message Gemini cannot read gets 😢 after its failure reply", async () => {
    gemini.overloaded = new Set(ALL_MODELS);
    await chat.text("lunch 12");

    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "😢"]);
    expect(chat.last().text).toBe(OVERLOADED);
    expect(position(reaction("😢"))).toBeGreaterThan(
      position((c) => c.method === "sendMessage" && c.body.text === OVERLOADED),
    );
  });

  it("a message whose purchase fails its checks gets 😢", async () => {
    const recorded = golden("text-with-note").recorded as { events: { items: { amount: string }[] }[] };
    const [event] = recorded.events;
    gemini.extract = { events: [{ ...event, items: [{ ...event.items[0], amount: "10.00" }] }] };
    await chat.text("14 lunch at Sandwich Shop");

    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "😢"]);
    expect(await ledger.ingestions()).toEqual([]);
    const preview = chat.last().text;
    expect(preview).toContain("lines sum");
    expect(position(reaction("😢"))).toBeGreaterThan(
      position((c) => c.method === "sendMessage" && c.body.text === preview),
    );
  });

  it("a receipt photo Gemini cannot read gets 😢 after its failure reply", async () => {
    gemini.overloaded = new Set(ALL_MODELS);
    await chat.photo();

    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "😢"]);
    expect(chat.last().text).toBe(OVERLOADED);
    expect(position(reaction("😢"))).toBeGreaterThan(
      position((c) => c.method === "sendMessage" && c.body.text === OVERLOADED),
    );
  });

  it("Telegram resending a purchase sets 👍 again and sends no second card", async () => {
    await lunch();
    const cards = chat.calls("sendRichMessage").length;
    const plain = chat.calls("sendMessage").length;
    await chat.retry();

    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "👍", "👀", "👍"]);
    expect(await ledger.ingestions()).toHaveLength(1);
    expect(chat.calls("sendRichMessage")).toHaveLength(cards);
    expect(chat.calls("sendMessage")).toHaveLength(plain);
  });

  it("a correction gets 👀, then 👍 once the corrected card is out", async () => {
    await lunch();
    await chat.tap(chat.last(), "Edit");
    gemini.patch = golden("edit-amount").recorded;
    await chat.text("it was 14.50");

    expect(chat.last().text.split("\n")[0]).toBe("Sandwich Shop · $14.50");
    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "👍"]);
  });

  it("a spoken correction Gemini cannot hear gets 👀, then 😢 after its reply", async () => {
    await lunch();
    await chat.tap(chat.last(), "Edit");
    gemini.overloaded = new Set(ALL_MODELS);
    await chat.voice();

    expect(chat.reactions(chat.lastOwnMessage())).toEqual(["👀", "😢"]);
    expect(chat.last().text).toBe(OVERLOADED);
    expect(position(reaction("😢"))).toBeGreaterThan(
      position((c) => c.method === "sendMessage" && c.body.text === OVERLOADED),
    );
  });

  it("a command, a date answer and a still-waiting reply get no reaction", async () => {
    await chat.text("/merchants");
    const command = chat.lastOwnMessage();

    gemini.extract = golden("receipt-no-date").recorded;
    await chat.photo();
    await chat.tap(chat.last(), "Fix date");
    await chat.photo();
    const waiting = chat.lastOwnMessage();
    await chat.text("2026-10-20");
    const date = chat.lastOwnMessage();

    expect(chat.last().text.split("\n")[1]).toContain(` · ${shownDate("2026-10-20")} · `);
    for (const id of [command, waiting, date]) expect(chat.reactions(id)).toEqual([]);
  });

  it("a refused reaction never blocks the card", async () => {
    chat.refuseNextReactions(2);
    await lunch();

    expect(labels(chat.last())).toContain("Confirm");
    expect(await ledger.ingestions()).toHaveLength(1);
    expect(takeTelegramRejections()).toEqual(["setMessageReaction: refused", "setMessageReaction: refused"]);
  });
});
