import { describe, expect, it, vi } from "vitest";
import { golden } from "../golden/golden.js";
import { resetData, sql } from "../integration/db-helpers.js";
import {
  BUCKET,
  chat,
  gemini,
  labels,
  ledger,
  shownDate,
  STRANGER,
  todayToronto,
  uploads,
  useJourneys,
} from "./harness.js";

vi.mock("../../src/config.js", async () => {
  const { journeyConfig } = await import("./harness.js");
  const config = journeyConfig();
  return { getConfig: async () => config, getDbUrl: async () => config.databaseUrl };
});

useJourneys();

const REVIEW = ["Confirm", "Discard", "Edit", "Fix date"];
// Gemini's deposit, withdrawal and move between accounts, in message order.
const [deposit, withdrawal] = (golden("transfer-withdrawal").recorded as { events: object[] }).events;

describe("logging one purchase", () => {
  it("a text purchase shows a card, and Confirm saves it with its date and reason", async () => {
    gemini.extract = golden("text-with-note").recorded;
    await chat.text("14 lunch at Sandwich Shop on Oct 25, didnt pak it, was to tierd, my lunch i mean");

    const card = chat.last();
    expect(card.text.split("\n").slice(0, 4)).toEqual([
      "Sandwich Shop · $14.00",
      `Expense · ${shownDate("2026-10-25")} · Fast Food · paid by you · not recurring`,
      "Lunch at Sandwich Shop",
      "📝 I was too tired and didn't pack my lunch.",
    ]);
    expect(labels(card)).toEqual(REVIEW);
    expect(gemini.calls).toEqual([{ model: "gemini-3.6-flash", kind: "extract" }]);
    expect(await ledger.transactions()).toEqual([]);

    await chat.tap(card, "Confirm");
    expect(chat.acks()).toEqual(["Saved: Sandwich Shop · $14.00."]);
    expect(await ledger.transactions()).toMatchObject([
      {
        date: "2026-10-25",
        amount: "14.00",
        notes: "I was too tired and didn't pack my lunch.",
        funder: "self",
        merchant: null,
      },
    ]);
    expect(await ledger.items()).toMatchObject([{ description: "Sub", bucket: "wants" }]);
  });

  it("a merchant from the lookup is linked, and one outside it is left unattached", async () => {
    const recorded = golden("text-with-note").recorded as { events: { merchant: string }[] };
    gemini.extract = { events: [{ ...recorded.events[0], merchant: "Acme Mart" }] };
    await chat.text("14 lunch at Acme Mart on Oct 25");
    await chat.tap(chat.last(), "Confirm");
    expect(await ledger.transactions()).toMatchObject([{ merchant: "Acme Mart" }]);
  });

  it("a delivery-app order and a counter order get the same venue, and only the app order is saved with a channel", async () => {
    const delivery = golden("same-place-lines");
    gemini.extract = delivery.recorded;
    await chat.text((delivery.input as { text: string }).text);
    const [app, appDetails] = chat.last().text.split("\n");
    expect(app).toMatch(/^Maple Burger · \$/);
    expect(appDetails).toContain(" · Fast Food · via DoorDash · ");
    await chat.tap(chat.last(), "Confirm");

    gemini.extract = golden("text-with-note").recorded;
    await chat.text("14 lunch at Sandwich Shop on Oct 25, didnt pak it, was to tierd, my lunch i mean");
    const [counter, counterDetails] = chat.last().text.split("\n");
    expect(counter).toMatch(/^Sandwich Shop · \$/);
    expect(counterDetails).toContain(" · Fast Food · ");
    expect(counterDetails).not.toContain(" · via ");
    await chat.tap(chat.last(), "Confirm");

    expect(
      await sql(
        `select t.amount::text, v.name as venue, c.name as channel
         from transactions t left join venues v on v.id = t.venue_id
         left join channels c on c.id = t.channel_id order by t.amount`,
      ),
    ).toEqual([
      { amount: "14.00", venue: "Fast Food", channel: null },
      { amount: "29.30", venue: "Fast Food", channel: "DoorDash" },
    ]);
  });

  it("tapping Confirm twice saves once and says it was already handled", async () => {
    gemini.extract = golden("text-with-note").recorded;
    await chat.text("14 lunch at Sandwich Shop on Oct 25, didnt pak it, was to tierd, my lunch i mean");
    const card = chat.last();
    await chat.tap(card, "Confirm");
    // The card now shows ✅ Saved; a raced second tap still carries Confirm's data.
    await chat.press(card, card.buttons[0].data);

    expect(chat.acks()).toEqual(["Saved: Sandwich Shop · $14.00.", "Already handled: Sandwich Shop · $14.00 was saved."]);
    expect(await ledger.transactions()).toHaveLength(1);
  });

  it("Discard drops the purchase, and a second tap says it was already handled", async () => {
    gemini.extract = golden("text-with-note").recorded;
    await chat.text("14 lunch at Sandwich Shop on Oct 25, didnt pak it, was to tierd, my lunch i mean");
    const card = chat.last();
    await chat.tap(card, "Discard");
    await chat.tap(card, "Discard");

    expect(chat.acks()).toEqual(["Discarded: Sandwich Shop · $14.00.", "Already handled: Sandwich Shop · $14.00 was discarded."]);
    expect(await ledger.transactions()).toEqual([]);
    expect((await ledger.ingestions())[0].status).toBe("discarded");
  });

  it("a purchase with no date uses today, warns, and can still be confirmed", async () => {
    gemini.extract = golden("no-place-lines").recorded;
    const before = todayToronto();
    await chat.text("12 lunch and 4 coffee");
    const after = todayToronto();

    const card = chat.last();
    // A run that crosses midnight may default to either day.
    const [title, details] = card.text.split("\n");
    expect(title).toBe("Lunch and coffee · $16.00");
    expect(details).toMatch(/^Expense · [A-Z][a-z]{2} \d{1,2}(, \d{4})? · /);
    const date = [before, after].find((d) => shownDate(d) === details.split(" · ")[1]);
    expect(date).toBeDefined();
    expect(card.text).toContain("! date defaulted to today");
    await chat.tap(card, "Confirm");
    expect(await ledger.transactions()).toMatchObject([{ date }]);
  });

  it("laundromat machine cycles are Housing / Laundry and are saved with no item type", async () => {
    gemini.extract = golden("laundromat-cycles").recorded;
    await chat.text("5 - washing machine, 3 - dryer");

    const card = chat.last();
    expect(card.text.split("\n")).toContain(
      "Washing machine / Housing / Laundry subcategory defaults to needs | 5.00 | Laundry | needs",
    );
    expect(card.text).not.toContain("Laundry Supply");
    await chat.tap(card, "Confirm");
    expect(
      await sql(
        `select i.description, s.name as subcategory, i.item_type_id
         from transaction_items i join subcategories s on s.id = i.subcategory_id
         order by i.description`,
      ),
    ).toEqual([
      { description: "Dryer", subcategory: "Laundry", item_type_id: null },
      { description: "Washing machine", subcategory: "Laundry", item_type_id: null },
    ]);
  });

  it("travel gear bought for a trip is saved as Shopping with the Travel tag, never Other travel", async () => {
    gemini.extract = golden("rules-override").recorded;
    await chat.text(
      "18.40 taxi home from the airport on Oct 24, and 24.00 for a neck pouch, 9.00 for a luggage tag and 6.00 for a travel bottle at Gate Goods for my next trip",
    );

    const [, gear] = chat.replies();
    const gearLines = gear.text.split("\n");
    expect(gearLines).toContain("🏷 Travel");
    expect(gearLines).toContain(
      "Neck pouch / no rule covers clothing; Clothing and accessories hint is wants | 24.00 | Clothing and accessories | wants",
    );
    expect(gearLines).toContain("Luggage tag / no rule covers it and Other shopping has no hint; wants | 9.00 | Other shopping | wants");
    expect(gear.text).not.toContain("Other travel");
    await chat.tap(gear, "Confirm");
    expect(
      await sql(
        `select i.description, c.name as category, s.name as subcategory
         from transaction_items i join subcategories s on s.id = i.subcategory_id
         join categories c on c.id = s.category_id
         order by i.description`,
      ),
    ).toEqual([
      { description: "Luggage tag", category: "Shopping", subcategory: "Other shopping" },
      { description: "Neck pouch", category: "Shopping", subcategory: "Clothing and accessories" },
      { description: "Travel bottle", category: "Shopping", subcategory: "Other shopping" },
    ]);
  });

  it("a music streaming subscription is saved as Shopping / Memberships, not an activity", async () => {
    gemini.extract = golden("rules-default-hint").recorded;
    await chat.text(
      "paid 65.00 to Northwind Telecom for the internet bill and 11.99 to Tunewave for my monthly music streaming subscription",
    );

    const [, music] = chat.replies();
    expect(music.text.split("\n")).toContain(
      "Music streaming subscription / no rule covers subscriptions; Memberships hint is wants | 11.99 | Memberships | wants",
    );
    expect(music.text).not.toContain("Entertainment and activities");
    await chat.tap(music, "Confirm");
    expect(
      await sql(
        `select i.description, s.name as subcategory, i.bucket
         from transaction_items i join subcategories s on s.id = i.subcategory_id`,
      ),
    ).toEqual([{ description: "Music streaming subscription", subcategory: "Memberships", bucket: "wants" }]);
  });

  it("someone else paying is saved with them as the funder", async () => {
    const recorded = golden("paid-by-family").recorded as { events: { funded_by: string }[] };
    gemini.extract = recorded;
    await chat.text("20 dinner at Salad Bar on Oct 24, my family paid");

    expect(chat.last().text.split("\n")[1]).toContain(` · paid by ${recorded.events[0].funded_by} · `);
    await chat.tap(chat.last(), "Confirm");
    expect(await ledger.transactions()).toMatchObject([{ funder: "family", amount: "20.00" }]);
  });

  it("moving money to savings is saved as a transfer to that account", async () => {
    gemini.extract = { events: [deposit] };
    await chat.text("moved 50 to my emergency fund on Oct 26");

    expect(chat.last().text.split("\n")[1]).toContain(" · chequing → Emergency fund · ");
    await chat.tap(chat.last(), "Confirm");
    expect(await ledger.transactions()).toMatchObject([
      { type: "transfer", from_account: null, account: "Emergency fund", funder: null, lines: 0 },
    ]);
  });

  it("an extra payment on a car loan is saved as a transfer to that debt account", async () => {
    await sql("insert into accounts (name, kind) values ('Car loan', 'debt')");
    try {
      gemini.extract = {
        events: [
          { ...deposit, amount: "200.00", date: "2026-10-28", description: "Extra car loan payment", to_account: "Car loan" },
        ],
      };
      await chat.text("paid 200 extra on my car loan on Oct 28");

      expect(gemini.lastSystem.split("\n")).toContain("Accounts: Car loan, Emergency fund, Retirement account");
      expect(chat.last().text.split("\n")[1]).toContain(" · chequing → Car loan · ");
      expect(labels(chat.last())).toEqual(REVIEW);
      await chat.tap(chat.last(), "Confirm");
      expect(await ledger.transactions()).toMatchObject([
        { type: "transfer", amount: "200.00", from_account: null, account: "Car loan", funder: null, lines: 0 },
      ]);
      expect(await sql("select a.kind from transactions t join accounts a on a.id = t.to_account_id")).toEqual([
        { kind: "debt" },
      ]);
    } finally {
      await resetData();
      await sql("delete from accounts where name = 'Car loan'");
    }
  });

  it("taking money out of savings and moving it between accounts are saved with the account each leaves", async () => {
    gemini.extract = golden("transfer-withdrawal").recorded;
    await chat.text(
      "moved 50 to my emergency fund on Oct 26, took 200 out of my emergency fund on Oct 27, and moved 500 from the emergency fund to my retirement account on Oct 28",
    );

    const [put, out, move] = chat.replies().slice(-3);
    expect(put.text.split("\n")[1]).toContain(" · chequing → Emergency fund · ");
    expect(out.text.split("\n").slice(0, 3)).toEqual([
      "Transfer from emergency fund · $200.00 (2 of 3)",
      `Transfer · ${shownDate("2026-10-27")} · Emergency fund → chequing · not recurring`,
      "✓ checks passed",
    ]);
    expect(labels(out)).toEqual(REVIEW);
    expect(move.text.split("\n")[1]).toContain(" · Emergency fund → Retirement account · ");
    expect(labels(move)).toEqual(REVIEW);

    await chat.tap(put, "Confirm");
    await chat.tap(out, "Confirm");
    await chat.tap(move, "Confirm");
    expect(await ledger.transactions()).toMatchObject([
      { type: "transfer", amount: "50.00", from_account: null, account: "Emergency fund", lines: 0 },
      { type: "transfer", amount: "200.00", from_account: "Emergency fund", account: null, lines: 0 },
      { type: "transfer", amount: "500.00", from_account: "Emergency fund", account: "Retirement account", lines: 0 },
    ]);
  });

  it.each([
    ["names no account", { from_account: null, to_account: null }, "✗ transfer requires from_account or to_account"],
    ["names an account that is not in the list", { from_account: "Vacation fund" }, "✗ unknown account: Vacation fund"],
    [
      "leaves and enters the same account",
      { from_account: "Emergency fund", to_account: "Emergency fund" },
      "✗ transfer from and to the same account: Emergency fund",
    ],
  ])("a transfer that %s gets a card without Confirm and saves nothing", async (_name, over, error) => {
    gemini.extract = { events: [{ ...withdrawal, ...over }] };
    await chat.text("took 200 out of savings");

    expect(chat.last().text).toContain(error);
    expect(labels(chat.last())).not.toContain("Confirm");
    expect(await ledger.ingestions()).toEqual([]);
  });
});

describe("receipts and voice notes", () => {
  it("a receipt photo is archived and offered for Confirm", async () => {
    const recorded = golden("receipt-with-caption").recorded as { events: unknown[] };
    gemini.extract = { events: [recorded.events[0]] };
    await chat.photo();

    const [row] = await ledger.ingestions();
    expect(uploads()).toEqual([
      expect.objectContaining({ Bucket: BUCKET, Key: row.media_path }),
    ]);
    expect(row.media_path).toMatch(new RegExp(`^photo/\\d{4}-\\d{2}/${row.id}\\.jpg$`));
    expect(labels(chat.last())).toEqual(REVIEW);
  });

  it("the card's Confirm is green, Discard red, and Edit comes before Fix date", async () => {
    gemini.extract = golden("text-with-note").recorded;
    await chat.text("14 lunch at Sandwich Shop on Oct 25");

    expect(chat.last().buttons.map((b) => [b.text, b.style])).toEqual([
      ["Confirm", "success"],
      ["Discard", "danger"],
      ["Edit", undefined],
      ["Fix date", undefined],
    ]);
  });

  it("a receipt with no printed date is saved without Confirm until a date is given", async () => {
    gemini.extract = golden("receipt-no-date").recorded;
    await chat.photo();

    const card = chat.last();
    expect(card.text).toContain("✗ date missing: send YYYY-MM-DD, Aug 10, or yesterday");
    expect(labels(card)).toEqual(["Discard", "Edit", "Fix date"]);
    expect((await ledger.ingestions())[0].status).toBe("pending");

    await chat.tap(card, "Fix date");
    await chat.text("yesterday");
    await chat.tap(chat.last(), "Confirm");
    expect(await ledger.transactions()).toMatchObject([{ amount: "12.30" }]);
  });

  it("a themed T-shirt and keychain on one receipt are both saved as Clothing and accessories, not an activity", async () => {
    gemini.extract = golden("receipt-no-date").recorded;
    await chat.photo();

    const card = chat.last();
    const rows = card.text.split("\n");
    const why = "no rule covers clothing; Clothing and accessories hint is wants";
    expect(rows).toContain(`Cup final T-shirt / ${why} | 8.30 | Clothing and accessories | wants`);
    expect(rows).toContain(`Cup final keychain / ${why} | 4.00 | Clothing and accessories | wants`);
    expect(card.text).not.toContain("Entertainment and activities");
    await chat.tap(card, "Fix date");
    await chat.text("yesterday");
    await chat.tap(chat.last(), "Confirm");
    expect(
      await sql(
        `select i.description, s.name as subcategory
         from transaction_items i join subcategories s on s.id = i.subcategory_id
         order by i.amount desc`,
      ),
    ).toEqual([
      { description: "Cup final T-shirt", subcategory: "Clothing and accessories" },
      { description: "Cup final keychain", subcategory: "Clothing and accessories" },
    ]);
  });

  it("a voice note is archived as audio and offered for Confirm with today's date", async () => {
    gemini.extract = golden("voice-note").recorded;
    const before = todayToronto();
    await chat.voice();
    const after = todayToronto();

    const [row] = await ledger.ingestions();
    expect(row.source).toBe("voice");
    expect(uploads()).toEqual([
      expect.objectContaining({ Key: row.media_path, ContentType: "audio/ogg" }),
    ]);
    expect(row.media_path).toMatch(new RegExp(`^voice/\\d{4}-\\d{2}/${row.id}\\.ogg$`));
    const [title, details] = chat.last().text.split("\n");
    expect(title).toBe("Coffee Cart · $3.25");
    expect(details).toMatch(/^Expense · [A-Z][a-z]{2} \d{1,2}(, \d{4})? · /);
    expect([before, after].map(shownDate)).toContain(details.split(" · ")[1]);
    expect(labels(chat.last())).toEqual(REVIEW);
  });
});

describe("only the owner can use the bot", () => {
  it("a message from another chat is ignored: no reply, nothing saved, Gemini not called", async () => {
    gemini.extract = golden("text-with-note").recorded;
    const result = await chat.text("14 lunch at Sandwich Shop", STRANGER);

    expect(result.body).toBe("ignored");
    expect(chat.replies()).toEqual([]);
    expect(gemini.calls).toEqual([]);
    expect(await ledger.ingestions()).toEqual([]);
  });

  it("a button tapped from another chat does nothing", async () => {
    gemini.extract = golden("text-with-note").recorded;
    await chat.text("14 lunch at Sandwich Shop on Oct 25, didnt pak it, was to tierd, my lunch i mean");
    const result = await chat.tap(chat.last(), "Confirm", STRANGER);

    expect(result.body).toBe("ignored");
    expect(chat.acks()).toEqual([]);
    expect(await ledger.transactions()).toEqual([]);
  });

  it("a request without the webhook secret is refused and nothing happens", async () => {
    const result = await chat.withSecret("wrong-secret", "14 lunch");

    expect(result.statusCode).toBe(401);
    expect(chat.replies()).toEqual([]);
    expect(await ledger.ingestions()).toEqual([]);
  });
});
