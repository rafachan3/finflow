import { describe, expect, it } from "vitest";
import { correctionChanges, correctionPreview, formatCard, formatCorrectionCard, WRITE_HERE } from "../src/card.js";
import type { CheckResult, Extraction } from "../src/extraction.js";

const TODAY = "2026-11-27";
const WHY = "<details><summary>Why these buckets</summary><p>Mini fridge · needs: replaces a broken appliance</p></details>";
const ok: CheckResult = { ok: true, errors: [], warnings: [] };

const acme: Extraction = {
  type: "expense",
  amount: "96.98",
  currency: "CAD",
  date: "2026-11-24",
  description: "Acme Mart",
  merchant: "Acme Mart",
  venue: "Supermarket",
  channel: null,
  tags: [],
  funded_by: "self",
  is_recurring: false,
  income_source: null,
  from_account: null,
  to_account: null,
  notes: "I was out of everything for the week.",
  fees: ["1.50"],
  tip: "2.00",
  items: [
    {
      description: "Donuts",
      amount: "6.99",
      category: "Food and drink",
      subcategory: "Groceries",
      item_type: "Snacks & Sweets",
      bucket: "wants",
      tags: ["Movie night"],
    },
    {
      description: "Mini fridge",
      amount: "89.99",
      category: "Housing",
      subcategory: "Household goods",
      item_type: "Small Appliance",
      bucket: "needs",
      note: "the old one stopped cooling",
      bucket_why: "replaces a broken appliance",
    },
  ],
  confidence: 0.9,
};

describe("formatCard", () => {
  it("renders the Variant A card: title, details, note, one row per item, checks", () => {
    expect(formatCard(acme, ok, TODAY)).toBe(
      "<h3>Acme Mart · $96.98</h3><p>Expense · Nov 24 · Supermarket · paid by you · not recurring</p><p>📝 <i>I was out of everything for the week.</i></p><table><tr><th>Item</th><th>$</th><th>Category</th><th>Bucket</th></tr><tr><td><b>Donuts</b><br/>🏷 Movie night</td><td>6.99</td><td>Groceries › Snacks &amp; Sweets</td><td>wants</td></tr><tr><td><b>Mini fridge</b><br/>📝 <i>the old one stopped cooling</i></td><td>89.99</td><td>Household goods › Small Appliance</td><td>needs</td></tr></table><p>✓ 6.99 + 89.99 = 96.98 · ✓ categories · ✓ buckets</p><details><summary>Why these buckets</summary><p>Mini fridge · needs: replaces a broken appliance</p></details>",
    );
  });

  it("a card with no bucket reasons has no reasons block", () => {
    const bare = { ...acme, items: acme.items.map(({ bucket_why: _, ...i }) => i) };
    expect(formatCard(bare, ok, TODAY)).not.toContain("<details>");
  });

  it("names the channel, the funder and a tracked series in the details line", () => {
    const e = { ...acme, channel: "DoorDash", funded_by: "Test Fund", description: "Groceries for the week", notes: null, items: [] };
    const out = formatCard(e, ok, TODAY, undefined, undefined, {
      name: "Internet bill",
      note: "↻ Internet bill · usually 60.00",
    });
    expect(out).toContain(
      "</h3><p>Expense · Nov 24 · Supermarket · via DoorDash · paid by Test Fund · recurring: Internet bill</p><p>Groceries for the week</p><p>↻ Internet bill · usually 60.00</p>",
    );
    expect(formatCard({ ...e, is_recurring: true }, ok, TODAY)).toContain("· recurring: not tracked yet</p>");
  });

  it("an income card and a transfer card have no item table", () => {
    const income: Extraction = {
      ...acme, type: "income", income_source: "Salary", merchant: null, description: "Paycheque",
      items: [], funded_by: null, notes: null, venue: null,
    };
    const out = formatCard(income, ok, TODAY);
    expect(out).toContain("<p>Income · Nov 24 · from Salary · not recurring</p>");
    expect(out).toContain("<p>✓ checks passed</p>");
    expect(out).not.toContain("<table>");
    const transfer = { ...income, type: "transfer" as const, income_source: null, from_account: "Emergency fund" };
    expect(formatCard(transfer, ok, TODAY)).toContain("· Emergency fund → chequing ·");
    expect(formatCard({ ...acme, to_account: "Emergency fund" }, ok, TODAY)).toContain("· chequing → Emergency fund ·");
  });

  it("escapes &, < and > in every name, note and line", () => {
    const e: Extraction = {
      ...acme,
      merchant: "A&B <Deli>",
      notes: "2 > 1",
      items: [{ ...acme.items[1]!, description: "Fish & chips", bucket_why: "cheaper < usual" }, { ...acme.items[0]!, bucket: "<x>" as never }],
    };
    const out = formatCard(e, { ok: true, errors: [], warnings: ["x < y"] }, TODAY, undefined, undefined, {
      name: "A&B",
      note: "A&B · usually 5.00",
    });
    for (const s of ["A&amp;B &lt;Deli&gt;", "2 &gt; 1", "Fish &amp; chips", "cheaper &lt; usual", "<td>&lt;x&gt;</td>", "recurring: A&amp;B", "! x &lt; y"]) {
      expect(out).toContain(s);
    }
    expect(out).toContain("<p>Fish &amp; chips · needs: cheaper &lt; usual</p></details>");
    expect(out).not.toMatch(/&(?!amp;|lt;|gt;)/);
  });

  it("puts warnings, the hint, the lighter-model notice and errors after the table, with no ✓ line when checks fail", () => {
    const e = { ...acme, meta: { model: "gemini-3.6-flash-lite", extractor_sha256: "a", taxonomy_sha256: "b" } };
    const out = formatCard(e, { ok: false, errors: ["date is missing"], warnings: ["Possible duplicate"] }, TODAY, undefined, "Try this.");
    expect(out.endsWith(
      "</table><p>! Possible duplicate</p><p>💡 Try this.</p><p>! read by a lighter model while Gemini was busy — check categories and buckets</p><p>✗ date is missing</p>" + WHY,
    )).toBe(true);
    expect(out).not.toContain("✓");
  });

  it("ends with the line that says to write in the topic, escaped", () => {
    expect(formatCard(acme, ok, TODAY, undefined, undefined, undefined, WRITE_HERE).endsWith(
      "<p>✓ 6.99 + 89.99 = 96.98 · ✓ categories · ✓ buckets</p><p>✏️ Write here to change anything</p>" + WHY,
    )).toBe(true);
    expect(formatCard(acme, ok, TODAY, undefined, undefined, undefined, "a < b & c")).toContain("<p>a &lt; b &amp; c</p>" + WHY);
    expect(formatCard(acme, ok, TODAY).endsWith("✓ buckets</p>" + WHY)).toBe(true);
  });

  it("shows the year only for another year, says no date when the date is missing, and labels one of several cards", () => {
    expect(formatCard(acme, ok, "2027-01-03")).toContain("· Nov 24, 2026 ·");
    expect(formatCard({ ...acme, date: "" }, ok, TODAY)).toContain("· no date ·");
    expect(formatCard({ ...acme, date: "2026-13-01" }, ok, TODAY)).toContain("· no date ·");
    expect(formatCard(acme, ok, TODAY, { index: 1, count: 2 }).startsWith("<h3>Acme Mart · $96.98 (2 of 2)</h3>")).toBe(true);
    expect(formatCard(acme, ok, TODAY, { index: 0, count: 1 }).startsWith("<h3>Acme Mart · $96.98</h3>")).toBe(true);
  });
});

describe("correction card", () => {
  it("lists each changed field of a corrected purchase, and nothing else", () => {
    const next = { ...acme, amount: "97.98", date: "2026-11-23", merchant: "Deli Corner" };
    expect(correctionChanges(acme, next, TODAY)).toEqual([
      "Amount: $96.98 → $97.98",
      "Date: Nov 24 → Nov 23",
      "Merchant: Acme Mart → Deli Corner",
    ]);
    expect(correctionChanges(acme, acme, TODAY)).toEqual([]);
  });

  it("lists added, removed and changed lines by name", () => {
    const milk = { ...acme.items[0]!, description: "Milk", amount: "4.99" };
    const next = { ...acme, items: [milk, { ...acme.items[1]!, bucket: "wants" as const }] };
    expect(correctionChanges(acme, next, TODAY)).toEqual(["− Donuts 6.99", "+ Milk 4.99", "Mini fridge: needs → wants"]);
  });

  it("renders the correction card: what changed, then the corrected purchase", () => {
    const html = formatCorrectionCard(acme, ok, TODAY, ["Amount: $95.98 → $96.98", "Merchant: A&B → Acme Mart"], "Internet bill");
    expect(
      html.startsWith(
        "<p><b>✏️ Correcting the saved purchase</b></p><p>Amount: $95.98 → $96.98</p><p>Merchant: A&amp;B → Acme Mart</p><h3>Acme Mart · $96.98</h3>",
      ),
    ).toBe(true);
    expect(html).toContain("recurring: Internet bill");
    expect(html.endsWith("<p>✏️ Write here to change anything</p>" + WHY)).toBe(true);
    expect(correctionPreview(acme, ok, ["Amount: $95.98 → $96.98"]).split("\n")[0]).toBe("✏️ Correcting the saved purchase");
  });
});
