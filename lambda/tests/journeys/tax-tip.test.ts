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

// A synthetic Quebec grocery receipt: chicken and bananas are zero-rated,
// the sparkling water carries the GQ code, and GST and QST print below.
const [receipt] = (golden("rules-mixed-receipt").recorded as { events: Record<string, unknown>[] }).events;
const quebec = {
  ...receipt,
  amount: "24.52",
  taxes: ["0.35", "0.70"],
  tip: null,
  items: (receipt.items as Record<string, unknown>[]).map(({ amount: _, ...line }, i) => ({
    ...line,
    price: ["9.99", "6.49", "6.99"][i],
    taxable: i === 2,
  })),
};

/** A rich card's title, and its type and date from the details line. */
const header = (text: string) => {
  const [title, details] = text.split("\n");
  return [title, details.split(" · ").slice(0, 2).join(" · ")];
};
/** A rich card's checks line for these line amounts. */
const sums = (lines: string, total: string) => `✓ ${lines} = ${total} · ✓ categories · ✓ buckets`;

/** The date the card was saved with: the rich card shows it as `Nov 28`, not the ISO date an Edit sends back. */
const storedDate = async () => (await sql<{ date: string }>("select extraction->>'date' as date from ingestions"))[0].date;

const lineAmounts = () =>
  sql<{ description: string; amount: string }>(
    `select i.description, i.amount::text from transaction_items i order by i.amount`,
  );

describe("tax and tip on a receipt", () => {
  it("a Quebec receipt puts GST and QST only on the taxed line, and an added tip is shared by price", async () => {
    gemini.extract = { events: [quebec] };
    await chat.photo();
    const card = chat.last().text;
    expect(header(card)).toEqual(["Big Box Market · $24.52", `Expense · ${shownDate("2026-10-25")}`]);
    expect(card.split("\n")).toContain(sums("9.99 + 6.49 + 8.04", "24.52"));

    await chat.tap(chat.last(), "Edit");
    // The model only adds the tip; the bot recomputes the lines and the total.
    gemini.patch = { ...quebec, tip: "3.00" };
    await chat.text("I also left a 3.00 tip");
    const sent = JSON.parse(gemini.lastUserText[0]);
    expect(sent).toMatchObject({ amount: "24.52", taxes: ["0.35", "0.70"], tip: null });
    expect(sent.items[2]).toMatchObject({ price: "6.99", taxable: true });
    expect(sent.items[2].amount).toBeUndefined();

    const fixed = chat.last();
    expect(header(fixed.text)).toEqual(["Big Box Market · $27.52", `Expense · ${shownDate("2026-10-25")}`]);
    expect(fixed.text.split("\n")).toContain(sums("11.27 + 7.32 + 8.93", "27.52"));
    await chat.tap(fixed, "Confirm");
    expect(await ledger.transactions()).toMatchObject([{ amount: "27.52", lines: 3 }]);
    expect((await lineAmounts()).map((l) => l.amount)).toEqual(["7.32", "8.93", "11.27"]);
  });

  it("a tip Edit on a card stored before prices shows an error card, not a wrong total", async () => {
    const lunch = { ...quebec, amount: "50.00", taxes: [], tip: null, items: [{ ...quebec.items[0], price: "50.00", taxable: false }] };
    gemini.extract = { events: [lunch] };
    await chat.photo();
    // As saved before prices: the one 50.00 line already holds a 5.00 tip.
    await sql(
      `update ingestions set extraction = (extraction - 'taxes' - 'tip')
         || jsonb_build_object('items', (select jsonb_agg(i - 'price' - 'taxable') from jsonb_array_elements(extraction->'items') i))`,
    );
    await chat.tap(chat.last(), "Edit");
    gemini.patch = { ...lunch, tip: "8.00" };
    await chat.text("tip was 8");

    const card = chat.last().text;
    expect(card.split("\n")[0]).toBe("Expense · 2026-10-25 · CAD 50.00");
    expect(card).toContain("✗ lines sum 58.00 != header 50.00");
    expect(labels(chat.last())).not.toContain("Confirm");
    expect(await ledger.transactions()).toEqual([]);
  });

  it("a date Edit that comes back with a tax dropped keeps the total and shows an error card", async () => {
    gemini.extract = { events: [quebec] };
    await chat.photo();
    await chat.tap(chat.last(), "Edit");
    gemini.patch = { ...quebec, date: "2026-10-24", taxes: ["0.35"] };
    await chat.text("the date was Oct 24");

    const card = chat.last().text;
    expect(card.split("\n")[0]).toBe("Expense · 2026-10-24 · CAD 24.52");
    expect(card).toContain("✗ lines sum 23.82 != header 24.52");
    expect(labels(chat.last())).not.toContain("Confirm");
    expect(await ledger.transactions()).toEqual([]);
  });

  it("a coupon off the whole order is taken off the lines by price, and an Edit of the coupon recomputes them", async () => {
    // A 3.00 coupon printed negative; GST and QST print on the taxed line's 6.10 left.
    const coupon = { ...quebec, amount: "21.39", discounts: ["-3.00"], taxes: ["0.31", "0.61"] };
    gemini.extract = { events: [coupon] };
    await chat.photo();
    const card = chat.last();
    expect(header(card.text)).toEqual(["Big Box Market · $21.39", `Expense · ${shownDate("2026-10-25")}`]);
    expect(card.text.split("\n")).toContain(sums("8.71 + 5.66 + 7.02", "21.39"));
    expect(labels(card)).toContain("Confirm");

    await chat.tap(card, "Edit");
    gemini.patch = { ...coupon, discounts: ["2.00"] };
    await chat.text("the coupon was 2.00");
    expect(JSON.parse(gemini.lastUserText[0])).toMatchObject({ amount: "21.39", discounts: ["3.00"] });

    const fixed = chat.last();
    expect(header(fixed.text)).toEqual(["Big Box Market · $22.39", `Expense · ${shownDate("2026-10-25")}`]);
    expect(fixed.text.split("\n")).toContain(sums("9.14 + 5.94 + 7.31", "22.39"));
    await chat.tap(fixed, "Confirm");
    expect((await lineAmounts()).map((l) => l.amount)).toEqual(["5.94", "7.31", "9.14"]);
  });

  it("a member discount Gemini read off a receipt photo is taken off every line, and Confirm saves lines that sum to the total", async () => {
    gemini.extract = golden("receipt-order-discount").recorded;
    await chat.photo();
    const card = chat.last();
    expect(header(card.text)).toEqual(["COPPER KETTLE · $31.04", `Expense · ${shownDate("2026-10-27")}`]);
    expect(card.text.split("\n")).toContain(sums("6.21 + 8.28 + 16.55", "31.04"));

    await chat.tap(card, "Confirm");
    expect(await ledger.transactions()).toMatchObject([{ amount: "31.04", lines: 3 }]);
    expect((await lineAmounts()).map((l) => l.amount)).toEqual(["6.21", "8.28", "16.55"]);
  });

  it("a service fee is shared across the dishes with the tip, and a tip Edit keeps the fee", async () => {
    const g = golden("same-place-lines");
    gemini.extract = g.recorded;
    await chat.text((g.input as { text: string }).text);
    const card = chat.last();
    expect(card.text.split("\n")[0]).toBe("Maple Burger · $29.30");
    expect(card.text.split("\n")).toContain(sums("21.31 + 7.99", "29.30"));
    expect(card.text).not.toMatch(/service fee/i);

    await chat.tap(card, "Edit");
    const [order] = (g.recorded as { events: object[] }).events;
    // The model keeps the card's date (today, defaulted) and replaces only the tip.
    const today = await storedDate();
    gemini.patch = { ...order, date: today, tip: "5.00" };
    await chat.text("the tip was 5");
    expect(JSON.parse(gemini.lastUserText[0])).toMatchObject({ date: today, fees: ["3.30"], tip: "4.00" });

    const fixed = chat.last();
    expect(fixed.text.split("\n")[0]).toBe("Maple Burger · $30.30");
    expect(fixed.text.split("\n")).toContain(sums("22.04 + 8.26", "30.30"));
    await chat.tap(fixed, "Confirm");
    expect(await ledger.transactions()).toMatchObject([{ amount: "30.30", lines: 2 }]);
    expect((await lineAmounts()).map((l) => l.amount)).toEqual(["8.26", "22.04"]);
  });

  it("a tip Edit that comes back with the fee twice keeps the total and shows an error card", async () => {
    const g = golden("same-place-lines");
    gemini.extract = g.recorded;
    await chat.text((g.input as { text: string }).text);
    const today = await storedDate();
    await chat.tap(chat.last(), "Edit");
    const [order] = (g.recorded as { events: object[] }).events;
    gemini.patch = { ...order, date: today, tip: "5.00", fees: ["3.30", "3.30"] };
    await chat.text("the tip was 5");

    const card = chat.last().text;
    expect(card.split("\n")[0]).toContain("CAD 29.30");
    expect(card).toContain("✗ lines sum 33.60 != header 29.30");
    expect(labels(chat.last())).not.toContain("Confirm");
    expect(await ledger.transactions()).toEqual([]);
  });

  it("a receipt whose prices, taxes and tip do not add up to its total cannot be confirmed", async () => {
    gemini.extract = { events: [{ ...quebec, amount: "25.52" }] };
    await chat.photo();
    expect(chat.last().text).toContain("✗ lines sum 24.52 != header 25.52");
    expect(await ledger.ingestions()).toEqual([]);
  });
});
