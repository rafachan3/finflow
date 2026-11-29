import {
  type CheckResult,
  type Extraction,
  formatPreview,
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

/** The card's last line in a purchase's own topic: writing there changes anything, so the card has no Edit button. */
export const WRITE_HERE = "✏️ Write here to change anything";
/** The same line on a card that cannot be confirmed for want of a date. */
export const WRITE_DATE = "✏️ Write the date here to fix it";

/** A purchase as the rich card's HTML (Telegram's h3/p/b/i/br/table set). It does not truncate: a card Telegram refuses falls back to the plain one. */
export function formatCard(
  e: Extraction,
  checks: CheckResult,
  today: string,
  position?: { index: number; count: number },
  hint?: string,
  series?: { name: string; note: string | null },
  write?: string,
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
  if (write) out.push(`<p>${esc(write)}</p>`);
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

/**
 * One line per difference between a saved purchase and its correction, or `[]`
 * when nothing the card or the ledger holds differs. Purchase-level lines come
 * first, then item lines grouped as removed, added, then changed, each group in
 * input order. Items match by description (case-insensitive, first unmatched).
 */
export function correctionChanges(saved: Extraction, next: Extraction, today: string): string[] {
  const out: string[] = [];
  const field = (label: string, a: string, b: string) => {
    if (a !== b) out.push(`${label}: ${a} → ${b}`);
  };
  if (saved.amount !== next.amount) out.push(`Amount: $${saved.amount} → $${next.amount}`);
  field("Date", shortDate(saved.date, today), shortDate(next.date, today));
  field("Description", saved.description, next.description);
  field("Merchant", none(saved.merchant), none(next.merchant));
  field("Venue", none(saved.venue), none(next.venue));
  field("Channel", none(saved.channel), none(next.channel));
  const payer = (e: Extraction) => (e.funded_by === "self" ? "you" : none(e.funded_by));
  field("Paid by", payer(saved), payer(next));
  field("Income source", none(saved.income_source), none(next.income_source));
  field("From account", saved.from_account ?? "chequing", next.from_account ?? "chequing");
  field("To account", saved.to_account ?? "chequing", next.to_account ?? "chequing");
  field("Note", none(saved.notes), none(next.notes));
  field("Tags", list(saved.tags), list(next.tags));
  field("Tip", none(saved.tip), none(next.tip));
  field("Fees", list(saved.fees), list(next.fees));
  field("Taxes", list(saved.taxes), list(next.taxes));
  field("Discounts", list(saved.discounts), list(next.discounts));

  type Item = Extraction["items"][number];
  const unmatched = [...next.items];
  const kept: [Item, Item][] = [];
  const removed: string[] = [];
  for (const a of saved.items) {
    const at = unmatched.findIndex((b) => b.description.toLowerCase() === a.description.toLowerCase());
    if (at < 0) removed.push(`− ${a.description} ${a.amount}`);
    else kept.push([a, unmatched.splice(at, 1)[0]!]);
  }
  out.push(...removed, ...unmatched.map((b) => `+ ${b.description} ${b.amount}`));
  const category = (i: Item) => (i.item_type ? `${i.subcategory} › ${i.item_type}` : i.subcategory);
  for (const [a, b] of kept) {
    field(a.description, a.amount, b.amount);
    field(a.description, category(a), category(b));
    field(a.description, a.bucket, b.bucket);
    field(`${a.description} note`, none(a.note), none(b.note));
    field(`${a.description} tags`, list(a.tags), list(b.tags));
  }
  return out;
}

const CORRECTING = "✏️ Correcting the saved purchase";

/** The correction card: what changed, then the corrected purchase with its recurring series, if it has one. */
export function formatCorrectionCard(
  next: Extraction,
  checks: CheckResult,
  today: string,
  changes: string[],
  seriesName?: string | null,
): string {
  const series = seriesName ? { name: seriesName, note: null } : undefined;
  return (
    `<p><b>${CORRECTING}</b></p>` +
    changes.map((c) => `<p>${esc(c)}</p>`).join("") +
    formatCard(next, checks, today, undefined, undefined, series, WRITE_HERE)
  );
}

/** The plain fallback of the correction card. */
export function correctionPreview(
  next: Extraction,
  checks: CheckResult,
  changes: string[],
  seriesName?: string | null,
): string {
  const series = seriesName ? { name: seriesName, note: null } : undefined;
  return [CORRECTING, ...changes, "", formatPreview(next, checks, undefined, undefined, series, WRITE_HERE)].join("\n");
}
