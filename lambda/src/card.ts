import {
  type CheckResult,
  type Extraction,
  isValidIsoDate,
  lighterModelNotice,
  positionLabel,
  topicName,
} from "./extraction.js";
import { esc } from "./telegram.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `Nov 24`, with the year when it is not the caller's; built from the ISO parts so no timezone can shift the day. */
function shortDate(date: string, today: string): string {
  if (!isValidIsoDate(date)) return "no date";
  const [year, month, day] = date.split("-");
  const label = `${MONTHS[Number(month) - 1]} ${Number(day)}`;
  return year === today.slice(0, 4) ? label : `${label}, ${year}`;
}

function detailsLine(e: Extraction, today: string, series?: { name: string }): string {
  const parts = [
    e.type.charAt(0).toUpperCase() + e.type.slice(1),
    shortDate(e.date, today),
    e.venue,
    e.channel ? `via ${e.channel}` : null,
    e.type === "expense" && e.funded_by
      ? e.funded_by === "self" ? "paid by you" : `paid by ${e.funded_by}`
      : null,
    e.income_source ? `from ${e.income_source}` : null,
    e.from_account || e.to_account
      ? `${e.from_account ?? "chequing"} → ${e.to_account ?? "chequing"}`
      : null,
    series ? `recurring: ${series.name}` : e.is_recurring ? "recurring: not tracked yet" : "not recurring",
  ];
  return `<p>${esc(parts.filter(Boolean).join(" · "))}</p>`;
}

function itemRow(item: Extraction["items"][number]): string {
  const under = [
    item.tags?.length ? `🏷 ${esc(item.tags.join(", "))}` : "",
    item.note ? `📝 <i>${esc(item.note)}</i>` : "",
  ].filter(Boolean);
  const name = [`<b>${esc(item.description)}</b>`, ...under].join("<br/>");
  const category = esc(item.item_type ? `${item.subcategory} › ${item.item_type}` : item.subcategory);
  return `<tr><td>${name}</td><td>${esc(item.amount)}</td><td>${category}</td><td>${esc(item.bucket)}</td></tr>`;
}

/** A purchase as the rich card's HTML (Telegram's h3/p/b/i/br/table set). It does not truncate: a card Telegram refuses falls back to the plain one. */
export function formatCard(
  e: Extraction,
  checks: CheckResult,
  today: string,
  position?: { index: number; count: number },
  hint?: string,
  series?: { name: string; note: string | null },
): string {
  const out = [`<h3>${esc(topicName(e) + positionLabel(position))}</h3>`, detailsLine(e, today, series)];
  if (e.merchant && e.description !== e.merchant) out.push(`<p>${esc(e.description)}</p>`);
  if (series?.note) out.push(`<p>${esc(series.note)}</p>`);
  if (e.tags.length) out.push(`<p>🏷 ${esc(e.tags.join(", "))}</p>`);
  if (e.notes) out.push(`<p>📝 <i>${esc(e.notes)}</i></p>`);
  if (e.items.length) {
    out.push(
      `<table><tr><th>Item</th><th>$</th><th>Category</th><th>Bucket</th></tr>${e.items.map(itemRow).join("")}</table>`,
    );
  }
  if (checks.ok) {
    const sum = e.items.length
      ? `${e.items.map((i) => i.amount).join(" + ")} = ${e.amount} · ✓ categories · ✓ buckets`
      : "checks passed";
    out.push(`<p>${esc(`✓ ${sum}`)}</p>`);
  }
  for (const w of checks.warnings) out.push(`<p>${esc(`! ${w}`)}</p>`);
  if (hint) out.push(`<p>${esc(`💡 ${hint}`)}</p>`);
  const lighter = lighterModelNotice(e);
  if (lighter) out.push(`<p>${esc(lighter)}</p>`);
  for (const err of checks.errors) out.push(`<p>${esc(`✗ ${err}`)}</p>`);
  const why = e.items.filter((i) => i.bucket_why);
  if (why.length) {
    out.push(
      `<details><summary>Why these buckets</summary>${why.map((i) => `<p>${esc(`${i.description} · ${i.bucket}: ${i.bucket_why}`)}</p>`).join("")}</details>`,
    );
  }
  return out.join("");
}

const none = (v: string | null | undefined): string => v || "none";
const list = (v: string[] | undefined): string => (v?.length ? v.join(", ") : "none");

/** One row of What's changing; `item` is `—` for a purchase-level field. */
export type Change = { item: string; field: string; before: string; after: string };

/**
 * One row per difference between a saved purchase and its correction, or `[]`
 * when nothing the card or the ledger holds differs. Purchase-level rows come
 * first, then item rows grouped as removed, added, then changed, each group in
 * input order. Items match by description (case-insensitive, first unmatched).
 */
export function correctionChanges(saved: Extraction, next: Extraction, today: string): Change[] {
  const out: Change[] = [];
  const field = (item: string, label: string, before: string, after: string) => {
    if (before !== after) out.push({ item, field: label, before, after });
  };
  const purchase = (label: string, before: string, after: string) => field("—", label, before, after);
  purchase("Amount", `$${saved.amount}`, `$${next.amount}`);
  purchase("Date", shortDate(saved.date, today), shortDate(next.date, today));
  purchase("Description", saved.description, next.description);
  purchase("Merchant", none(saved.merchant), none(next.merchant));
  purchase("Venue", none(saved.venue), none(next.venue));
  purchase("Channel", none(saved.channel), none(next.channel));
  const payer = (e: Extraction) => (e.funded_by === "self" ? "you" : none(e.funded_by));
  purchase("Paid by", payer(saved), payer(next));
  purchase("Income source", none(saved.income_source), none(next.income_source));
  purchase("From account", saved.from_account ?? "chequing", next.from_account ?? "chequing");
  purchase("To account", saved.to_account ?? "chequing", next.to_account ?? "chequing");
  purchase("Note", none(saved.notes), none(next.notes));
  purchase("Tags", list(saved.tags), list(next.tags));
  purchase("Tip", none(saved.tip), none(next.tip));
  purchase("Fees", list(saved.fees), list(next.fees));
  purchase("Taxes", list(saved.taxes), list(next.taxes));
  purchase("Discounts", list(saved.discounts), list(next.discounts));

  type Item = Extraction["items"][number];
  const unmatched = [...next.items];
  const kept: [Item, Item][] = [];
  const removed: Change[] = [];
  for (const a of saved.items) {
    const at = unmatched.findIndex((b) => b.description.toLowerCase() === a.description.toLowerCase());
    if (at < 0) removed.push({ item: a.description, field: "Line", before: a.amount, after: "removed" });
    else kept.push([a, unmatched.splice(at, 1)[0]!]);
  }
  out.push(...removed, ...unmatched.map((b) => ({ item: b.description, field: "Line", before: "new", after: b.amount })));
  const category = (i: Item) => (i.item_type ? `${i.subcategory} › ${i.item_type}` : i.subcategory);
  for (const [a, b] of kept) {
    field(a.description, "Amount", a.amount, b.amount);
    field(a.description, "Category", category(a), category(b));
    field(a.description, "Bucket", a.bucket, b.bucket);
    field(a.description, "Note", none(a.note), none(b.note));
    field(a.description, "Tags", list(a.tags), list(b.tags));
  }
  return out;
}

export const CHANGING = "✏️ What's changing";
export const CHANGED = "✅ Changed";
export const NOT_APPLIED = "Not applied";

/** What's changing as a rich message: its title, then one table row per change. */
export function formatChanges(changes: Change[], title: string): string {
  const row = (c: Change) => `<tr>${[c.item, c.field, c.before, c.after].map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`;
  return `<h3>${esc(title)}</h3><table><tr><th>Item</th><th>Field</th><th>Before</th><th>After</th></tr>${changes.map(row).join("")}</table>`;
}

/** The plain fallback of What's changing: its title, then `item · Field: before → after` per change. */
export function changesPreview(changes: Change[], title: string): string {
  const line = (c: Change) => `${c.item === "—" ? "" : `${c.item} · `}${c.field}: ${c.before} → ${c.after}`;
  return [title, ...changes.map(line)].join("\n");
}
