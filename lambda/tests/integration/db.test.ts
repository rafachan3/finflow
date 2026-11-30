import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { validateExtraction, type Extraction } from "../../src/extraction.js";
import { closeHelpers, resetData, sql, withClient } from "./db-helpers.js";
import { merchantKey } from "../../src/commands.js";
import { expense, income, pending, transfer } from "./fixtures.js";

vi.mock("../../src/config.js", async () => {
  const { testDbUrl } = await import("./env.js");
  return { getDbUrl: async () => testDbUrl() };
});

const db = await import("../../src/db.js");

afterAll(async () => {
  await db.closePool();
  await closeHelpers();
});
beforeEach(resetData);

async function save(updateId: number, ...events: Extraction[]): Promise<string[]> {
  const result = await db.insertPendingIngestions(
    events.map((e, i) => pending(updateId, e, i)),
  );
  if (result === "duplicate") throw new Error("unexpected duplicate");
  return result.map((r) => r.id);
}

async function status(id: string): Promise<string> {
  const [row] = await sql<{ status: string }>(
    "select status from ingestions where id = $1",
    [id],
  );
  return row.status;
}

async function count(table: string): Promise<number> {
  const [row] = await sql<{ n: number }>(`select count(*)::int n from ${table}`);
  return row.n;
}

describe("insertPendingIngestions", () => {
  it("saves every event of one update as pending, in order", async () => {
    const ids = await save(100, expense(), income());
    const rows = await sql(
      "select id::text, event_index, status, source from ingestions order by event_index",
    );
    expect(rows).toEqual([
      { id: ids[0], event_index: 0, status: "pending", source: "text" },
      { id: ids[1], event_index: 1, status: "pending", source: "text" },
    ]);
  });

  it("rejects a retry that produced different event indexes", async () => {
    await save(101, expense());
    const retry = await db.insertPendingIngestions([pending(101, income(), 1)]);
    expect(retry).toBe("duplicate");
    expect(await count("ingestions")).toBe(1);
  });

  it("lets exactly one of two concurrent inserts of one update win", async () => {
    // Two module instances = two pools = two real connections racing.
    vi.resetModules();
    const a = await import("../../src/db.js");
    vi.resetModules();
    const b = await import("../../src/db.js");
    try {
      const results = await Promise.all([
        a.insertPendingIngestions([pending(102, expense(), 0)]),
        b.insertPendingIngestions([
          pending(102, income(), 1),
          pending(102, transfer(), 2),
        ]),
      ]);
      expect(results.filter((r) => r === "duplicate")).toHaveLength(1);
      const winner = results.find((r) => r !== "duplicate") as { id: string }[];
      const rows = await sql<{ id: string }>("select id::text from ingestions");
      expect(rows.map((r) => r.id).sort()).toEqual(winner.map((w) => w.id).sort());
    } finally {
      await a.closePool();
      await b.closePool();
    }
  });
});

describe("confirmIngestion", () => {
  it("writes an expense with its lines, tags, venue, merchant, funder and note", async () => {
    const [id] = await save(200, expense());
    await expect(db.confirmIngestion(id)).resolves.toMatchObject({ status: "confirmed" });

    const [tx] = await sql<{ id: string }>(
      `select t.id::text, t.occurred_on::text as date, t.type::text, t.amount::text,
              t.currency, t.description, t.notes, m.name as merchant, v.name as venue,
              f.name as funder, t.income_source_id, t.to_account_id
       from transactions t
       left join merchants m on m.id = t.merchant_id
       left join venues v on v.id = t.venue_id
       left join funding_sources f on f.id = t.funding_source_id`,
    );
    expect(tx).toEqual({
      id: expect.any(String),
      date: "2026-10-20",
      type: "expense",
      amount: "12.50",
      currency: "CAD",
      description: "groceries",
      notes: "stocking up",
      merchant: "Acme Mart",
      venue: "Supermarket",
      funder: "self",
      income_source_id: null,
      to_account_id: null,
    });

    const items = await sql(
      `select i.description, i.amount::text, s.name as subcategory,
              it.name as item_type, i.bucket::text
       from transaction_items i
       join subcategories s on s.id = i.subcategory_id
       left join item_types it on it.id = i.item_type_id
       order by i.amount`,
    );
    expect(items).toEqual([
      { description: "milk", amount: "4.50", subcategory: "Groceries", item_type: "Ingredients & Staples", bucket: "needs" },
      { description: "cookies", amount: "8.00", subcategory: "Groceries", item_type: "Snacks & Sweets", bucket: "wants" },
    ]);

    const tags = await sql(
      "select g.name from transaction_tags tt join tags g on g.id = tt.tag_id",
    );
    expect(tags).toEqual([{ name: "Social" }]);

    const [ing] = await sql(
      "select status, transaction_id::text from ingestions where id = $1",
      [id],
    );
    expect(ing).toEqual({ status: "confirmed", transaction_id: tx.id });
  });

  it("writes a line's own tags on that line only, and the header's on the transaction", async () => {
    const [milk, cookies] = expense().items;
    const [id] = await save(205, expense({ items: [milk, { ...cookies, tags: ["Partner"] }] }));
    await db.confirmIngestion(id);

    const lineTags = await sql(
      `select i.description, g.name as tag
       from transaction_item_tags lt
       join transaction_items i on i.id = lt.transaction_item_id
       join tags g on g.id = lt.tag_id`,
    );
    expect(lineTags).toEqual([{ description: "cookies", tag: "Partner" }]);
    expect(
      await sql("select g.name from transaction_tags tt join tags g on g.id = tt.tag_id"),
    ).toEqual([{ name: "Social" }]);
  });

  it("writes a line's own note on that line only, and the header's on the transaction", async () => {
    const [milk, cookies] = expense().items;
    const [id] = await save(211, expense({ notes: "stocking up", items: [milk, { ...cookies, note: "for the party" }] }));
    await db.confirmIngestion(id);

    expect(await sql("select description, note from transaction_items order by amount")).toEqual([
      { description: "milk", note: null },
      { description: "cookies", note: "for the party" },
    ]);
    expect(await sql("select notes from transactions")).toEqual([{ notes: "stocking up" }]);
  });

  it("confirms a row stored before line tags, with no tags on its lines", async () => {
    const [id] = await save(206, expense());
    await expect(db.confirmIngestion(id)).resolves.toMatchObject({ status: "confirmed" });
    expect(await count("transaction_item_tags")).toBe(0);
  });

  it("confirms a row stored before tags were deduplicated, with a repeated header tag", async () => {
    const [id] = await save(210, expense({ tags: ["Social", "Social"] }));
    await expect(db.confirmIngestion(id)).resolves.toMatchObject({ status: "confirmed" });
    expect(
      await sql("select g.name from transaction_tags tt join tags g on g.id = tt.tag_id"),
    ).toEqual([{ name: "Social" }]);
  });

  it("rolls back Confirm on a line tag that is not in the Tags list", async () => {
    // Stored without normalizeTaxonomyNames, which would have dropped it.
    const [milk, cookies] = expense().items;
    const [id] = await save(209, expense({ items: [milk, { ...cookies, tags: ["NotATag"] }] }));
    await expect(db.confirmIngestion(id)).rejects.toThrow("unknown tag at Confirm: NotATag");
    expect(await count("transactions")).toBe(0);
    expect(await count("transaction_item_tags")).toBe(0);
    expect(await status(id)).toBe("pending");
  });

  it("writes income and transfer tags on the transaction", async () => {
    await db.confirmIngestion((await save(207, income({ tags: ["Travel"] })))[0]);
    await db.confirmIngestion((await save(208, transfer({ tags: ["Travel"] })))[0]);
    const [{ n }] = await sql<{ n: number }>(
      "select count(*)::int n from transaction_tags tt join tags g on g.id = tt.tag_id where g.name = 'Travel'",
    );
    expect(n).toBe(2);
    expect(await count("transaction_item_tags")).toBe(0);
  });

  it("writes income with its source and no funder or lines", async () => {
    const [id] = await save(201, income());
    await db.confirmIngestion(id);
    const [tx] = await sql(
      `select t.type::text, s.name as source, t.funding_source_id
       from transactions t join income_sources s on s.id = t.income_source_id`,
    );
    expect(tx).toEqual({ type: "income", source: "Salary", funding_source_id: null });
    expect(await count("transaction_items")).toBe(0);
  });

  it("writes a transfer to its account", async () => {
    const [id] = await save(202, transfer());
    await db.confirmIngestion(id);
    const [tx] = await sql(
      `select t.type::text, a.name as account, t.funding_source_id
       from transactions t join accounts a on a.id = t.to_account_id`,
    );
    expect(tx).toEqual({ type: "transfer", account: "Emergency fund", funding_source_id: null });
  });

  it("writes a withdrawal and a move between accounts with the account each leaves", async () => {
    const [withdrawal] = await save(209, transfer({ from_account: "Emergency fund", to_account: null }));
    const [move] = await save(210, transfer({ from_account: "Emergency fund", to_account: "Retirement account" }));
    await db.confirmIngestion(withdrawal);
    await db.confirmIngestion(move);
    const rows = await sql(
      `select f.name as from_account, a.name as to_account
       from transactions t
       join accounts f on f.id = t.from_account_id
       left join accounts a on a.id = t.to_account_id
       order by a.name nulls first`,
    );
    expect(rows).toEqual([
      { from_account: "Emergency fund", to_account: null },
      { from_account: "Emergency fund", to_account: "Retirement account" },
    ]);
  });

  it("records who paid when someone else funded it", async () => {
    const [id] = await save(203, expense({ funded_by: "family" }));
    await db.confirmIngestion(id);
    const [tx] = await sql(
      "select f.name as funder from transactions t join funding_sources f on f.id = t.funding_source_id",
    );
    expect(tx).toEqual({ funder: "family" });
  });

  it("saves a merchant that is not in the lookup as no merchant", async () => {
    const [id] = await save(204, expense({ merchant: "Corner Store" }));
    await expect(db.confirmIngestion(id)).resolves.toMatchObject({ status: "confirmed" });
    const [tx] = await sql("select merchant_id from transactions");
    expect(tx).toEqual({ merchant_id: null });
  });

  it("links the merchant a name names over another merchant whose alias is that name", async () => {
    // The alias holder is inserted first, so ordering by id alone would pick it.
    await sql(`insert into merchants (name, aliases) values ('Maple Kiosk', '{"Acme Mart Pharmacy"}'), ('Acme Mart Pharmacy', '{}')`);
    for (const [i, merchant] of ["Acme Mart Pharmacy", "acme mart  PHARMACY"].entries()) {
      const [id] = await save(270 + i, expense({ merchant }));
      await db.confirmIngestion(id);
    }
    expect(await sql("select m.name from transactions t join merchants m on m.id = t.merchant_id")).toEqual([
      { name: "Acme Mart Pharmacy" },
      { name: "Acme Mart Pharmacy" },
    ]);
  });

  it("loads only usable aliases, so a null, blank or delimiter-holding one breaks neither the checks nor Confirm", async () => {
    await sql(`insert into merchants (name, aliases) values ('Maple Kiosk', array[null, '  ', 'MAPLE, KIOSK', 'MAPLE KIOSK)', 'MAPLE KIOSK #12'])`);
    const taxonomy = await db.loadTaxonomy();
    expect(taxonomy.merchantAliases["Maple Kiosk"]).toEqual(["MAPLE KIOSK #12"]);
    expect(validateExtraction(expense({ merchant: "Maple, Kiosk" }), taxonomy).warnings).toContain(
      'merchant "Maple, Kiosk" is not in lookup; will save without merchant',
    );
    for (const [i, merchant] of ["maple kiosk #12", "MAPLE, KIOSK"].entries()) {
      await db.confirmIngestion((await save(280 + i, expense({ merchant, description: merchant })))[0]);
    }
    const rows = await sql("select t.description, m.name from transactions t left join merchants m on m.id = t.merchant_id");
    expect(rows).toEqual(
      expect.arrayContaining([
        { description: "maple kiosk #12", name: "Maple Kiosk" },
        { description: "MAPLE, KIOSK", name: null },
      ]),
    );
  });

  it("links a merchant named by one of its whole aliases, and never a longer name that starts with the merchant or an alias", async () => {
    const names = ["acme mart  WHOLESALE", "Acme Mart Pharmacy", "Acme Mart Wholesale Annex"];
    for (const [i, merchant] of names.entries()) {
      const [id] = await save(260 + i, expense({ merchant, description: merchant }));
      await db.confirmIngestion(id);
    }
    const rows = await sql("select t.description, m.name from transactions t left join merchants m on m.id = t.merchant_id");
    expect(rows).toHaveLength(3);
    expect(rows).toEqual(
      expect.arrayContaining([
        { description: "acme mart  WHOLESALE", name: "Acme Mart" },
        { description: "Acme Mart Pharmacy", name: null },
        { description: "Acme Mart Wholesale Annex", name: null },
      ]),
    );
  });

  it("reports already handled on a second tap and writes one transaction", async () => {
    const [id] = await save(205, expense());
    await db.confirmIngestion(id);
    await expect(db.confirmIngestion(id)).resolves.toBe("already_handled");
    expect(await count("transactions")).toBe(1);
  });

  it("rejects a row that fails checks and writes nothing", async () => {
    const bad = expense({
      amount: "4.50",
      items: [{ ...expense().items[0], subcategory: "Nope" }],
    });
    const [id] = await save(206, bad);
    await expect(db.confirmIngestion(id)).rejects.toThrow(/failed checks/);
    expect(await count("transactions")).toBe(0);
    expect(await status(id)).toBe("pending");
  });

  it("will not confirm a discarded row", async () => {
    const [id] = await save(207, expense());
    await db.discardIngestion(id);
    await expect(db.confirmIngestion(id)).resolves.toBe("already_handled");
    expect(await count("transactions")).toBe(0);
  });
});

describe("discardIngestion", () => {
  it("discards a pending row once", async () => {
    const [id] = await save(250, expense());
    await expect(db.discardIngestion(id)).resolves.toBe("discarded");
    await expect(db.discardIngestion(id)).resolves.toBe("already_handled");
    expect(await status(id)).toBe("discarded");
  });

  it("leaves a confirmed row alone", async () => {
    const [id] = await save(251, expense());
    await db.confirmIngestion(id);
    await expect(db.discardIngestion(id)).resolves.toBe("already_handled");
    expect(await status(id)).toBe("confirmed");
  });
});

describe("waiting for a date or a correction", () => {
  it("routes a date reply to the waiting row and then stops waiting", async () => {
    const [a] = await save(300, expense());
    await expect(db.setIngestionAwaitingDate(a)).resolves.toBe("started");
    await expect(db.findAwaitingIngestion()).resolves.toMatchObject({
      id: a,
      status: "awaiting_date",
    });
    await expect(
      db.applyIngestionDate(a, expense({ date: "2026-10-01" })),
    ).resolves.toBe(true);
    const [row] = await sql(
      "select status, extraction->>'date' as date from ingestions where id = $1",
      [a],
    );
    expect(row).toEqual({ status: "pending", date: "2026-10-01" });
    await expect(db.findAwaitingIngestion()).resolves.toBeNull();
  });

  it("lets only one card wait at a time", async () => {
    const [a, b] = await save(301, expense(), income());
    await db.setIngestionAwaitingDate(a);
    await expect(db.setIngestionAwaitingDate(b)).resolves.toBe("busy");
    await expect(db.setIngestionAwaitingEdit(b)).resolves.toBe("busy");
    expect(await status(b)).toBe("pending");
  });

  it("applies a correction only while the row awaits an edit", async () => {
    const [a] = await save(302, expense());
    await expect(db.setIngestionAwaitingEdit(a)).resolves.toBe("started");
    await expect(db.applyIngestionDate(a, expense())).resolves.toBe(false);
    await expect(
      db.applyIngestionEdit(a, expense({ description: "fixed" })),
    ).resolves.toBe(true);
    const [row] = await sql(
      "select status, extraction->>'description' as description from ingestions where id = $1",
      [a],
    );
    expect(row).toEqual({ status: "pending", description: "fixed" });
  });

  it("reports already handled when the row is no longer pending", async () => {
    const [a] = await save(303, expense());
    await db.confirmIngestion(a);
    await expect(db.setIngestionAwaitingDate(a)).resolves.toBe("already_handled");
  });

  it("frees the wait when the waiting card is discarded", async () => {
    const [a, b] = await save(304, expense(), income());
    await db.setIngestionAwaitingDate(a);
    await db.discardIngestion(a);
    await expect(db.setIngestionAwaitingDate(b)).resolves.toBe("started");
  });

  it("Keep as is restores a waiting row to pending once, without changing the extraction", async () => {
    const [a] = await save(305, expense({ date: "2026-10-02", description: "kept" }));
    await db.setIngestionAwaitingDate(a);
    await expect(db.restoreIngestionPending(a)).resolves.toMatchObject({
      id: a,
      extraction: expect.objectContaining({ date: "2026-10-02", description: "kept" }),
    });
    expect(await status(a)).toBe("pending");
    await expect(db.restoreIngestionPending(a)).resolves.toBeNull();
    await expect(db.findAwaitingIngestion()).resolves.toBeNull();
  });
});

describe("applyIngestionCorrection", () => {
  it("replaces a pending row's extraction only when it still holds the base", async () => {
    const base = expense();
    const [a] = await save(320, base);
    const description = async () =>
      (await sql<{ d: string }>("select extraction->>'description' as d from ingestions where id = $1", [a]))[0].d;

    await expect(db.applyIngestionCorrection(a, base, expense({ description: "fixed" }))).resolves.toBe(true);
    expect(await description()).toBe("fixed");

    await expect(db.applyIngestionCorrection(a, base, expense({ description: "again" }))).resolves.toBe(false);
    expect(await description()).toBe("fixed");

    const [b] = await save(321, base);
    await db.confirmIngestion(b);
    await expect(db.applyIngestionCorrection(b, base, expense({ description: "late" }))).resolves.toBe(false);
  });
});

describe("listPendingIngestions", () => {
  async function saveFrom(chatId: number, updateId: number, ...events: Extraction[]) {
    const rawPayload = { update_id: updateId, message: { chat: { id: chatId } } };
    const result = await db.insertPendingIngestions(
      events.map((e, i) => ({ ...pending(updateId, e, i), rawPayload })),
    );
    if (result === "duplicate") throw new Error("unexpected duplicate");
    return result.map((r) => r.id);
  }

  it("lists the chat's open rows oldest first, including waiting, skipping handled and other chats' rows", async () => {
    const [a, confirmed] = await saveFrom(1001, 400, expense(), income());
    await db.confirmIngestion(confirmed);
    const [waiting] = await saveFrom(1001, 401, expense({ description: "waiting one" }));
    await db.setIngestionAwaitingDate(waiting);
    await saveFrom(2002, 402, expense({ description: "not yours" }));
    const [b, c] = await saveFrom(1001, 403, expense({ description: "later" }), income());

    const rows = await db.listPendingIngestions(1001);
    expect(rows.map((r) => [r.id, r.status, r.extraction.description])).toEqual([
      [a, "pending", "groceries"],
      [waiting, "awaiting_date", "waiting one"],
      [b, "pending", "later"],
      [c, "pending", "paycheque"],
    ]);
  });
});

describe("findDuplicates", () => {
  let nextUpdate = 600;

  /** Saves one message from the owner's chat; a photo message carries its sizes' unique ids. */
  async function card(
    events: Extraction[],
    photo?: { file_unique_id: string; file_size: number }[],
  ): Promise<string[]> {
    const updateId = nextUpdate++;
    const message = photo ? { chat: { id: 1001 }, photo } : { chat: { id: 1001 } };
    const result = await db.insertPendingIngestions(
      events.map((e, i) => ({
        ...pending(updateId, e, i),
        source: photo ? ("photo" as const) : ("text" as const),
        rawPayload: { update_id: updateId, message },
      })),
    );
    if (result === "duplicate") throw new Error("unexpected duplicate");
    return result.map((r) => r.id);
  }

  async function confirmed(extraction: Extraction): Promise<string> {
    const [id] = await card([extraction]);
    await db.confirmIngestion(id);
    return id;
  }

  it("matches the same type and amount 3 days apart, but not 4", async () => {
    await confirmed(expense({ date: "2026-10-20" }));
    const [near] = await card([expense({ date: "2026-10-23" })]);
    expect(await db.findDuplicates(near)).toEqual([
      { rule: "amount", status: "saved", date: "2026-10-20", amount: "12.50", description: "groceries" },
    ]);

    await db.discardIngestion(near);
    const [far] = await card([expense({ date: "2026-10-24" })]);
    expect(await db.findDuplicates(far)).toEqual([]);
  });

  it("an income from another source does not match, the same source does", async () => {
    await confirmed(income());
    const [refund] = await card([income({ income_source: "Refund" })]);
    expect(await db.findDuplicates(refund)).toEqual([]);

    await db.discardIngestion(refund);
    const [salary] = await card([income({ date: "2026-10-22" })]);
    expect(await db.findDuplicates(salary)).toMatchObject([
      { rule: "amount", status: "saved", date: "2026-10-20", amount: "200.00" },
    ]);
  });

  it("a transfer matches", async () => {
    await confirmed(transfer());
    const [again] = await card([transfer({ date: "2026-10-21" })]);
    expect(await db.findDuplicates(again)).toMatchObject([
      { rule: "amount", status: "saved", amount: "50.00", description: "to savings" },
    ]);
  });

  it("a transfer between other accounts does not match, saved or pending; the same accounts do", async () => {
    await confirmed(transfer());
    await card([transfer({ from_account: "Emergency fund", to_account: "Retirement account" })]);
    const [withdrawal] = await card([transfer({ from_account: "Emergency fund", to_account: null })]);
    expect(await db.findDuplicates(withdrawal)).toEqual([]);
    const [move] = await card([
      transfer({ date: "2026-10-21", from_account: "Emergency fund", to_account: "Retirement account" }),
    ]);
    expect(await db.findDuplicates(move)).toMatchObject([{ rule: "amount", status: "pending" }]);
  });

  it("finds confirmed and pending matches, nearest first and saved ahead of pending on a tie", async () => {
    await confirmed(expense({ date: "2026-10-20", description: "saved one" }));
    await card([expense({ date: "2026-10-20", description: "open one" })]);
    await card([expense({ date: "2026-10-23", description: "open nearer" })]);
    const [current] = await card([expense({ date: "2026-10-22" })]);

    expect(
      (await db.findDuplicates(current)).map((m) => [m.status, m.date, m.description]),
    ).toEqual([
      ["pending", "2026-10-23", "open nearer"],
      ["saved", "2026-10-20", "saved one"],
      ["pending", "2026-10-20", "open one"],
    ]);
  });

  it("events of the same message never match each other, saved or not", async () => {
    const [first, second] = await card([expense(), expense()]);
    expect(await db.findDuplicates(second)).toEqual([]);

    await db.confirmIngestion(first);
    expect(await db.findDuplicates(second)).toEqual([]);
  });

  it("a discarded card is not a match", async () => {
    const [dropped] = await card([expense()]);
    await db.discardIngestion(dropped);
    const [current] = await card([expense()]);
    expect(await db.findDuplicates(current)).toEqual([]);
  });

  it("a dateless card uses the day it was sent in Toronto, on either side", async () => {
    await confirmed(expense({ date: "2026-10-17" }));
    const [dateless] = await card([expense({ date: "", date_source: "missing" })]);
    // 02:00 UTC on the 21st is still the 20th in Toronto: 3 days from the 17th.
    await sql("update ingestions set created_at = '2026-10-21T02:00:00Z' where id = $1", [dateless]);
    expect(await db.findDuplicates(dateless)).toMatchObject([
      { status: "saved", date: "2026-10-17" },
    ]);

    const [dated] = await card([expense({ date: "2026-10-23" })]);
    expect(await db.findDuplicates(dated)).toMatchObject([
      { status: "pending", date: "2026-10-20" },
    ]);
  });

  it("a photo whose largest size was sent before matches by photo, ahead of amount matches", async () => {
    const sizes = (large: string) => [
      { file_unique_id: "small-u", file_size: 10 },
      { file_unique_id: large, file_size: 900 },
    ];
    const [first] = await card([expense({ amount: "30.00", items: [] })], sizes("large-u"));
    await sql("update ingestions set created_at = '2026-10-26T15:00:00Z' where id = $1", [first]);
    await confirmed(expense());

    const [again] = await card([expense()], sizes("large-u"));
    expect(await db.findDuplicates(again)).toMatchObject([
      { rule: "photo", status: "pending", date: "2026-10-26" },
      { rule: "amount", status: "saved" },
    ]);

    const [other] = await card([expense({ amount: "40.00" })], sizes("other-u"));
    expect(await db.findDuplicates(other)).toEqual([]);
  });

  describe("parts", () => {
    /** One purchase of `amount`, a single line, on `date`. */
    const part = (amount: string, description: string, date = "2026-10-20", over: Partial<Extraction> = {}) =>
      expense({
        amount,
        description,
        date,
        items: [{ ...expense().items[0], description, amount }],
        ...over,
      });

    it("two or three entries a day either side that add up exactly to the card's total match", async () => {
      await confirmed(part("4.10", "Bagel", "2026-10-19"));
      await confirmed(part("7.35", "Pudding", "2026-10-21"));
      const [receipt] = await card([part("11.45", "Receipt", "2026-10-20")]);
      expect(await db.findDuplicates(receipt)).toEqual([
        {
          rule: "parts",
          status: "saved",
          date: "2026-10-21",
          amount: "11.45",
          description: "Pudding + Bagel",
          parts: 2,
        },
      ]);

      await db.discardIngestion(receipt);
      await confirmed(part("1.05", "Juice", "2026-10-20"));
      const [bigger] = await card([part("12.50", "Receipt", "2026-10-20")]);
      expect(await db.findDuplicates(bigger)).toMatchObject([{ rule: "parts", parts: 3 }]);
    });

    it("an open card counts as a part, and a pair with a pending part is pending", async () => {
      await confirmed(part("4.10", "Bagel"));
      await card([part("7.35", "Pudding")]);
      const [receipt] = await card([part("11.45", "Receipt")]);
      expect(await db.findDuplicates(receipt)).toMatchObject([
        { rule: "parts", status: "pending", parts: 2 },
      ]);
    });

    it("entries two days apart do not match as parts", async () => {
      await confirmed(part("4.10", "Bagel", "2026-10-18"));
      await confirmed(part("7.35", "Pudding", "2026-10-20"));
      const [receipt] = await card([part("11.45", "Receipt", "2026-10-20")]);
      expect(await db.findDuplicates(receipt)).toEqual([]);
    });

    it("a total off by one cent does not match as parts", async () => {
      await confirmed(part("4.10", "Bagel"));
      await confirmed(part("7.35", "Pudding"));
      const [high] = await card([part("11.46", "Receipt")]);
      expect(await db.findDuplicates(high)).toEqual([]);
      const [low] = await card([part("11.44", "Receipt")]);
      expect(await db.findDuplicates(low)).toEqual([]);
    });

    it("entries of another type do not match as parts, and a single entry is not a part", async () => {
      await confirmed(part("4.10", "Bagel"));
      await confirmed(income({ amount: "7.35", date: "2026-10-20" }));
      await confirmed(transfer({ amount: "7.35", date: "2026-10-20" }));
      const [receipt] = await card([part("11.45", "Receipt")]);
      expect(await db.findDuplicates(receipt)).toEqual([]);
    });

    it("the card's own message events never match as parts", async () => {
      const [first, second, total] = await card([
        part("4.10", "Bagel"),
        part("7.35", "Pudding"),
        part("11.45", "Receipt"),
      ]);
      expect(await db.findDuplicates(total)).toEqual([]);
      await db.confirmIngestion(first);
      await db.confirmIngestion(second);
      expect(await db.findDuplicates(total)).toEqual([]);
    });

    it("a discarded card is not a part", async () => {
      await confirmed(part("4.10", "Bagel"));
      const [dropped] = await card([part("7.35", "Pudding")]);
      await db.discardIngestion(dropped);
      const [receipt] = await card([part("11.45", "Receipt")]);
      expect(await db.findDuplicates(receipt)).toEqual([]);
    });

    it("an income card is not checked for parts", async () => {
      await confirmed(income({ amount: "4.10" }));
      await confirmed(income({ amount: "7.35" }));
      const [total] = await card([income({ amount: "11.45" })]);
      expect(await db.findDuplicates(total)).toEqual([]);
    });

    it("a single amount match comes ahead of a parts match and keeps its own count", async () => {
      await confirmed(part("11.45", "Whole receipt", "2026-10-18"));
      await confirmed(part("4.10", "Bagel"));
      await confirmed(part("7.35", "Pudding"));
      const [receipt] = await card([part("11.45", "Receipt")]);
      expect((await db.findDuplicates(receipt)).map((m) => [m.rule, m.description])).toEqual([
        ["amount", "Whole receipt"],
        ["parts", "Bagel + Pudding"],
      ]);
    });

    it("only the nearest 12 entries are tried as parts", async () => {
      // Twelve same-day entries of 1.00 fill the cap; the pair that would total 11.45 is the 13th and 14th.
      for (let i = 0; i < 12; i++) await confirmed(part("1.00", `Filler ${i}`, "2026-10-20"));
      await confirmed(part("4.10", "Bagel", "2026-10-21"));
      await confirmed(part("7.35", "Pudding", "2026-10-21"));
      const [receipt] = await card([part("11.45", "Receipt", "2026-10-20")]);
      expect(await db.findDuplicates(receipt)).toEqual([]);
    });
  });
});

describe("merchants", () => {
  it("lists the visible merchants sorted by name, and counts the hidden ones", async () => {
    await sql("insert into merchants (name) values ('Maple Kiosk'), ('Old Shop')");
    await sql("update merchants set hidden_at = now() where name = 'Old Shop'");
    expect(await db.listMerchants()).toEqual({
      names: ["Acme Mart", "Example Online", "Maple Kiosk"],
      hidden: 1,
    });
  });

  it("adds a merchant with no aliases, and the next taxonomy load has it", async () => {
    expect(await db.addMerchant("Maple Kiosk")).toMatchObject({ added: "Maple Kiosk", unhid: false, linked: 0 });
    expect(await sql("select aliases from merchants where name = 'Maple Kiosk'")).toEqual([
      { aliases: [] },
    ]);
    expect((await db.loadTaxonomy()).merchants).toContain("Maple Kiosk");
  });

  it("will not add a name that matches a merchant in another case, and reports the existing spelling", async () => {
    expect(await db.addMerchant("acme MART")).toMatchObject({ exists: "Acme Mart", linked: 0 });
    expect(await db.addMerchant("Acme Mart")).toMatchObject({ exists: "Acme Mart", linked: 0 });
    expect(await count("merchants")).toBe(2);
  });

  it("will not add a spelling that is another merchant's alias, and names that merchant", async () => {
    expect(await db.addMerchant("acme  mart WHOLESALE")).toMatchObject({
      exists: "Acme Mart",
      alias: "acme  mart WHOLESALE",
      linked: 0,
    });
    expect(await db.addMerchant("Acme Mart")).not.toHaveProperty("alias");
    expect(await count("merchants")).toBe(2);
  });

  it("a spelling two merchants share as an alias resolves to the merchant with that name, else the lowest id, and adds nothing", async () => {
    await sql(`insert into merchants (name, aliases) values ('Maple Kiosk', '{"MK"}'), ('Oak Stand', '{"MK"}'), ('MK', '{}')`);
    expect(await db.addMerchant("mk")).toMatchObject({ exists: "MK" });
    await sql("delete from merchants where name = 'MK'");
    expect(await db.addMerchant("mk")).toMatchObject({ exists: "Maple Kiosk", alias: "mk" });
    expect(await count("merchants")).toBe(4);
  });

  it("adding a hidden merchant relinks rows named by its name or any alias, never a longer name", async () => {
    await sql("update merchants set hidden_at = now() where name = 'Acme Mart'");
    const [id] = await save(906, expense({ merchant: "ACME MART WHOLESALE" }));
    await db.confirmIngestion(id);
    await imported("Acme  Mart wholesale");
    await imported("Acme Mart Wholesale Annex");
    expect(await db.addMerchant("Acme Mart")).toMatchObject({ added: "Acme Mart", unhid: true, linked: 2 });
    expect(await sql("select description from transactions where merchant_id is null")).toEqual([
      { description: "Acme Mart Wholesale Annex" },
    ]);
  });

  it("a blank alias names nothing, so adding the merchant links no blank row", async () => {
    await sql(`insert into merchants (name, aliases) values ('Maple Kiosk', array['  ', ''])`);
    await imported("   ");
    const [id] = await save(907, expense({ merchant: " ", description: "x" }));
    await db.confirmIngestion(id);
    expect(await db.addMerchant("Maple Kiosk")).toMatchObject({ exists: "Maple Kiosk", linked: 0 });
    expect(await sql("select count(*)::int n from transactions where merchant_id is null")).toEqual([{ n: 2 }]);
  });

  it("deletes a merchant that no transaction uses, whatever the case", async () => {
    await db.addMerchant("Maple Kiosk");
    expect(await db.deleteMerchant("maple kiosk")).toEqual({ deleted: "Maple Kiosk" });
    expect((await db.listMerchants()).names).toEqual(["Acme Mart", "Example Online"]);
  });

  it("reports a name that is not a merchant", async () => {
    expect(await db.deleteMerchant("Nowhere")).toEqual({ missing: true });
    expect(await count("merchants")).toBe(2);
  });

  it("hides a merchant that saved transactions use: it keeps their links, leaves the taxonomy, and a later Confirm does not link it", async () => {
    const [a, b] = await save(901, expense({ merchant: "Acme Mart" }), expense({ merchant: "Acme Mart" }));
    await db.confirmIngestion(a);
    await db.confirmIngestion(b);
    expect(await db.deleteMerchant("ACME MART")).toEqual({ hidden: "Acme Mart", uses: 2 });
    expect(await db.listMerchants()).toEqual({ names: ["Example Online"], hidden: 1 });
    expect((await db.loadTaxonomy()).merchants).toEqual(["Example Online"]);

    const [c] = await save(902, expense({ merchant: "Acme Mart" }));
    await db.confirmIngestion(c);
    const rows = await sql<{ merchant: string | null }>(
      `select m.name as merchant from transactions t
       left join merchants m on m.id = t.merchant_id order by t.created_at`,
    );
    expect(rows.map((r) => r.merchant)).toEqual(["Acme Mart", "Acme Mart", null]);

    expect(await db.deleteMerchant("Acme Mart")).toEqual({ hidden: "Acme Mart", uses: 2 });
  });

  it("adding a hidden merchant's name, in any case, unhides it and links what was confirmed while hidden", async () => {
    await sql("update merchants set hidden_at = now() where name = 'Acme Mart'");
    const [a] = await save(903, expense({ merchant: "Acme Mart" }));
    await db.confirmIngestion(a);
    expect(await db.addMerchant("acme mart")).toMatchObject({ added: "Acme Mart", unhid: true, linked: 1 });
    expect(await sql("select count(*)::int n from transactions where merchant_id is null")).toEqual([{ n: 0 }]);
    expect(await db.listMerchants()).toEqual({ names: ["Acme Mart", "Example Online"], hidden: 0 });
    expect(await db.addMerchant("Acme Mart")).toMatchObject({ exists: "Acme Mart", linked: 0 });
  });

  it("adding a merchant links past transactions whose extraction names it, ignoring case and spaces, and leaves linked ones alone", async () => {
    const ids = await save(
      904,
      expense({ merchant: " maple   KIOSK " }),
      expense({ merchant: "Maple Kiosk" }),
      expense({ merchant: "Maple Kiosk" }),
      expense({ merchant: "Corner Store" }),
      expense({ merchant: null }),
    );
    for (const id of ids) await db.confirmIngestion(id);
    // The owner linked this one by hand to another merchant: it must stay.
    await sql(
      `update transactions set merchant_id = (select id from merchants where name = 'Acme Mart')
       where id = (select transaction_id from ingestions where id = $1)`,
      [ids[2]],
    );
    const [stillPending] = await save(905, expense({ merchant: "Maple Kiosk" }));

    expect(await db.addMerchant("Maple Kiosk")).toMatchObject({ added: "Maple Kiosk", unhid: false, linked: 2 });

    const rows = await sql<{ merchant: string | null }>(
      `select m.name as merchant from ingestions i
       join transactions t on t.id = i.transaction_id
       left join merchants m on m.id = t.merchant_id
       order by i.event_index`,
    );
    expect(rows.map((r) => r.merchant)).toEqual(["Maple Kiosk", "Maple Kiosk", "Acme Mart", null, null]);
    expect(await status(stillPending)).toBe("pending");
    expect(await db.addMerchant("maple kiosk")).toMatchObject({ exists: "Maple Kiosk", linked: 0 });
  });

  /** A Notion-style row: a saved transaction with no ingestion behind it. */
  async function imported(description: string, merchant: string | null = null): Promise<void> {
    await sql(
      `insert into transactions (occurred_on, type, amount, description, funding_source_id, merchant_id)
       values ('2026-07-01', 'expense', 9.99, $1,
               (select id from funding_sources where name = 'self'),
               (select id from merchants where name = $2))`,
      [description, merchant],
    );
  }

  async function merchantByDescription(): Promise<Record<string, string | null>> {
    const rows = await sql<{ description: string; merchant: string | null }>(
      `select t.description, m.name as merchant from transactions t
       left join merchants m on m.id = t.merchant_id order by t.created_at`,
    );
    return rows.map((r) => [r.description, r.merchant]).reduce((o, [d, m]) => ({ ...o, [d!]: m }), {});
  }

  it("adding a merchant links imported rows whose whole description is its name, typographic apostrophes and case aside", async () => {
    await imported("Joe\u2019s Diner");
    await imported("  JOE'S   diner ");
    await imported("Joe\u2019s Diner lunch");
    await imported("Joes Diner");
    await imported("Acme Mart lunch");
    await imported("Joe\u2019s Diner", "Acme Mart");

    expect(await db.addMerchant("Joe's Diner")).toMatchObject({ added: "Joe's Diner", unhid: false, linked: 2 });

    expect(await sql("select description, merchant_id is null as unlinked from transactions order by created_at")).toEqual([
      { description: "Joe\u2019s Diner", unlinked: false },
      { description: "  JOE'S   diner ", unlinked: false },
      { description: "Joe\u2019s Diner lunch", unlinked: true },
      { description: "Joes Diner", unlinked: true },
      { description: "Acme Mart lunch", unlinked: true },
      { description: "Joe\u2019s Diner", unlinked: false },
    ]);
  });

  it("never matches an imported row by part of its description", async () => {
    await imported("Lark ticket");
    await imported("Wren Monthly Pass");
    await imported("Wren");
    expect(await db.addMerchant("Lark")).toMatchObject({ added: "Lark", unhid: false, linked: 0 });
    expect(await db.addMerchant("Wren")).toMatchObject({ added: "Wren", unhid: false, linked: 1 });
    expect(await merchantByDescription()).toEqual({
      "Lark ticket": null,
      "Wren Monthly Pass": null,
      Wren: "Wren",
    });
  });

  it("an imported-row match applies only to rows with no ingestion: a bot row is matched by its extraction", async () => {
    const [a] = await save(950, expense({ merchant: "Corner Store", description: "Joe's Diner" }));
    await db.confirmIngestion(a);
    expect(await db.addMerchant("Joe's Diner")).toMatchObject({ added: "Joe's Diner", unhid: false, linked: 0 });
  });

  it("links past transactions whose extraction names the merchant with a curly apostrophe", async () => {
    const [a, b] = await save(951, expense({ merchant: "Joe\u2019s Diner" }), expense({ merchant: "Joe\u2018s Diner" }));
    await db.confirmIngestion(a);
    await db.confirmIngestion(b);
    expect(await db.addMerchant("Joe's Diner")).toMatchObject({ added: "Joe's Diner", unhid: false, linked: 2 });
  });

  it("links past transactions whose re-read media names the merchant, and leaves linked and pending ones alone", async () => {
    const ids = await save(953, expense({ merchant: null }), expense({ merchant: null }), expense({ merchant: null }));
    for (const id of ids.slice(0, 2)) await db.confirmIngestion(id);
    await sql("update ingestions set media_merchant = 'MAPLE  kiosk' where id = any($1::uuid[])", [ids]);
    await sql(
      `update transactions set merchant_id = (select id from merchants where name = 'Acme Mart')
       where id = (select transaction_id from ingestions where id = $1)`,
      [ids[1]],
    );

    expect(await db.addMerchant("Maple Kiosk")).toMatchObject({ added: "Maple Kiosk", linked: 1 });
    expect(await sql("select m.name from transactions t join merchants m on m.id = t.merchant_id order by m.name")).toEqual([
      { name: "Acme Mart" },
      { name: "Maple Kiosk" },
    ]);
    expect(await status(ids[2])).toBe("pending");
  });

  it("adding a name that exists links what is still unlinked and reports the count", async () => {
    await imported("Acme Mart");
    await imported("acme mart");
    expect(await db.addMerchant("ACME MART")).toMatchObject({ exists: "Acme Mart", linked: 2 });
    expect(await db.addMerchant("Acme Mart")).toMatchObject({ exists: "Acme Mart", linked: 0 });
  });

  it("a name differing only by apostrophe style is the same merchant", async () => {
    await sql("insert into merchants (name) values ('Joe\u2019s Diner')");
    await imported("Joe's Diner");
    expect(await db.addMerchant("Joe's Diner")).toMatchObject({ exists: "Joe\u2019s Diner", linked: 1 });
    expect(await count("merchants")).toBe(3);
    expect(await db.deleteMerchant("JOE'S DINER")).toEqual({ hidden: "Joe\u2019s Diner", uses: 1 });
  });

  it("Confirm links a merchant named with another apostrophe style, but not a hidden one", async () => {
    await sql("insert into merchants (name) values ('Joe''s Diner')");
    const [a] = await save(952, expense({ merchant: "Joe\u2019s Diner" }));
    await db.confirmIngestion(a);
    expect(await sql("select m.name from transactions t join merchants m on m.id = t.merchant_id")).toEqual([
      { name: "Joe's Diner" },
    ]);
  });

  it("the TypeScript key and the SQL key agree", async () => {
    const samples = ["McDonald\u2019s", " MCDONALD'S ", "a\u2018b`c\u00b4d", "Caf\u00e9   Nuit", "Acme\tMart\n", "", "O\u2019Brien\u2019s  BAR"];
    for (const raw of samples) {
      const [row] = await sql<{ key: string }>(`select ${db.MERCHANT_KEY("$1::text")} as key`, [raw]);
      expect(row.key, JSON.stringify(raw)).toBe(merchantKey(raw));
    }
  });
});

describe("findMentions and linkMentions", () => {
  async function merchantId(name: string): Promise<number> {
    const [row] = await sql<{ id: number }>("select id from merchants where name = $1", [name]);
    return row.id;
  }

  /** A confirmed bot purchase whose message said `words`; its extraction named no merchant. */
  async function said(updateId: number, words: { text?: string; caption?: string }, description: string) {
    const row = { ...pending(updateId, expense({ merchant: null, description })), rawPayload: { update_id: updateId, message: words } };
    const ids = await db.insertPendingIngestions([row]);
    if (ids === "duplicate") throw new Error("unexpected duplicate");
    await db.confirmIngestion(ids[0].id);
  }

  async function imported(description: string, occurredOn = "2026-07-01"): Promise<string> {
    const [row] = await sql<{ id: string }>(
      `insert into transactions (occurred_on, type, amount, description, funding_source_id)
       values ($1, 'expense', 9.99, $2, (select id from funding_sources where name = 'self'))
       returning id::text`,
      [occurredOn, description],
    );
    return row.id;
  }

  it("finds the name as a whole word in a message, a caption or a description, apostrophes and case aside", async () => {
    await sql("insert into merchants (name) values ('Maple''s')");
    const id = await merchantId("Maple's");
    await said(960, { text: "4 burger from MAPLE’S" }, "Burger");
    await said(961, { caption: "fries, maple's again" }, "Fries");
    await imported("Maple's drive-thru");
    await imported("Maple'sville trip");
    await imported("Lunch");

    const found = await db.findMentions(id, null);
    expect(found).toMatchObject({ name: "Maple's", total: 3 });
    expect(found!.rows.map((r) => [r.description, r.said])).toEqual([
      ["Fries", "fries, maple's again"],
      ["Burger", "4 burger from MAPLE’S"],
      ["Maple's drive-thru", null],
    ]);
    expect(found!.rows[0]).toMatchObject({ date: "2026-10-20", amount: "12.50" });
  });

  it("offers only rows with no merchant, a page at a time after the last row shown", async () => {
    const id = await merchantId("Acme Mart");
    const days = ["2026-07-01", "2026-07-02", "2026-07-03", "2026-07-04", "2026-07-05", "2026-07-06", "2026-07-07", "2026-07-08", "2026-07-09", "2026-07-10"];
    for (const day of days) await imported(`Acme Mart run ${day}`, day);
    await sql("update transactions set merchant_id = $1 where occurred_on = '2026-07-10'", [id]);

    const first = await db.findMentions(id, null);
    expect(first!.total).toBe(9);
    expect(first!.rows.map((r) => r.date)).toEqual(days.slice(1, 9).reverse());
    const rest = await db.findMentions(id, first!.rows.at(-1)!.id);
    expect(rest).toMatchObject({ total: 1, rows: [{ date: "2026-07-01" }] });
  });

  it("matches a name with regex characters literally in Postgres", async () => {
    await sql("insert into merchants (name) values ('A+B (C.)')");
    await imported("lunch at A+B (C.) today");
    await imported("AAB (CX)");
    await imported("aab cx");

    const found = await db.findMentions(await merchantId("A+B (C.)"), null);
    expect(found!.rows.map((r) => r.description)).toEqual(["lunch at A+B (C.) today"]);
  });

  it("finds nothing for a hidden merchant", async () => {
    await imported("Acme Mart run");
    await sql("update merchants set hidden_at = now() where name = 'Acme Mart'");
    expect(await db.findMentions(await merchantId("Acme Mart"), null)).toBeNull();
  });

  it("links the picked rows that still have no merchant, and nothing for a hidden or missing merchant", async () => {
    const acme = await merchantId("Acme Mart");
    const free = await imported("Acme Mart run");
    const taken = await imported("Acme Mart and more");
    const other = await imported("Acme Mart again");
    await sql("update transactions set merchant_id = $1 where id = $2", [await merchantId("Example Online"), taken]);

    expect(await db.linkMentions(acme, [free, taken])).toEqual({ name: "Acme Mart", linked: 1 });
    expect(await db.linkMentions(999999, [other])).toBeNull();
    await sql("update merchants set hidden_at = now() where id = $1", [acme]);
    expect(await db.linkMentions(acme, [other])).toBeNull();

    const rows = await sql<{ id: string; merchant: string | null }>(
      "select t.id::text, m.name as merchant from transactions t left join merchants m on m.id = t.merchant_id",
    );
    expect(Object.fromEntries(rows.map((r) => [r.id, r.merchant]))).toEqual({
      [free]: "Acme Mart",
      [taken]: "Example Online",
      [other]: null,
    });
  });

  it("links only rows that mention the merchant, whatever ids the tap carries", async () => {
    const acme = await merchantId("Acme Mart");
    const inDescription = await imported("Acme Mart run");
    await said(970, { caption: "lunch at acme mart" }, "Lunch out");
    const [{ id: inCaption }] = await sql<{ id: string }>(
      "select id::text from transactions where description = 'Lunch out'",
    );
    const unrelated = await imported("Groceries");

    expect(await db.linkMentions(acme, [inDescription, inCaption, unrelated])).toEqual({ name: "Acme Mart", linked: 2 });
    const rows = await sql<{ id: string; merchant: string | null }>(
      "select t.id::text, m.name as merchant from transactions t left join merchants m on m.id = t.merchant_id",
    );
    expect(Object.fromEntries(rows.map((r) => [r.id, r.merchant]))).toEqual({
      [inDescription]: "Acme Mart",
      [inCaption]: "Acme Mart",
      [unrelated]: null,
    });
  });
});

describe("findFrequentMerchant", () => {
  let nextUpdate = 700;

  async function saveOne(extraction: Extraction): Promise<string> {
    const [id] = await save(nextUpdate++, extraction);
    return id;
  }

  /** Confirms `n` purchases, one message each, naming the merchant as typed. */
  async function bought(merchant: string | null, n: number): Promise<void> {
    for (let i = 0; i < n; i++) await db.confirmIngestion(await saveOne(expense({ merchant })));
  }

  it("counts confirmed purchases that name the card's merchant, ignoring case and spaces", async () => {
    await bought("maple   KIOSK", 1);
    await bought(" Maple Kiosk ", 2);
    await bought("Corner Store", 5);
    const card = await saveOne(expense({ merchant: "Maple  Kiosk" }));

    expect(await db.findFrequentMerchant(card, 3)).toEqual({ name: "Maple Kiosk", count: 3 });
  });

  it("is empty below the minimum, and counts neither pending, discarded nor the card's own update", async () => {
    await bought("Maple Kiosk", 2);
    await saveOne(expense({ merchant: "Maple Kiosk" }));
    await db.discardIngestion(await saveOne(expense({ merchant: "Maple Kiosk" })));
    // Two events of one message: confirmed or not, they never count each other.
    const [a, b] = await save(nextUpdate++, expense({ merchant: "Maple Kiosk" }), expense({ merchant: "Maple Kiosk" }));
    await db.confirmIngestion(b);

    expect(await db.findFrequentMerchant(a, 3)).toBeNull();
    expect(await db.findFrequentMerchant(a, 2)).toEqual({ name: "Maple Kiosk", count: 2 });
  });

  it("is empty for a merchant in the lookup, in any case, and for a hidden one", async () => {
    await bought("Acme Mart", 3);
    await bought("Example Online", 3);
    expect(await db.findFrequentMerchant(await saveOne(expense({ merchant: "Acme Mart" })), 3)).toBeNull();
    expect(await db.findFrequentMerchant(await saveOne(expense({ merchant: "acme  MART" })), 3)).toBeNull();

    await sql("update merchants set hidden_at = now() where name = 'Example Online'");
    expect(await db.findFrequentMerchant(await saveOne(expense({ merchant: "Example Online" })), 3)).toBeNull();
  });

  it("is empty for a whole alias of a merchant, but counts a longer name that starts with one", async () => {
    await bought("example.ca", 3);
    expect(await db.findFrequentMerchant(await saveOne(expense({ merchant: "EXAMPLE.CA" })), 3)).toBeNull();
    await bought("Acme Mart Pharmacy", 3);
    expect(await db.findFrequentMerchant(await saveOne(expense({ merchant: "Acme Mart Pharmacy" })), 3)).toEqual({
      name: "Acme Mart Pharmacy",
      count: 3,
    });
  });

  it("counts apostrophe styles as one name, and finds a lookup row spelled with another", async () => {
    await bought("Joe’s Diner", 1);
    await bought("JOE'S DINER", 2);
    expect(await db.findFrequentMerchant(await saveOne(expense({ merchant: "Joe‘s Diner" })), 3)).toEqual({
      name: "Joe‘s Diner",
      count: 3,
    });
    await sql("insert into merchants (name) values ('Joe’s Diner')");
    expect(await db.findFrequentMerchant(await saveOne(expense({ merchant: "Joe's Diner" })), 3)).toBeNull();
  });

  it("is empty for a card with no merchant", async () => {
    await bought("Maple Kiosk", 3);
    expect(await db.findFrequentMerchant(await saveOne(expense({ merchant: null })), 3)).toBeNull();
  });

  it("stops once the merchant is added", async () => {
    await bought("Maple Kiosk", 3);
    const card = await saveOne(expense({ merchant: "Maple Kiosk" }));
    expect(await db.findFrequentMerchant(card, 3)).not.toBeNull();
    await db.addMerchant("Maple Kiosk");
    expect(await db.findFrequentMerchant(card, 3)).toBeNull();
  });
});

describe("loadTaxonomy", () => {
  it("returns the generic seed plus the example overlay, nothing personal", async () => {
    const t = await db.loadTaxonomy();
    expect(t.incomeSources).toEqual(["Refund", "Salary"]);
    expect(t.accounts).toEqual(["Emergency fund", "Retirement account"]);
    expect(t.fundingSources).toEqual(["family", "self"]);
    expect(t.merchants).toEqual(["Acme Mart", "Example Online"]);
    expect(t.merchantAliases).toEqual({
      "Acme Mart": ["ACME MART WHOLESALE"],
      "Example Online": ["EXAMPLE MKTP", "EXAMPLE.CA"],
    });
    expect(t.tags).toEqual(expect.arrayContaining(["Partner", "Social"]));
    expect(t.subcategories).toContainEqual({
      category: "Food and drink",
      name: "Takeout / Quick Service",
      default_bucket: "wants",
    });
  });
});

describe("confirmIngestion with the card's series", () => {
  /** A series of this kind; an income series takes Salary, a transfer one the emergency fund. */
  async function series(kind: "expense" | "income" | "transfer", name: string): Promise<number> {
    const [{ id }] = await sql<{ id: number }>(
      `INSERT INTO recurring_series (name, kind, cadence, subcategory_id, income_source_id, to_account_id)
       VALUES ($1, $2::transaction_type, 'monthly',
               CASE WHEN $2 = 'expense' THEN (SELECT id FROM subcategories WHERE name = 'Groceries') END,
               CASE WHEN $2 = 'income' THEN (SELECT id FROM income_sources WHERE name = 'Salary') END,
               CASE WHEN $2 = 'transfer' THEN (SELECT id FROM accounts WHERE name = 'Emergency fund') END)
       RETURNING id`,
      [name, kind],
    );
    return id;
  }

  async function saved(): Promise<{ series: number | null; flagged: boolean; excludedFrom: number[] }[]> {
    return sql(
      `SELECT t.recurring_series_id AS series, t.is_recurring AS flagged,
              array(SELECT e.series_id FROM recurring_exclusions e WHERE e.transaction_id = t.id) AS "excludedFrom"
       FROM transactions t ORDER BY t.created_at`,
    );
  }

  it("links the new transaction to the series the card showed, which marks it recurring", async () => {
    const internet = await series("expense", "Internet bill");
    const [id] = await save(300, expense());
    await expect(db.confirmIngestion(id, { id: internet, link: true })).resolves.toMatchObject({
      status: "confirmed",
      seriesGone: false,
    });
    expect(await saved()).toEqual([{ series: internet, flagged: true, excludedFrom: [] }]);
  });

  it("links income and transfers to a series of their kind and hard key", async () => {
    const salary = await series("income", "Salary");
    const savings = await series("transfer", "Savings");
    await db.confirmIngestion((await save(301, income()))[0], { id: salary, link: true });
    await db.confirmIngestion((await save(302, transfer()))[0], { id: savings, link: true });
    expect((await saved()).map((r) => r.series)).toEqual([salary, savings]);
  });

  it("saves a payment the owner said is not that series unlinked, and records the exclusion", async () => {
    const internet = await series("expense", "Internet bill");
    const [id] = await save(303, expense({ is_recurring: true }));
    await expect(db.confirmIngestion(id, { id: internet, link: false })).resolves.toMatchObject({
      status: "confirmed",
      seriesGone: false,
    });
    expect(await saved()).toEqual([{ series: null, flagged: false, excludedFrom: [internet] }]);
  });

  it("no longer saves Gemini's recurring guess on a transaction in no series", async () => {
    await db.confirmIngestion((await save(304, expense({ is_recurring: true })))[0]);
    expect(await saved()).toEqual([{ series: null, flagged: false, excludedFrom: [] }]);
  });

  it("saves the payment unlinked when its series was deleted, is another kind or no longer fits", async () => {
    const gone = await series("expense", "Gone bill");
    await sql("DELETE FROM recurring_series WHERE id = $1", [gone]);
    const salary = await series("income", "Salary");
    const results = [
      await db.confirmIngestion((await save(305, expense()))[0], { id: gone, link: true }),
      await db.confirmIngestion((await save(306, expense()))[0], { id: salary, link: true }),
      await db.confirmIngestion((await save(307, income({ income_source: "Refund" })))[0], { id: salary, link: true }),
      // "Not this series" asked for no link, so the series being gone loses nothing.
      await db.confirmIngestion((await save(308, expense()))[0], { id: gone, link: false }),
    ];
    expect(results.map((r) => r !== "already_handled" && r.seriesGone)).toEqual([true, true, true, false]);
    expect(await saved()).toEqual(Array(4).fill({ series: null, flagged: false, excludedFrom: [] }));
  });

  it("a series deleted while Confirm runs leaves the payment saved, unlinked", async () => {
    const internet = await series("expense", "Internet bill");
    const [id] = await save(309, expense());
    await withClient(async (other) => {
      await other.query("BEGIN");
      await other.query("DELETE FROM recurring_series WHERE id = $1", [internet]);
      // Confirm reaches the series lookup and waits there for the delete to commit.
      const confirm = db.confirmIngestion(id, { id: internet, link: true });
      await new Promise((r) => setTimeout(r, 300));
      await other.query("COMMIT");
      await expect(confirm).resolves.toMatchObject({ status: "confirmed", seriesGone: true });
    });
    expect(await saved()).toEqual([{ series: null, flagged: false, excludedFrom: [] }]);
  });

  it("reports a payment saved in no series as looking recurring only when Gemini called it so", async () => {
    const internet = await series("expense", "Internet bill");
    const results = [
      await db.confirmIngestion((await save(311, expense({ is_recurring: true })))[0]),
      await db.confirmIngestion((await save(312, expense({ is_recurring: true })))[0], { id: internet, link: false }),
      await db.confirmIngestion((await save(313, expense({ is_recurring: true })))[0], { id: internet, link: true }),
      await db.confirmIngestion((await save(314, expense()))[0]),
    ];
    expect(results.map((r) => r !== "already_handled" && r.looksRecurring)).toEqual([true, true, false, false]);
  });

  it("a double tap on Confirm saves and links once", async () => {
    const internet = await series("expense", "Internet bill");
    const [id] = await save(310, expense());
    const first = await db.confirmIngestion(id, { id: internet, link: true });
    const second = await db.confirmIngestion(id, { id: internet, link: true });
    expect([first, second]).toMatchObject([{ status: "confirmed" }, "already_handled"]);
    expect(await saved()).toEqual([{ series: internet, flagged: true, excludedFrom: [] }]);
  });
});

describe("corrections", () => {
  type Saved = { ingestionId: string; transactionId: string };

  async function savedPurchase(updateId: number, extraction: Extraction): Promise<Saved> {
    const [ingestionId] = await save(updateId, extraction);
    const confirmed = await db.confirmIngestion(ingestionId);
    if (confirmed === "already_handled") throw new Error("not confirmed");
    return { ingestionId, transactionId: confirmed.transactionId };
  }

  /** The purchase as last saved, or its open correction. */
  async function current(p: Saved): Promise<Extraction> {
    const found = await db.findSavedPurchase(p.ingestionId);
    if (!found) throw new Error("no saved purchase");
    return found.pending?.extraction ?? found.saved;
  }

  async function offer(p: Saved, updateId: number, change: (e: Extraction) => Extraction, base?: Extraction) {
    const from = base ?? (await current(p));
    return db.offerCorrection({
      ...p,
      telegramUpdateId: updateId,
      rawPayload: { update_id: updateId, message: { text: "a correction" } },
      correction: "a correction",
      base: from,
      extraction: change(from),
    });
  }

  async function offered(p: Saved, updateId: number, change: (e: Extraction) => Extraction): Promise<string> {
    const result = await offer(p, updateId, change);
    if (typeof result === "string") throw new Error(`not offered: ${result}`);
    return result.id;
  }

  async function confirmed(p: Saved, updateId: number, change: (e: Extraction) => Extraction) {
    const result = await db.confirmCorrection(await offered(p, updateId, change));
    if (result === "stale" || "handled" in result) throw new Error(`not confirmed: ${JSON.stringify(result)}`);
    return result;
  }

  /** Every row of a transaction, xmin included, so even a rewrite to the same values shows. */
  async function snapshot(transactionId: string): Promise<string> {
    const [row] = await sql<{ s: string }>(
      `select jsonb_build_object(
         'transaction', to_jsonb(t), 'xmin', t.xmin::text,
         'items', (select jsonb_agg(to_jsonb(i) || jsonb_build_object('xmin', i.xmin::text) order by i.id)
                   from transaction_items i where i.transaction_id = t.id),
         'lineTags', (select jsonb_agg(to_jsonb(x) || jsonb_build_object('xmin', x.xmin::text)
                                       order by x.transaction_item_id, x.tag_id)
                      from transaction_item_tags x join transaction_items i on i.id = x.transaction_item_id
                      where i.transaction_id = t.id),
         'tags', (select jsonb_agg(to_jsonb(g) || jsonb_build_object('xmin', g.xmin::text) order by g.tag_id)
                  from transaction_tags g where g.transaction_id = t.id))::text s
       from transactions t where t.id = $1`,
      [transactionId],
    );
    return row.s;
  }

  async function lineIds(transactionId: string): Promise<string[]> {
    const rows = await sql<{ id: string }>(
      "select id::text from transaction_items where transaction_id = $1 order by id",
      [transactionId],
    );
    return rows.map((r) => r.id);
  }

  async function corrections(): Promise<{ status: string; card: number | null }[]> {
    return sql("select status, card_message_id as card from transaction_corrections order by created_at");
  }

  const oneLine = expense({
    merchant: null,
    items: [{ ...expense().items[0], amount: "12.50" }],
  });

  it("a confirmed correction updates the saved transaction in place and keeps its id, link and merchant", async () => {
    const first = await savedPurchase(800, oneLine);
    const second = await savedPurchase(801, expense());
    const [{ id: seriesId }] = await sql<{ id: number }>(
      `INSERT INTO recurring_series (name, kind, cadence, subcategory_id)
       VALUES ('Lunch run', 'expense', 'monthly', (SELECT id FROM subcategories WHERE name = 'Groceries'))
       RETURNING id`,
    );
    const [{ id: deli }] = await sql<{ id: number }>("INSERT INTO merchants (name) VALUES ('Deli Corner') RETURNING id");
    await sql("UPDATE transactions SET recurring_series_id = $2, merchant_id = $3 WHERE id = $1", [
      first.transactionId, seriesId, deli,
    ]);
    const otherBefore = await snapshot(second.transactionId);

    const result = await confirmed(first, 900, (e) => ({
      ...e,
      amount: "14.00",
      items: [{ ...e.items[0], amount: "14.00" }],
    }));
    expect(result).toMatchObject({
      ingestionId: first.ingestionId,
      transactionId: first.transactionId,
      seriesName: "Lunch run",
      saved: { amount: "12.50" },
      extraction: { amount: "14.00" },
    });

    const rows = await sql(
      `select t.id::text, t.amount::text, t.recurring_series_id as series, t.is_recurring, t.merchant_id,
              (select sum(amount)::text from transaction_items i where i.transaction_id = t.id) as lines
       from transactions t order by t.created_at`,
    );
    expect(rows[0]).toEqual({
      id: first.transactionId,
      amount: "14.00",
      series: seriesId,
      is_recurring: true,
      merchant_id: deli,
      lines: "14.00",
    });
    expect(rows).toHaveLength(2);
    expect(await snapshot(second.transactionId)).toBe(otherBefore);
    const found = await db.findSavedPurchase(first.ingestionId);
    expect(found).toMatchObject({ saved: { amount: "14.00" }, pending: null, seriesName: "Lunch run" });
  });

  it("a correction replaces the lines and tags only when they changed", async () => {
    const p = await savedPurchase(810, expense());
    const tagRows = () =>
      sql("select tag_id, xmin::text from transaction_tags where transaction_id = $1 order by tag_id", [p.transactionId]);
    const lines = await lineIds(p.transactionId);
    const tags = await tagRows();

    await confirmed(p, 911, (e) => ({ ...e, date: "2026-10-21" }));
    expect(await lineIds(p.transactionId)).toEqual(lines);
    expect(await tagRows()).toEqual(tags);
    const [{ occurred }] = await sql<{ occurred: string }>("select occurred_on::text as occurred from transactions");
    expect(occurred).toBe("2026-10-21");

    await confirmed(p, 912, (e) => ({
      ...e,
      items: [e.items[0], { ...e.items[1], subcategory: "Restaurants", item_type: null }],
    }));
    const relined = await lineIds(p.transactionId);
    expect(relined).toHaveLength(2);
    expect(relined.some((id) => lines.includes(id))).toBe(false);
    expect(await tagRows()).toEqual(tags);
    const subs = await sql<{ name: string }>(
      `select s.name from transaction_items i join subcategories s on s.id = i.subcategory_id
       where i.transaction_id = $1 order by i.amount`,
      [p.transactionId],
    );
    expect(subs.map((s) => s.name)).toEqual(["Groceries", "Restaurants"]);

    await confirmed(p, 913, (e) => ({ ...e, tags: ["Social", "Travel"] }));
    expect(await lineIds(p.transactionId)).toEqual(relined);
    const names = await sql<{ name: string }>(
      `select g.name from transaction_tags t join tags g on g.id = t.tag_id where t.transaction_id = $1 order by g.name`,
      [p.transactionId],
    );
    expect(names.map((n) => n.name)).toEqual(["Social", "Travel"]);
  });

  it("a correction is offered once per update, and a second one supersedes the open one", async () => {
    const p = await savedPurchase(820, oneLine);
    const change = (e: Extraction) => ({ ...e, notes: "for the office" });
    const firstExtraction = change(await current(p));
    const first = await offer(p, 920, change);
    expect(first).toEqual({ id: expect.any(String), cardMessageId: null, changesMessageId: null });
    expect(await offer(p, 920, change)).toBe("duplicate");
    await db.setCorrectionCardMessage((first as { id: string }).id, 555);
    await db.setCorrectionChangesMessage((first as { id: string }).id, 556);

    const second = await offer(p, 921, (e) => ({ ...e, notes: "for the team" }), firstExtraction);
    expect(second).toEqual({ id: expect.any(String), cardMessageId: 555, changesMessageId: 556 });
    expect(await corrections()).toEqual([
      { status: "superseded", card: 555 },
      { status: "pending", card: 555 },
    ]);
    expect(await db.findSavedPurchase(p.ingestionId)).toMatchObject({
      pending: { id: (second as { id: string }).id, extraction: { notes: "for the team" }, cardMessageId: 555 },
      saved: { notes: "stocking up" },
    });
    expect(await db.confirmCorrection((second as { id: string }).id)).toMatchObject({ changesMessageId: 556 });
  });

  it("a correction built on a stale base is not offered", async () => {
    const p = await savedPurchase(830, oneLine);
    await offered(p, 930, (e) => ({ ...e, notes: "for the office" }));
    // Neither the open correction nor the saved purchase.
    expect(await offer(p, 931, (e) => e, oneLine)).toBe("changed");
    expect(await offer(p, 932, (e) => e, expense({ amount: "99.00" }))).toBe("changed");
    expect(await corrections()).toEqual([{ status: "pending", card: null }]);
  });

  it("an open correction made before its transaction changed elsewhere is no base for the next one", async () => {
    const p = await savedPurchase(835, oneLine);
    const open = await current(p);
    await offered(p, 935, (e) => ({ ...e, notes: "for the office" }));
    await sql("UPDATE transactions SET notes = 'changed elsewhere' WHERE id = $1", [p.transactionId]);

    expect((await db.findSavedPurchase(p.ingestionId))?.pending).toBeNull();
    expect(await offer(p, 936, (e) => e, { ...open, notes: "for the office" })).toBe("changed");
    const next = await offer(p, 937, (e) => ({ ...e, amount: "14.00", items: [{ ...e.items[0], amount: "14.00" }] }));
    expect(next).toEqual({ id: expect.any(String), cardMessageId: null, changesMessageId: null });
    expect(await corrections()).toEqual([
      { status: "superseded", card: null },
      { status: "pending", card: null },
    ]);
    const confirmed = await db.confirmCorrection((next as { id: string }).id);
    expect(confirmed).not.toBe("stale");
    const [row] = await sql<{ amount: string; notes: string }>("select amount::text, notes from transactions");
    expect(row).toEqual({ amount: "14.00", notes: "changed elsewhere" });
  });

  it("Confirm refuses a correction whose transaction changed since it was offered", async () => {
    const p = await savedPurchase(840, oneLine);
    const id = await offered(p, 940, (e) => ({ ...e, amount: "14.00", items: [{ ...e.items[0], amount: "14.00" }] }));
    await sql("UPDATE transactions SET notes = 'x' WHERE id = $1", [p.transactionId]);
    expect(await db.confirmCorrection(id)).toBe("stale");
    expect(await corrections()).toEqual([{ status: "pending", card: null }]);
    const [{ amount }] = await sql<{ amount: string }>("select amount::text from transactions");
    expect(amount).toBe("12.50");
  });

  it("Confirm refuses a correction that changes the kind, and saves nothing", async () => {
    const p = await savedPurchase(850, oneLine);
    const before = await snapshot(p.transactionId);
    const id = await offered(p, 950, () => income());
    await expect(db.confirmCorrection(id)).rejects.toThrow("correction changes the kind");
    expect(await snapshot(p.transactionId)).toBe(before);
    expect(await corrections()).toEqual([{ status: "pending", card: null }]);
  });

  it("Confirm refuses a correction that fails the checks, and saves nothing", async () => {
    const p = await savedPurchase(855, oneLine);
    const before = await snapshot(p.transactionId);
    // The lines no longer sum to the header.
    const id = await offered(p, 955, (e) => ({ ...e, amount: "14.00" }));
    await expect(db.confirmCorrection(id)).rejects.toThrow("correction failed checks");
    expect(await snapshot(p.transactionId)).toBe(before);
  });

  it("Discard leaves the transaction untouched", async () => {
    const p = await savedPurchase(860, oneLine);
    const before = await snapshot(p.transactionId);
    const id = await offered(p, 960, (e) => ({ ...e, notes: "for the office" }));
    await db.setCorrectionChangesMessage(id, 561);
    expect(await db.discardCorrection(id)).toMatchObject({
      transactionId: p.transactionId,
      changesMessageId: 561,
      saved: { notes: "stocking up" },
      extraction: { notes: "for the office" },
    });
    expect(await snapshot(p.transactionId)).toBe(before);
    expect(await corrections()).toEqual([{ status: "discarded", card: null }]);
    expect(await db.discardCorrection(id)).toEqual({ handled: "discarded" });
    expect(await db.confirmCorrection(id)).toEqual({ handled: "discarded" });
    expect(await snapshot(p.transactionId)).toBe(before);
  });

  it("the correction keeps its message, the saved values before and the values after", async () => {
    const p = await savedPurchase(870, oneLine);
    await confirmed(p, 970, (e) => ({ ...e, amount: "14.00", items: [{ ...e.items[0], amount: "14.00" }] }));
    const [row] = await sql(
      `select raw_payload #>> '{message,text}' as message, correction, base->>'amount' as base,
              extraction->>'amount' as extraction, before #>> '{transaction,amount}' as before,
              after #>> '{transaction,amount}' as after, status, decided_at is not null as decided
       from transaction_corrections`,
    );
    expect(row).toEqual({
      message: "a correction",
      correction: "a correction",
      base: "12.50",
      extraction: "14.00",
      before: "12.50",
      after: "14.00",
      status: "confirmed",
      decided: true,
    });
  });

  it("a correction starts from the saved rows, so a value changed by SQL after saving stays", async () => {
    const p = await savedPurchase(890, expense());
    await sql("UPDATE transaction_items SET bucket = 'needs' WHERE transaction_id = $1 AND description = 'cookies'", [
      p.transactionId,
    ]);
    const found = await db.findSavedPurchase(p.ingestionId);
    expect(found?.saved.items.map((i) => [i.description, i.bucket])).toEqual([["milk", "needs"], ["cookies", "needs"]]);

    await confirmed(p, 990, (e) => ({
      ...e,
      items: [{ ...e.items[0], subcategory: "Restaurants", item_type: null }, e.items[1]],
    }));
    const lines = await sql(
      `select i.description, s.name as subcategory, i.bucket::text from transaction_items i
       join subcategories s on s.id = i.subcategory_id where i.transaction_id = $1 order by i.description`,
      [p.transactionId],
    );
    expect(lines).toEqual([
      { description: "cookies", subcategory: "Groceries", bucket: "needs" },
      { description: "milk", subcategory: "Restaurants", bucket: "needs" },
    ]);
  });

  it("an offer whose ingestion did not save that transaction is refused, with or without an open correction", async () => {
    const first = await savedPurchase(891, oneLine);
    const second = await savedPurchase(892, expense());
    const crossed = { ingestionId: first.ingestionId, transactionId: second.transactionId };
    const base = await current(first);
    await expect(offer(crossed, 991, (e) => e, base)).rejects.toThrow("did not save transaction");
    await offered(second, 992, (e) => ({ ...e, notes: "for the office" }));
    await expect(offer(crossed, 993, (e) => e, await current(second))).rejects.toThrow("did not save transaction");
    expect(await corrections()).toEqual([{ status: "pending", card: null }]);
  });

  it("an offer and a Confirm racing on one purchase never deadlock, and one of them wins whole", async () => {
    const p = await savedPurchase(893, oneLine);
    const fixed = (e: Extraction) => ({ ...e, amount: "14.00", items: [{ ...e.items[0], amount: "14.00" }] });
    const id = await offered(p, 994, fixed);
    const base = await current(p);
    // Two module instances = two pools = two real connections racing.
    vi.resetModules();
    const a = await import("../../src/db.js");
    vi.resetModules();
    const b = await import("../../src/db.js");
    try {
      const [decision, next] = await Promise.all([
        a.confirmCorrection(id),
        b.offerCorrection({
          ...p, telegramUpdateId: 995, rawPayload: { update_id: 995 }, correction: "a note",
          base, extraction: { ...base, notes: "for the office" },
        }),
      ]);
      const [{ amount }] = await sql<{ amount: string }>("select amount::text from transactions");
      const statuses = (await corrections()).map((c) => c.status);
      if (typeof decision === "object" && "handled" in decision) {
        // The offer went first: it superseded the card, so Confirm wrote nothing.
        expect(decision).toEqual({ handled: "superseded" });
        expect(next).toMatchObject({ id: expect.any(String) });
        expect(statuses).toEqual(["superseded", "pending"]);
        expect(amount).toBe("12.50");
      } else {
        // Confirm went first: its card is now the saved purchase, so the offer builds on it.
        expect(decision).toMatchObject({ extraction: { amount: "14.00" } });
        expect(next).toMatchObject({ id: expect.any(String) });
        expect(statuses).toEqual(["confirmed", "pending"]);
        expect(amount).toBe("14.00");
      }
    } finally {
      await a.closePool();
      await b.closePool();
    }
  });

  it("finds no saved purchase for a card that is not confirmed", async () => {
    const [id] = await save(880, oneLine);
    expect(await db.findSavedPurchase(id)).toBeNull();
  });
});
