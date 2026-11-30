import { Pool, type PoolClient } from "pg";
import { APOSTROPHE_VARIANTS } from "./commands.js";
import { getDbUrl } from "./config.js";
import {
  fundingSourceToPersist,
  usableAliases,
  validateExtraction,
  type DuplicateMatch,
  type Extraction,
  type ExtractionItem,
  type TaxonomySnapshot,
} from "./extraction.js";
import { mentionPattern, MENTIONS_PAGE, type Mention } from "./mentions.js";

let pool: Pool | undefined;

export async function getPool(): Promise<Pool> {
  if (!pool) {
    pool = new Pool({ connectionString: await getDbUrl(), max: 1 });
  }
  return pool;
}

/** Ends the pool; the next query opens a new one. */
export async function closePool(): Promise<void> {
  const open = pool;
  pool = undefined;
  await open?.end();
}

/** Whether a Postgres error carries this SQLSTATE (23505 unique, 23P01 exclusion, ...). */
export function hasCode(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code: unknown }).code === code;
}

function isUniqueViolation(err: unknown): boolean {
  return hasCode(err, "23505");
}

type Querier = { query: Pool["query"] };

export async function loadTaxonomy(
  db?: Querier,
): Promise<TaxonomySnapshot> {
  const q = db ?? (await getPool());
  // Sequential: a PoolClient cannot safely run Promise.all on one connection.
  const subs = await q.query<{
    category: string;
    name: string;
    default_bucket: "needs" | "wants" | null;
  }>(
    `SELECT c.name AS category, s.name, s.default_bucket
     FROM subcategories s
     JOIN categories c ON c.id = s.category_id
     ORDER BY c.name, s.name`,
  );
  const types = await q.query<{ category: string; name: string }>(
    `SELECT c.name AS category, t.name
     FROM item_types t
     JOIN categories c ON c.id = t.category_id
     ORDER BY c.name, t.name`,
  );
  const venues = await q.query<{ name: string }>(
    `SELECT name FROM venues ORDER BY name`,
  );
  const channels = await q.query<{ name: string }>(
    `SELECT name FROM channels ORDER BY name`,
  );
  const tags = await q.query<{ name: string }>(
    `SELECT name FROM tags ORDER BY name`,
  );
  const funding = await q.query<{ name: string }>(
    `SELECT name FROM funding_sources ORDER BY name`,
  );
  const merchants = await q.query<{ name: string; aliases: (string | null)[] }>(
    `SELECT name, aliases FROM merchants WHERE hidden_at IS NULL ORDER BY name`,
  );
  const income = await q.query<{ name: string }>(
    `SELECT name FROM income_sources ORDER BY name`,
  );
  const accounts = await q.query<{ name: string }>(
    `SELECT name FROM accounts ORDER BY name`,
  );

  return {
    subcategories: subs.rows,
    itemTypes: types.rows,
    venues: venues.rows.map((r) => r.name),
    channels: channels.rows.map((r) => r.name),
    tags: tags.rows.map((r) => r.name),
    fundingSources: funding.rows.map((r) => r.name),
    merchants: merchants.rows.map((r) => r.name),
    merchantAliases: Object.fromEntries(
      merchants.rows
        .map((r) => [r.name, usableAliases(r.aliases)] as const)
        .filter(([, aliases]) => aliases.length > 0),
    ),
    incomeSources: income.rows.map((r) => r.name),
    accounts: accounts.rows.map((r) => r.name),
  };
}

/** The merchants the prompt offers, and how many are hidden. */
export async function listMerchants(): Promise<{ names: string[]; hidden: number }> {
  const db = await getPool();
  const res = await db.query<{ name: string; hidden: boolean }>(
    `SELECT name, hidden_at IS NOT NULL AS hidden FROM merchants ORDER BY name`,
  );
  return {
    names: res.rows.filter((r) => !r.hidden).map((r) => r.name),
    hidden: res.rows.filter((r) => r.hidden).length,
  };
}

/** A merchant name as the lookups compare it: spaces collapsed, ends trimmed. */
const MERCHANT_SPACED = (name: string) => `btrim(regexp_replace(${name}, '\\s+', ' ', 'g'))`;
/**
 * The same, ignoring case and apostrophe style: spellings with one key are one
 * merchant. commands.ts's merchantKey is this rule in TypeScript.
 */
export const MERCHANT_KEY = (name: string) =>
  `lower(translate(${MERCHANT_SPACED(name)}, '${APOSTROPHE_VARIANTS}', '${"''".repeat(APOSTROPHE_VARIANTS.length)}'))`;
/**
 * Merchant row `m` is named `name` by its whole name or one whole alias, never a prefix.
 * An alias usableAliases drops (it holds `,` `;` or `)`) is skipped here too, and a
 * blank name names nothing, so a blank alias or merchant never matches a blank row.
 */
const NAMES_MERCHANT = (m: string, name: string) =>
  `(${MERCHANT_KEY(name)} <> ''
    AND (${MERCHANT_KEY(`${m}.name`)} = ${MERCHANT_KEY(name)}
         OR EXISTS (SELECT 1 FROM unnest(${m}.aliases) a
                    WHERE a !~ '[,;)]' AND ${MERCHANT_KEY("a")} = ${MERCHANT_KEY(name)})))`;

/**
 * Adds a merchant, unhides one with that name, or finds it already visible; then
 * links the saved transactions with no merchant that name it. A bot-saved
 * transaction names it in its stored extraction or in what a re-read of its
 * archived media found (media_merchant); a history import has no ingestion, so
 * its whole description must be the name. The unique constraint is
 * case-sensitive, so a name matching in another case or apostrophe is matched here.
 * A merchant is matched, and its rows linked, by its whole name or one whole alias,
 * as Confirm does; a name that is only another merchant's alias adds nothing and
 * comes back as `alias`. Where two merchants share it, the one named so wins,
 * then a visible one, then the lowest id.
 */
export async function addMerchant(
  name: string,
): Promise<
  | { id: number; added: string; unhid: boolean; linked: number; alias?: string }
  | { id: number; exists: string; linked: number; alias?: string }
> {
  const db = await getPool();
  // One statement: insert unless a merchant matches by key; unhide that one if it is
  // hidden. Whichever merchant results only ever fills a NULL merchant_id.
  const res = await db.query<{ id: number; name: string; kind: string; linked: number; via_alias: boolean }>(
    `WITH m AS (
       SELECT id, name, aliases, hidden_at FROM merchants
       WHERE ${NAMES_MERCHANT("merchants", "$1::text")}
       ORDER BY (${MERCHANT_KEY("name")} = ${MERCHANT_KEY("$1::text")}) DESC, (hidden_at IS NULL) DESC, id
       LIMIT 1 FOR UPDATE
     ),
     ins AS (
       INSERT INTO merchants (name)
       SELECT $1::text WHERE NOT EXISTS (SELECT 1 FROM m)
       RETURNING id, name, aliases
     ),
     unhid AS (
       UPDATE merchants SET hidden_at = NULL
       WHERE id IN (SELECT id FROM m WHERE hidden_at IS NOT NULL)
       RETURNING id, name, aliases
     ),
     target AS (
       SELECT id, name, aliases, 'added' AS kind FROM ins
       UNION ALL
       SELECT id, name, aliases, 'unhid' FROM unhid
       UNION ALL
       SELECT id, name, aliases, 'exists' FROM m WHERE hidden_at IS NULL
     ),
     linked AS (
       UPDATE transactions t SET merchant_id = target.id
       FROM target
       WHERE t.merchant_id IS NULL
         AND (
           EXISTS (
             SELECT 1 FROM ingestions i
             -- As saved, so a merchant a confirmed correction changed is never linked back.
             CROSS JOIN LATERAL (SELECT ${SAVED_EXTRACTION("t.id", "i.extraction")}->>'merchant' AS merchant) saved
             WHERE i.transaction_id = t.id
               AND (${NAMES_MERCHANT("target", "saved.merchant")}
                    OR (saved.merchant IS NOT DISTINCT FROM i.extraction->>'merchant'
                        AND ${NAMES_MERCHANT("target", "i.media_merchant")}))
           )
           OR (
             NOT EXISTS (SELECT 1 FROM ingestions i WHERE i.transaction_id = t.id)
             AND ${NAMES_MERCHANT("target", "t.description")}
           )
         )
       RETURNING t.id
     )
     SELECT id, name, kind, (SELECT count(*)::int FROM linked) AS linked,
            ${MERCHANT_KEY("name")} <> ${MERCHANT_KEY("$1::text")} AS via_alias
     FROM target`,
    [name],
  );
  const row = res.rows[0];
  const alias = row.via_alias ? { alias: name } : {};
  return row.kind === "exists"
    ? { id: row.id, exists: row.name, linked: row.linked, ...alias }
    : { id: row.id, added: row.name, unhid: row.kind === "unhid", linked: row.linked, ...alias };
}

/**
 * Transactions with no merchant that mention a visible merchant as a whole word
 * or phrase (see mentionPattern) in their message text or caption, or in their
 * description: newest first, one page after the `after` transaction. Null when
 * the merchant is gone or hidden. Nothing is linked here.
 */
export async function findMentions(
  merchantId: number,
  after: string | null,
): Promise<{ name: string; total: number; rows: Mention[] } | null> {
  const db = await getPool();
  const name = await visibleMerchantName(db, merchantId);
  if (name === undefined) return null;
  const res = await db.query<Mention & { total: number }>(
    `WITH hits AS (
       SELECT t.id, t.occurred_on, t.created_at, t.amount, t.description,
              (SELECT s.said
               FROM ingestions i, LATERAL (SELECT ${SAID} AS said) s
               WHERE i.transaction_id = t.id AND ${MERCHANT_KEY("s.said")} ~ $1
               LIMIT 1) AS said
       FROM transactions t
       WHERE t.merchant_id IS NULL
         AND ($2::uuid IS NULL OR (t.occurred_on, t.created_at, t.id) <
              (SELECT occurred_on, created_at, id FROM transactions WHERE id = $2::uuid))
     )
     SELECT id::text, occurred_on::text AS date, amount::text, description, said,
            count(*) OVER ()::int AS total
     FROM hits
     WHERE said IS NOT NULL OR ${MERCHANT_KEY("description")} ~ $1
     ORDER BY occurred_on DESC, created_at DESC, id DESC
     LIMIT $3`,
    [mentionPattern(name), after, MENTIONS_PAGE],
  );
  return {
    name,
    total: res.rows[0]?.total ?? 0,
    rows: res.rows.map(({ id, date, amount, description, said }) => ({ id, date, amount, description, said })),
  };
}

/** The message text or caption of ingestion `i`, where findMentions looks for a mention. */
const SAID = "coalesce(i.raw_payload #>> '{message,text}', i.raw_payload #>> '{message,caption}')";

async function visibleMerchantName(db: Pool, merchantId: number): Promise<string | undefined> {
  const res = await db.query<{ name: string }>(
    "SELECT name FROM merchants WHERE id = $1 AND hidden_at IS NULL",
    [merchantId],
  );
  return res.rows[0]?.name;
}

/**
 * Links the picked transactions that still have no merchant and mention it
 * (findMentions' match, so only a row the review could offer is ever linked,
 * whatever ids a tap carries) to a visible merchant. Null when it is gone or
 * hidden; then nothing is written.
 */
export async function linkMentions(
  merchantId: number,
  transactionIds: string[],
): Promise<{ name: string; linked: number } | null> {
  const db = await getPool();
  const name = await visibleMerchantName(db, merchantId);
  if (name === undefined) return null;
  // The merchant is re-checked under lock: a /delmerchant since the lookup links nothing.
  const res = await db.query<{ name: string; linked: number }>(
    `WITH m AS (SELECT id, name FROM merchants WHERE id = $1 AND hidden_at IS NULL FOR UPDATE),
     linked AS (
       UPDATE transactions t SET merchant_id = m.id
       FROM m
       WHERE t.id = ANY($2::uuid[]) AND t.merchant_id IS NULL
         AND (${MERCHANT_KEY("t.description")} ~ $3
              OR EXISTS (SELECT 1 FROM ingestions i
                         WHERE i.transaction_id = t.id AND ${MERCHANT_KEY(SAID)} ~ $3))
       RETURNING t.id
     )
     SELECT name, (SELECT count(*)::int FROM linked) AS linked FROM m`,
    [merchantId, transactionIds, mentionPattern(name)],
  );
  return res.rows[0] ?? null;
}

/**
 * Deletes a merchant no transaction uses. One that transactions use is hidden
 * instead, so a delete never unlinks the ledger.
 */
export async function deleteMerchant(
  name: string,
): Promise<{ deleted: string } | { missing: true } | { hidden: string; uses: number }> {
  const db = await getPool();
  // One statement, so the count and the delete or hide share a snapshot and a row lock.
  // The foreign key still refuses the delete if a Confirm links the merchant after the count.
  const res = await db.query<{ name: string; n: number; deleted: boolean }>(
    `WITH m AS (
       SELECT id, name FROM merchants WHERE ${MERCHANT_KEY("name")} = ${MERCHANT_KEY("$1::text")} FOR UPDATE
     ),
     used AS (
       SELECT count(*)::int AS n FROM transactions WHERE merchant_id IN (SELECT id FROM m)
     ),
     del AS (
       DELETE FROM merchants
       WHERE id IN (SELECT id FROM m) AND (SELECT n FROM used) = 0
       RETURNING id
     ),
     hid AS (
       UPDATE merchants SET hidden_at = coalesce(hidden_at, now())
       WHERE id IN (SELECT id FROM m) AND (SELECT n FROM used) > 0
       RETURNING id
     )
     SELECT m.name, used.n, EXISTS (SELECT 1 FROM del) AS deleted FROM m, used`,
    [name],
  );
  const row = res.rows[0];
  if (!row) return { missing: true };
  return row.deleted ? { deleted: row.name } : { hidden: row.name, uses: row.n };
}

export type PendingIngestion = {
  id: string;
  source: "text" | "photo" | "voice";
  mediaPath: string | null;
  telegramUpdateId: number;
  eventIndex: number;
  rawPayload: unknown;
  extraction: Extraction;
};

/** All events of one update land together or not at all (retries → duplicate). */
export async function insertPendingIngestions(
  rows: PendingIngestion[],
): Promise<{ id: string }[] | "duplicate"> {
  if (rows.length === 0) return [];
  const db = await getPool();
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // A retry re-runs Gemini and may save different event indexes, which the
    // unique key alone won't catch: serialise per update, then skip if saved.
    const updateId = rows[0].telegramUpdateId;
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [updateId]);
    const seen = await client.query(
      "SELECT 1 FROM ingestions WHERE telegram_update_id = $1 LIMIT 1",
      [updateId],
    );
    if (seen.rowCount) {
      await client.query("ROLLBACK");
      return "duplicate";
    }
    const ids: { id: string }[] = [];
    for (const row of rows) {
      const result = await client.query<{ id: string }>(
        `INSERT INTO ingestions (id, source, telegram_update_id, event_index, raw_payload, extraction, status, media_path)
         VALUES ($1::uuid, $2, $3, $4, $5::jsonb, $6::jsonb, 'pending', $7)
         RETURNING id`,
        [
          row.id,
          row.source,
          row.telegramUpdateId,
          row.eventIndex,
          JSON.stringify(row.rawPayload),
          JSON.stringify(row.extraction),
          row.mediaPath,
        ],
      );
      ids.push({ id: result.rows[0].id });
    }
    await client.query("COMMIT");
    return ids;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    if (isUniqueViolation(err)) return "duplicate";
    throw err;
  } finally {
    client.release();
  }
}

export async function discardIngestion(
  ingestionId: string,
): Promise<"discarded" | "already_handled"> {
  const db = await getPool();
  const result = await db.query(
    `UPDATE ingestions SET status = 'discarded'
     WHERE id = $1 AND status IN ('pending', 'awaiting_date', 'awaiting_edit')`,
    [ingestionId],
  );
  return !result.rowCount ? "already_handled" : "discarded";
}

/**
 * The topic a waiting row listens in: its own, else the topic its message came
 * in (a card whose own topic Telegram refused sits there). Null only for a row
 * from before topics. A thread counts only on a topic message, as in topicThread.
 */
const WAIT_THREAD = `coalesce(telegram_thread_id,
  CASE WHEN raw_payload #>> '{message,is_topic_message}' = 'true'
    THEN (raw_payload #>> '{message,message_thread_id}')::int END)`;

export async function findAwaitingIngestion(): Promise<{
  id: string;
  extraction: Extraction;
  status: "awaiting_date" | "awaiting_edit";
  threadId: number | null;
  /** The topic is this purchase's alone, so its name may follow the purchase. */
  ownTopic: boolean;
} | null> {
  const db = await getPool();
  const result = await db.query<{
    id: string;
    extraction: Extraction;
    status: "awaiting_date" | "awaiting_edit";
    threadId: number | null;
    ownTopic: boolean;
  }>(
    `SELECT id, extraction, status, ${WAIT_THREAD} AS "threadId",
            telegram_thread_id IS NOT NULL AS "ownTopic"
     FROM ingestions
     WHERE status IN ('awaiting_date', 'awaiting_edit')
     ORDER BY created_at DESC
     LIMIT 1`,
  );
  return result.rows[0] ?? null;
}

type OpenIngestion = {
  id: string;
  extraction: Extraction;
  status: "pending" | "awaiting_date" | "awaiting_edit";
  /** The purchase's own topic; null before topics, or when its card shares another's. */
  threadId: number | null;
  /** The card's message; null until one arrived. */
  cardMessageId: number | null;
};

/**
 * Open cards of this chat, oldest first: still `pending`, or waiting for a
 * date or correction. The chat comes from the saved update. Confirmed and
 * discarded rows are skipped.
 */
export async function listPendingIngestions(chatId: number): Promise<OpenIngestion[]> {
  const db = await getPool();
  const result = await db.query<OpenIngestion>(
    `SELECT id, extraction, status, telegram_thread_id AS "threadId", card_message_id AS "cardMessageId"
     FROM ingestions
     WHERE status IN ('pending', 'awaiting_date', 'awaiting_edit')
       AND raw_payload #>> '{message,chat,id}' = $1
     ORDER BY created_at, event_index`,
    [String(chatId)],
  );
  return result.rows;
}

/**
 * The purchase's own topic. A topic it takes over from a command or a message
 * with no purchase stops being one to tidy away, or the tidy-up would delete
 * its card.
 */
export async function setIngestionTopic(ingestionId: string, threadId: number): Promise<void> {
  const db = await getPool();
  await db.query(
    `WITH owned AS (
       UPDATE ingestions SET telegram_thread_id = $2 WHERE id = $1
       RETURNING (raw_payload #>> '{message,chat,id}')::bigint AS chat_id
     )
     DELETE FROM utility_topics u USING owned
     WHERE u.chat_id = owned.chat_id AND u.thread_id = $2`,
    [ingestionId, threadId],
  );
}

/**
 * A topic a command or a message with no purchase opened, to tidy away later.
 * Each owner message in it restarts its hour and names it after that message.
 */
export async function registerUtilityTopic(chatId: number, threadId: number, label: string): Promise<void> {
  const db = await getPool();
  await db.query(
    `INSERT INTO utility_topics (chat_id, thread_id, label) VALUES ($1, $2, $3)
     ON CONFLICT (chat_id, thread_id) DO UPDATE SET label = excluded.label, opened_at = now()`,
    [chatId, threadId, label],
  );
}

/** Claims a utility topic: its label, or null when it is not one (or another invocation took it). */
export async function takeUtilityTopic(chatId: number, threadId: number): Promise<string | null> {
  const db = await getPool();
  const result = await db.query<{ label: string }>(
    "DELETE FROM utility_topics WHERE chat_id = $1 AND thread_id = $2 RETURNING label",
    [chatId, threadId],
  );
  return result.rows[0]?.label ?? null;
}

/**
 * Claims the utility topics opened longer ago than this. Claiming by delete
 * means two concurrent invocations never both act on one topic. A topic a
 * purchase owns is never claimed, even if a note was left behind on it.
 */
export async function takeStaleUtilityTopics(
  chatId: number,
  olderThanSeconds: number,
): Promise<{ threadId: number; label: string }[]> {
  const db = await getPool();
  const result = await db.query<{ threadId: number; label: string }>(
    `DELETE FROM utility_topics
     WHERE chat_id = $1 AND opened_at < now() - make_interval(secs => $2)
       AND NOT EXISTS (
         SELECT 1 FROM ingestions i
         WHERE i.telegram_thread_id = utility_topics.thread_id
           AND i.raw_payload #>> '{message,chat,id}' = utility_topics.chat_id::text
       )
     RETURNING thread_id AS "threadId", label`,
    [chatId, olderThanSeconds],
  );
  return result.rows;
}

/** The card the owner taps or replies to; null when none is live. */
export async function setIngestionCardMessage(ingestionId: string, messageId: number | null): Promise<void> {
  const db = await getPool();
  await db.query("UPDATE ingestions SET card_message_id = $2 WHERE id = $1", [ingestionId, messageId]);
}

export type ThreadOwner = {
  id: string;
  status: string;
  extraction: Extraction;
  cardMessageId: number | null;
  /** The update that brought the purchase in; a resend of it is not a correction. */
  telegramUpdateId: number;
};

/** The purchase whose topic this is, latest first; null for a topic no purchase owns. */
export async function findIngestionByThread(chatId: number, threadId: number): Promise<ThreadOwner | null> {
  const db = await getPool();
  // float8 holds every update id exactly (they stay far below 2^53); bigint would come back a string.
  const result = await db.query<ThreadOwner>(
    `SELECT id, status, extraction, card_message_id AS "cardMessageId",
            telegram_update_id::float8 AS "telegramUpdateId"
     FROM ingestions
     WHERE telegram_thread_id = $2
       AND raw_payload #>> '{message,chat,id}' = $1
     ORDER BY created_at DESC, event_index DESC
     LIMIT 1`,
    [String(chatId), threadId],
  );
  return result.rows[0] ?? null;
}

/**
 * An open purchase of this chat whose card sits in this topic without owning
 * it (its own topic was refused), oldest first; null when there is none.
 * With `confirmed`, a saved one counts too.
 */
export async function findSharingIngestion(
  chatId: number,
  threadId: number,
  opts: { confirmed?: boolean } = {},
): Promise<{ id: string; extraction: Extraction } | null> {
  const db = await getPool();
  const statuses = ["pending", "awaiting_date", "awaiting_edit", ...(opts.confirmed ? ["confirmed"] : [])];
  const result = await db.query<{ id: string; extraction: Extraction }>(
    `SELECT id, extraction FROM ingestions
     WHERE telegram_thread_id IS NULL AND ${WAIT_THREAD} = $2
       AND status = ANY($3::text[])
       AND raw_payload #>> '{message,chat,id}' = $1
     ORDER BY created_at, event_index
     LIMIT 1`,
    [String(chatId), threadId, statuses],
  );
  return result.rows[0] ?? null;
}

/**
 * A purchase of this chat that is not discarded sits in this topic as a guest
 * (its own topic was refused), so the topic holds two purchases.
 */
export async function topicHasGuest(chatId: number, threadId: number): Promise<boolean> {
  return (await findSharingIngestion(chatId, threadId, { confirmed: true })) !== null;
}

/** One ingestion with its own topic and card message; null for an unknown id. */
export async function getIngestion(ingestionId: string): Promise<{
  status: string;
  extraction: Extraction;
  threadId: number | null;
  cardMessageId: number | null;
} | null> {
  const db = await getPool();
  const result = await db.query<{
    status: string;
    extraction: Extraction;
    threadId: number | null;
    cardMessageId: number | null;
  }>(
    `SELECT status, extraction, telegram_thread_id AS "threadId", card_message_id AS "cardMessageId"
     FROM ingestions WHERE id = $1`,
    [ingestionId],
  );
  return result.rows[0] ?? null;
}

/** The date of the oldest saved transaction (YYYY-MM-DD), or null for an empty ledger. */
export async function oldestTransactionDate(): Promise<string | null> {
  const db = await getPool();
  const result = await db.query<{ d: string | null }>("SELECT min(occurred_on)::text AS d FROM transactions");
  return result.rows[0]?.d ?? null;
}

/** A card's day: its date, or the day it was sent when it has none yet. */
const CARD_DAY = (row: string) =>
  `coalesce(nullif(${row}.extraction->>'date', '')::date, (${row}.created_at AT TIME ZONE 'America/Toronto')::date)`;

/** An expense card's "parts" rule looks at no more than this many entries (nearest day first). */
const PARTS_CANDIDATE_CAP = 12;

/**
 * Likely earlier copies of a saved card, strongest first: an earlier card with
 * the same largest photo, then the same type and amount (and income source,
 * or a transfer's two accounts) within 3 days among confirmed transactions and this chat's open cards,
 * nearest first, saved ahead of pending. Last, for an expense only, at most one
 * "parts" match: 2 or 3 entries of the same type within 1 day of the card whose
 * amounts sum exactly (numeric) to the card's amount, from the nearest
 * PARTS_CANDIDATE_CAP candidates; a pair is preferred to a triple.
 * Nothing from the card's own Telegram update matches, so one message's events
 * never flag each other.
 */
export async function findDuplicates(ingestionId: string): Promise<DuplicateMatch[]> {
  const db = await getPool();
  const result = await db.query<DuplicateMatch>(
    `WITH self AS (
       SELECT i.created_at, i.telegram_update_id,
              i.raw_payload #>> '{message,chat,id}' AS chat,
              i.extraction->>'type' AS type,
              (i.extraction->>'amount')::numeric AS amount,
              i.extraction->>'income_source' AS income_source,
              i.extraction->>'from_account' AS from_account,
              i.extraction->>'to_account' AS to_account,
              ${CARD_DAY("i")} AS day,
              CASE WHEN i.source = 'photo' THEN (
                SELECT p->>'file_unique_id'
                FROM jsonb_array_elements(i.raw_payload #> '{message,photo}') WITH ORDINALITY AS t(p, n)
                ORDER BY coalesce((p->>'file_size')::numeric, -1) DESC, n DESC
                LIMIT 1
              ) END AS photo_id
       FROM ingestions i WHERE i.id = $1
     ),
     others AS (
       SELECT o.*, ${CARD_DAY("o")} AS day
       FROM ingestions o, self s
       WHERE o.telegram_update_id <> s.telegram_update_id AND o.status <> 'discarded'
     ),
     parts_pool AS (
       SELECT t.amount AS amt, 'saved' AS status, t.occurred_on AS day,
              abs(t.occurred_on - s.day) AS gap, t.description
       FROM transactions t, self s
       WHERE s.type = 'expense' AND t.type = 'expense' AND t.amount > 0
         AND abs(t.occurred_on - s.day) <= 1
         AND NOT EXISTS (
           SELECT 1 FROM ingestions x
           WHERE x.transaction_id = t.id AND x.telegram_update_id = s.telegram_update_id
         )
       UNION ALL
       SELECT (o.extraction->>'amount')::numeric, 'pending', o.day,
              abs(o.day - s.day), o.extraction->>'description'
       FROM others o, self s
       WHERE s.type = 'expense' AND o.extraction->>'type' = 'expense'
         AND o.status IN ('pending', 'awaiting_date', 'awaiting_edit')
         AND o.raw_payload #>> '{message,chat,id}' = s.chat
         AND (o.extraction->>'amount')::numeric > 0
         AND abs(o.day - s.day) <= 1
     ),
     cands AS (
       SELECT * FROM (
         SELECT p.*, row_number() OVER (
                  ORDER BY p.gap, p.status = 'saved' DESC, p.day DESC, p.description) AS n
         FROM parts_pool p
       ) ranked
       WHERE n <= ${PARTS_CANDIDATE_CAP}
     ),
     combos AS (
       SELECT 2 AS parts, a.amt + b.amt AS total, greatest(a.day, b.day) AS day,
              a.gap + b.gap AS gap,
              CASE WHEN a.status = 'saved' AND b.status = 'saved' THEN 'saved' ELSE 'pending' END AS status,
              concat_ws(' + ', a.description, b.description) AS description
       FROM cands a JOIN cands b ON a.n < b.n
       UNION ALL
       SELECT 3, a.amt + b.amt + c.amt, greatest(a.day, b.day, c.day),
              a.gap + b.gap + c.gap,
              CASE WHEN a.status = 'saved' AND b.status = 'saved' AND c.status = 'saved'
                   THEN 'saved' ELSE 'pending' END,
              concat_ws(' + ', a.description, b.description, c.description)
       FROM cands a JOIN cands b ON a.n < b.n JOIN cands c ON b.n < c.n
     ),
     matches AS (
       SELECT 'photo' AS rule,
              CASE WHEN o.status = 'confirmed' THEN 'saved' ELSE 'pending' END AS status,
              (o.created_at AT TIME ZONE 'America/Toronto')::date AS day,
              (o.extraction->>'amount')::numeric(12,2) AS amount,
              o.extraction->>'description' AS description,
              0 AS gap, NULL::int AS parts
       FROM others o, self s
       WHERE s.photo_id IS NOT NULL AND o.created_at < s.created_at
         AND o.raw_payload -> 'message' -> 'photo'
             @> jsonb_build_array(jsonb_build_object('file_unique_id', s.photo_id))
       UNION ALL
       SELECT 'amount', 'saved', t.occurred_on, t.amount, t.description,
              abs(t.occurred_on - s.day), NULL::int
       FROM transactions t
       CROSS JOIN self s
       LEFT JOIN income_sources src ON src.id = t.income_source_id
       LEFT JOIN accounts fa ON fa.id = t.from_account_id
       LEFT JOIN accounts ta ON ta.id = t.to_account_id
       WHERE t.type::text = s.type AND t.amount = s.amount
         AND abs(t.occurred_on - s.day) <= 3
         AND (s.type <> 'income' OR src.name IS NOT DISTINCT FROM s.income_source)
         AND (s.type <> 'transfer' OR (fa.name IS NOT DISTINCT FROM s.from_account
                                       AND ta.name IS NOT DISTINCT FROM s.to_account))
         AND NOT EXISTS (
           SELECT 1 FROM ingestions x
           WHERE x.transaction_id = t.id AND x.telegram_update_id = s.telegram_update_id
         )
       UNION ALL
       SELECT 'amount', 'pending', o.day, (o.extraction->>'amount')::numeric(12,2),
              o.extraction->>'description', abs(o.day - s.day), NULL::int
       FROM others o, self s
       WHERE o.status IN ('pending', 'awaiting_date', 'awaiting_edit')
         AND o.raw_payload #>> '{message,chat,id}' = s.chat
         AND o.extraction->>'type' = s.type
         AND (o.extraction->>'amount')::numeric = s.amount
         AND abs(o.day - s.day) <= 3
         AND (s.type <> 'income' OR o.extraction->>'income_source' IS NOT DISTINCT FROM s.income_source)
         AND (s.type <> 'transfer' OR (o.extraction->>'from_account' IS NOT DISTINCT FROM s.from_account
                                       AND o.extraction->>'to_account' IS NOT DISTINCT FROM s.to_account))
       UNION ALL
       (SELECT 'parts', c.status, c.day, s.amount::numeric(12,2), c.description, c.gap, c.parts
        FROM combos c, self s
        WHERE c.total = s.amount
        ORDER BY c.parts, c.gap, c.status = 'saved' DESC
        LIMIT 1)
     )
     SELECT rule, status, day::text AS date, amount::text AS amount, description, parts
     FROM matches
     ORDER BY rule = 'photo' DESC, rule = 'parts', gap, status = 'saved' DESC, day DESC`,
    [ingestionId],
  );
  // Only a parts match carries its count.
  return result.rows.map(({ parts, ...m }) => (parts == null ? m : { ...m, parts }));
}

/**
 * The card's merchant when it is no lookup row's name or alias (visible or hidden, any case)
 * yet at least `min` other saved purchases name it: the owner may want to add
 * it. Saved means a confirmed ingestion of another Telegram update, and the
 * name is compared the way addMerchant links it.
 */
export async function findFrequentMerchant(
  ingestionId: string,
  min: number,
): Promise<{ name: string; count: number } | null> {
  const db = await getPool();
  const result = await db.query<{ name: string; count: number }>(
    `WITH self AS (
       SELECT i.telegram_update_id,
              ${MERCHANT_SPACED("i.extraction->>'merchant'")} AS name,
              ${MERCHANT_KEY("i.extraction->>'merchant'")} AS key
       FROM ingestions i WHERE i.id = $1
     )
     SELECT s.name, count(o.id)::int AS count
     FROM self s
     JOIN ingestions o
       ON o.status = 'confirmed'
      AND o.telegram_update_id <> s.telegram_update_id
      AND ${MERCHANT_KEY("o.extraction->>'merchant'")} = s.key
     WHERE s.key <> ''
       AND NOT EXISTS (SELECT 1 FROM merchants m WHERE ${NAMES_MERCHANT("m", "s.key")})
     GROUP BY s.name
     HAVING count(o.id) >= $2`,
    [ingestionId, min],
  );
  return result.rows[0] ?? null;
}

export type AwaitStart = "started" | "already_handled" | "busy";

/** One outstanding wait: a reply is routed to the single waiting row. */
async function startAwaiting(
  ingestionId: string,
  status: "awaiting_date" | "awaiting_edit",
): Promise<AwaitStart> {
  const db = await getPool();
  const other = await db.query(
    `SELECT 1 FROM ingestions
     WHERE status IN ('awaiting_date', 'awaiting_edit') AND id <> $1
     LIMIT 1`,
    [ingestionId],
  );
  if (other.rowCount) return "busy";
  const result = await db.query(
    `UPDATE ingestions SET status = $2
     WHERE id = $1 AND status = 'pending'`,
    [ingestionId, status],
  );
  return result.rowCount ? "started" : "already_handled";
}

export async function setIngestionAwaitingDate(
  ingestionId: string,
): Promise<AwaitStart> {
  return startAwaiting(ingestionId, "awaiting_date");
}

export async function applyIngestionDate(
  ingestionId: string,
  extraction: Extraction,
): Promise<boolean> {
  const db = await getPool();
  const result = await db.query(
    `UPDATE ingestions
     SET extraction = $2::jsonb, status = 'pending'
     WHERE id = $1 AND status = 'awaiting_date'`,
    [ingestionId, JSON.stringify(extraction)],
  );
  return Boolean(result.rowCount);
}

export async function setIngestionAwaitingEdit(
  ingestionId: string,
): Promise<AwaitStart> {
  return startAwaiting(ingestionId, "awaiting_edit");
}

export async function applyIngestionEdit(
  ingestionId: string,
  extraction: Extraction,
): Promise<boolean> {
  const db = await getPool();
  const result = await db.query(
    `UPDATE ingestions
     SET extraction = $2::jsonb, status = 'pending'
     WHERE id = $1 AND status = 'awaiting_edit'`,
    [ingestionId, JSON.stringify(extraction)],
  );
  return Boolean(result.rowCount);
}

/**
 * A correction by reply: replaces a pending row's extraction only while it
 * still holds `base`, so a Confirm, Discard or other correction that landed
 * since `base` was read wins. jsonb equality compares meaning, not text.
 */
export async function applyIngestionCorrection(
  ingestionId: string,
  base: Extraction,
  next: Extraction,
): Promise<boolean> {
  const db = await getPool();
  const result = await db.query(
    `UPDATE ingestions SET extraction = $3::jsonb
     WHERE id = $1 AND status = 'pending' AND extraction = $2::jsonb`,
    [ingestionId, JSON.stringify(base), JSON.stringify(next)],
  );
  return Boolean(result.rowCount);
}

/**
 * Leaves a date or edit wait without changing the stored extraction: status
 * back to `pending` so Confirm works again. Idempotent; returns null when the
 * row is no longer waiting. `threadId` is the topic the wait was in.
 */
export async function restoreIngestionPending(
  ingestionId: string,
): Promise<{ id: string; extraction: Extraction; threadId: number | null } | null> {
  const db = await getPool();
  const result = await db.query<{ id: string; extraction: Extraction; threadId: number | null }>(
    `UPDATE ingestions SET status = 'pending'
     WHERE id = $1 AND status IN ('awaiting_date', 'awaiting_edit')
     RETURNING id, extraction, ${WAIT_THREAD} AS "threadId"`,
    [ingestionId],
  );
  return result.rows[0] ?? null;
}

async function lookupId(
  client: PoolClient,
  sql: string,
  values: unknown[],
): Promise<number | null> {
  const res = await client.query<{ id: number }>(sql, values);
  return res.rows[0]?.id ?? null;
}

/**
 * Links each tag to one row. Validation refuses an unknown event tag and
 * normalizeTaxonomyNames drops an unknown line tag, so one reaching here is a
 * bug: throw, and Confirm rolls back, rather than save without it.
 */
async function insertTags(
  client: PoolClient,
  table: "transaction_tags" | "transaction_item_tags",
  column: "transaction_id" | "transaction_item_id",
  rowId: string,
  tags: string[],
): Promise<void> {
  for (const tag of tags) {
    const tagId = await lookupId(client, `SELECT id FROM tags WHERE name = $1`, [tag]);
    if (tagId === null) throw new Error(`unknown tag at Confirm: ${tag}`);
    // Rows stored before canonicalTags can repeat a header tag.
    await client.query(
      `INSERT INTO ${table} (${column}, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [rowId, tagId],
    );
  }
}

type HeaderIds = {
  fundingId: number | null;
  merchantId: number | null;
  venueId: number | null;
  channelId: number | null;
  incomeSourceId: number | null;
  toAccountId: number | null;
  fromAccountId: number | null;
};

/** The ids an extraction's names resolve to; an expense with an unknown funding source throws. */
async function headerIds(client: PoolClient, extraction: Extraction): Promise<HeaderIds> {
  const fundingName = fundingSourceToPersist(
    extraction.type,
    extraction.funded_by,
  );
  const fundingId =
    fundingName === null
      ? null
      : await lookupId(
          client,
          `SELECT id FROM funding_sources WHERE name = $1`,
          [fundingName],
        );
  if (extraction.type === "expense" && fundingId === null) {
    throw new Error(`funding source not found: ${extraction.funded_by}`);
  }

  const merchantId =
    extraction.merchant === null
      ? null
      : await lookupId(
          client,
          // A name match beats another merchant's alias.
          `SELECT id FROM merchants m
           WHERE ${NAMES_MERCHANT("m", "$1::text")} AND hidden_at IS NULL
           ORDER BY (name = $1::text) DESC, (${MERCHANT_KEY("name")} = ${MERCHANT_KEY("$1::text")}) DESC, id LIMIT 1`,
          [extraction.merchant],
        );

  const venueId =
    extraction.venue === null
      ? null
      : await lookupId(
          client,
          `SELECT id FROM venues WHERE name = $1`,
          [extraction.venue],
        );

  // Absent on cards extracted before channels; validation above checked the name.
  const channelId = extraction.channel
    ? await lookupId(client, `SELECT id FROM channels WHERE name = $1`, [extraction.channel])
    : null;

  const incomeSourceId =
    extraction.income_source === null
      ? null
      : await lookupId(
          client,
          `SELECT id FROM income_sources WHERE name = $1`,
          [extraction.income_source],
        );

  const toAccountId =
    extraction.to_account === null
      ? null
      : await lookupId(
          client,
          `SELECT id FROM accounts WHERE name = $1`,
          [extraction.to_account],
        );

  // Absent on cards extracted before withdrawals; validation above checked the name.
  const fromAccountId = extraction.from_account
    ? await lookupId(client, `SELECT id FROM accounts WHERE name = $1`, [
        extraction.from_account,
      ])
    : null;
  return { fundingId, merchantId, venueId, channelId, incomeSourceId, toAccountId, fromAccountId };
}

/** Writes an expense's lines and their tags; income and transfers have none. */
async function insertLines(client: PoolClient, transactionId: string, extraction: Extraction): Promise<void> {
  if (extraction.type === "expense") {
    for (const item of extraction.items) {
      const sub = await client.query<{ id: number }>(
        `SELECT s.id
         FROM subcategories s
         JOIN categories c ON c.id = s.category_id
         WHERE c.name = $1 AND s.name = $2`,
        [item.category, item.subcategory],
      );
      if (!sub.rowCount) {
        throw new Error(
          `subcategory not found: ${item.category} / ${item.subcategory}`,
        );
      }
      let itemTypeId: number | null = null;
      if (item.item_type) {
        const it = await client.query<{ id: number }>(
          `SELECT t.id
           FROM item_types t
           JOIN categories c ON c.id = t.category_id
           WHERE c.name = $1 AND t.name = $2`,
          [item.category, item.item_type],
        );
        itemTypeId = it.rows[0]?.id ?? null;
      }
      const line = await client.query<{ id: string }>(
        `INSERT INTO transaction_items (
           transaction_id, description, amount, subcategory_id, item_type_id, bucket, note
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [
          transactionId,
          item.description,
          item.amount,
          sub.rows[0].id,
          itemTypeId,
          item.bucket,
          // Rows stored before line notes have none.
          item.note ?? null,
        ],
      );
      // Rows stored before line tags have none.
      await insertTags(client, "transaction_item_tags", "transaction_item_id", line.rows[0].id, item.tags ?? []);
    }
  }
}

/** The recurring series a card proposed: link to it, or record "not this series". */
export type CardSeriesChoice = { id: number; link: boolean };

export type Confirmed = {
  status: "confirmed";
  transactionId: string;
  /** The card's series was deleted, or no longer fits the payment: saved in no series. */
  seriesGone: boolean;
  /** Saved in no series, though Gemini called it recurring: worth offering to make it recurring. */
  looksRecurring: boolean;
};

/**
 * Saves a pending card as a transaction. With the card's series, it links the
 * transaction to it or records that it is not that series, in the same
 * transaction. The series is re-read and key-share locked first, so a series
 * deleted or no longer fitting (kind, income source, accounts) saves the
 * payment unlinked instead of failing Confirm. Gemini's is_recurring guess is
 * not saved: the flag follows the link (migration 0016's trigger).
 */
export async function confirmIngestion(
  ingestionId: string,
  series?: CardSeriesChoice,
): Promise<Confirmed | "already_handled"> {
  const db = await getPool();
  const client = await db.connect();
  try {
    await client.query("BEGIN");

    const ing = await client.query<{
      id: string;
      status: string;
      extraction: Extraction;
    }>(
      `SELECT id, status, extraction FROM ingestions WHERE id = $1 FOR UPDATE`,
      [ingestionId],
    );

    if (!ing.rowCount || ing.rows[0].status !== "pending") {
      await client.query("ROLLBACK");
      return "already_handled";
    }

    const extraction = ing.rows[0].extraction;
    const taxonomy = await loadTaxonomy(client);
    const checks = validateExtraction(extraction, taxonomy);
    if (!checks.ok) {
      await client.query("ROLLBACK");
      throw new Error(
        `Ingestion ${ingestionId} failed checks: ${checks.errors.join("; ")}`,
      );
    }

    const {
      fundingId, merchantId, venueId, channelId, incomeSourceId, toAccountId, fromAccountId,
    } = await headerIds(client, extraction);

    // FOR KEY SHARE holds off a concurrent delete until this commits; one that
    // committed first leaves no row, so the payment saves in no series.
    const seriesId = series
      ? await lookupId(
          client,
          `SELECT id FROM recurring_series
           WHERE id = $1 AND kind = $2::transaction_type
             AND (kind <> 'income' OR income_source_id = $3)
             AND (kind <> 'transfer' OR (from_account_id IS NOT DISTINCT FROM $4::smallint
                                         AND to_account_id IS NOT DISTINCT FROM $5::smallint))
           FOR KEY SHARE`,
          [series.id, extraction.type, incomeSourceId, fromAccountId, toAccountId],
        )
      : null;
    const linkId = series?.link ? seriesId : null;

    const tx = await client.query<{ id: string }>(
      `INSERT INTO transactions (
         occurred_on, type, amount, currency, description,
         merchant_id, venue_id, income_source_id, to_account_id,
         funding_source_id, is_recurring, notes, from_account_id, recurring_series_id, channel_id
       ) VALUES ($1, $2, $3, 'CAD', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING id`,
      [
        extraction.date,
        extraction.type,
        extraction.amount,
        extraction.description,
        merchantId,
        venueId,
        incomeSourceId,
        toAccountId,
        fundingId,
        linkId !== null,
        extraction.notes ?? null,
        fromAccountId,
        linkId,
        channelId,
      ],
    );
    const transactionId = tx.rows[0].id;
    if (series && !series.link && seriesId !== null) {
      await client.query(
        `INSERT INTO recurring_exclusions (series_id, transaction_id) VALUES ($1, $2)`,
        [seriesId, transactionId],
      );
    }

    await insertLines(client, transactionId, extraction);

    await insertTags(client, "transaction_tags", "transaction_id", transactionId, extraction.tags);

    await client.query(
      `UPDATE ingestions
       SET status = 'confirmed', transaction_id = $2
       WHERE id = $1`,
      [ingestionId, transactionId],
    );

    await client.query("COMMIT");
    return {
      status: "confirmed",
      transactionId,
      seriesGone: series?.link === true && seriesId === null,
      looksRecurring: linkId === null && extraction.is_recurring,
    };
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // already rolled back or connection broken
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * A saved transaction with its lines and tags, as one jsonb value: what a
 * correction's before, after and staleness check compare. to_jsonb(row)
 * takes in a column added later. `id` is a SQL expression; the snap_ aliases
 * keep it from naming a table of the query it sits in.
 */
const SNAPSHOT = (id: string) => `(
  SELECT jsonb_build_object(
    'transaction', to_jsonb(snap_t),
    'items', coalesce((
      SELECT jsonb_agg((to_jsonb(snap_i) - 'id' - 'transaction_id') || jsonb_build_object('tags', coalesce((
               SELECT jsonb_agg(snap_it.tag_id ORDER BY snap_it.tag_id) FROM transaction_item_tags snap_it
               WHERE snap_it.transaction_item_id = snap_i.id), '[]'::jsonb))
             ORDER BY snap_i.description, snap_i.amount, snap_i.id)
      FROM transaction_items snap_i WHERE snap_i.transaction_id = snap_t.id), '[]'::jsonb),
    'tags', coalesce((SELECT jsonb_agg(snap_g.tag_id ORDER BY snap_g.tag_id) FROM transaction_tags snap_g
                      WHERE snap_g.transaction_id = snap_t.id), '[]'::jsonb))
  FROM transactions snap_t WHERE snap_t.id = ${id})`;

/** The purchase as last saved: the latest confirmed correction's extraction, else the ingestion's. */
const SAVED_EXTRACTION = (transactionId: string, ingestionExtraction: string) => `coalesce((
  SELECT head.extraction FROM transaction_corrections head
  WHERE head.transaction_id = ${transactionId} AND head.status = 'confirmed'
  ORDER BY head.decided_at DESC, head.created_at DESC LIMIT 1), ${ingestionExtraction})`;

type SavedRow = {
  ingestionId: string;
  transactionId: string;
  threadId: number | null;
  cardMessageId: number | null;
  saved: Extraction;
  seriesName: string | null;
};

type StoredHeader = {
  date: string;
  amount: string;
  description: string;
  merchant: string | null;
  venue: string | null;
  channel: string | null;
  notes: string | null;
  funding: string | null;
  incomeSource: string | null;
  fromAccount: string | null;
  toAccount: string | null;
};

type StoredLine = {
  description: string;
  amount: string;
  category: string;
  subcategory: string;
  itemType: string | null;
  bucket: ExtractionItem["bucket"];
  note: string | null;
  tags: string[];
};

/** The same names, in the order `kept` gives them when it holds exactly these. */
function sameTags(kept: string[] | undefined, stored: string[]): string[] {
  const sorted = (tags: string[]) => JSON.stringify([...tags].sort());
  return kept && sorted(kept) === sorted(stored) ? kept : stored;
}

/**
 * The extraction with what the database holds for it laid over: rows can be
 * changed after saving (a backfill, a fix by SQL), and a correction starts
 * from what is saved. A line keeps the extraction's other keys (price, taxes,
 * bucket_why) when one with its description and amount is there; an unknown
 * merchant name, which saved no merchant, stays.
 */
function overlaySaved(
  extraction: Extraction,
  header: StoredHeader,
  lines: StoredLine[],
  tags: string[],
): Extraction {
  const unused = [...extraction.items];
  const matched: ExtractionItem[] = [];
  const unmatched: ExtractionItem[] = [];
  for (const line of lines) {
    const at = unused.findIndex((i) => i.description === line.description && i.amount === line.amount);
    const from = at < 0 ? undefined : unused.splice(at, 1)[0];
    const item: ExtractionItem = {
      ...from,
      description: line.description,
      amount: line.amount,
      category: line.category,
      subcategory: line.subcategory,
      item_type: line.itemType,
      bucket: line.bucket,
      note: line.note,
      tags: sameTags(from?.tags, line.tags),
    };
    (from ? matched : unmatched).push(item);
  }
  // Matched lines keep the extraction's order; the SQL orders the rest.
  matched.sort((a, b) => extraction.items.findIndex((i) => i.description === a.description && i.amount === a.amount)
    - extraction.items.findIndex((i) => i.description === b.description && i.amount === b.amount));
  return {
    ...extraction,
    date: header.date,
    amount: header.amount,
    description: header.description,
    merchant: header.merchant ?? extraction.merchant,
    venue: header.venue,
    channel: header.channel,
    notes: header.notes,
    funded_by: extraction.type === "expense" ? header.funding : extraction.funded_by,
    income_source: header.incomeSource,
    from_account: header.fromAccount,
    to_account: header.toAccount,
    items: [...matched, ...unmatched],
    tags: sameTags(extraction.tags, tags),
  };
}

/** A confirmed ingestion's saved purchase, as the database holds it; null when it is not confirmed. */
async function savedRow(q: Querier, ingestionId: string): Promise<SavedRow | null> {
  const result = await q.query<Omit<SavedRow, "saved"> & { extraction: Extraction; header: StoredHeader }>(
    `SELECT i.id AS "ingestionId", i.transaction_id AS "transactionId",
            i.telegram_thread_id AS "threadId", i.card_message_id AS "cardMessageId",
            ${SAVED_EXTRACTION("i.transaction_id", "i.extraction")} AS extraction,
            s.name AS "seriesName",
            json_build_object(
              'date', t.occurred_on::text, 'amount', t.amount::text, 'description', t.description,
              'merchant', m.name, 'venue', v.name, 'channel', ch.name, 'notes', t.notes,
              'funding', f.name, 'incomeSource', src.name, 'fromAccount', fa.name, 'toAccount', ta.name
            ) AS header
     FROM ingestions i
     JOIN transactions t ON t.id = i.transaction_id
     LEFT JOIN recurring_series s ON s.id = t.recurring_series_id
     LEFT JOIN merchants m ON m.id = t.merchant_id
     LEFT JOIN venues v ON v.id = t.venue_id
     LEFT JOIN channels ch ON ch.id = t.channel_id
     LEFT JOIN funding_sources f ON f.id = t.funding_source_id
     LEFT JOIN income_sources src ON src.id = t.income_source_id
     LEFT JOIN accounts fa ON fa.id = t.from_account_id
     LEFT JOIN accounts ta ON ta.id = t.to_account_id
     WHERE i.id = $1 AND i.status = 'confirmed'`,
    [ingestionId],
  );
  const found = result.rows[0];
  if (!found) return null;
  const lines = await q.query<StoredLine>(
    `SELECT i.description, i.amount::text AS amount, c.name AS category, s.name AS subcategory,
            it.name AS "itemType", i.bucket::text AS bucket, i.note,
            array(SELECT g.name FROM transaction_item_tags x JOIN tags g ON g.id = x.tag_id
                  WHERE x.transaction_item_id = i.id ORDER BY g.name) AS tags
     FROM transaction_items i
     JOIN subcategories s ON s.id = i.subcategory_id
     JOIN categories c ON c.id = s.category_id
     LEFT JOIN item_types it ON it.id = i.item_type_id
     WHERE i.transaction_id = $1
     ORDER BY i.description, i.amount, i.id`,
    [found.transactionId],
  );
  const tags = await q.query<{ name: string }>(
    `SELECT g.name FROM transaction_tags t JOIN tags g ON g.id = t.tag_id
     WHERE t.transaction_id = $1 ORDER BY g.name`,
    [found.transactionId],
  );
  const { extraction, header, ...row } = found;
  return { ...row, saved: overlaySaved(extraction, header, lines.rows, tags.rows.map((t) => t.name)) };
}

/** A line as the database keeps it, so a difference only in how it was written never replaces the lines. */
function persistedLines(items: ExtractionItem[]): string {
  return JSON.stringify(
    items
      .map((i) => JSON.stringify([
        i.description, i.amount, i.category, i.subcategory, i.item_type ?? null, i.bucket, i.note ?? null,
        [...(i.tags ?? [])].sort(),
      ]))
      .sort(),
  );
}

export type SavedPurchase = SavedRow & {
  /** The open correction card, if any. */
  pending: { id: string; extraction: Extraction; cardMessageId: number | null } | null;
};

/**
 * The open correction of transaction `id`, while the transaction is still as it
 * was when the correction was offered. One made before a change elsewhere is no
 * base for the next reply: built on, it would undo that change on Confirm.
 */
const OPEN_FRESH = (id: string) =>
  `transaction_id = ${id} AND status = 'pending' AND before IS NOT DISTINCT FROM ${SNAPSHOT(id)}`;

/** A confirmed purchase as last saved, with its open correction (none when it is stale); null when the ingestion is not confirmed. */
export async function findSavedPurchase(ingestionId: string): Promise<SavedPurchase | null> {
  const db = await getPool();
  const row = await savedRow(db, ingestionId);
  if (!row) return null;
  const open = await db.query<{ id: string; extraction: Extraction; cardMessageId: number | null }>(
    `SELECT id, extraction, card_message_id AS "cardMessageId"
     FROM transaction_corrections WHERE ${OPEN_FRESH("$1")}`,
    [row.transactionId],
  );
  return { ...row, pending: open.rows[0] ?? null };
}

/** Runs `fn` in one database transaction; an early return writes nothing, so it commits nothing. */
async function inTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const db = await getPool();
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const value = await fn(client);
    await client.query("COMMIT");
    return value;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // already rolled back or connection broken
    }
    throw err;
  } finally {
    client.release();
  }
}

export type CorrectionOffer = {
  ingestionId: string;
  transactionId: string;
  telegramUpdateId: number;
  rawPayload: unknown;
  correction: string;
  /** What the patch started from: the open correction's extraction, else the saved one. */
  base: Extraction;
  extraction: Extraction;
};

/**
 * Records a correction card for a saved purchase, superseding the open one
 * and taking over its card message. "duplicate": this update already made
 * one. "changed": the purchase moved on from `base` (another correction was
 * offered or confirmed), so the patch is stale.
 */
export async function offerCorrection(
  offer: CorrectionOffer,
): Promise<{ id: string; cardMessageId: number | null; changesMessageId: number | null } | "duplicate" | "changed"> {
  try {
    return await inTransaction(async (client) => {
      // Serialises every offer and Confirm on this purchase.
      const locked = await client.query(`SELECT 1 FROM transactions WHERE id = $1 FOR UPDATE`, [offer.transactionId]);
      if (!locked.rowCount) return "changed";
      const seen = await client.query(
        `SELECT 1 FROM transaction_corrections WHERE telegram_update_id = $1`,
        [offer.telegramUpdateId],
      );
      if (seen.rowCount) return "duplicate";
      // Read under the lock: the saved purchase as findSavedPurchase built it, unless rows changed since.
      const saved = await savedRow(client, offer.ingestionId);
      if (saved?.transactionId !== offer.transactionId) {
        throw new Error(`ingestion ${offer.ingestionId} did not save transaction ${offer.transactionId}`);
      }
      // Compared as jsonb, so key order and spacing never count as a change.
      const current = await client.query<{ changed: boolean }>(
        `SELECT coalesce(
           (SELECT extraction FROM transaction_corrections WHERE ${OPEN_FRESH("$1")}),
           $2::jsonb
         ) IS DISTINCT FROM $3::jsonb AS changed`,
        [offer.transactionId, JSON.stringify(saved.saved), JSON.stringify(offer.base)],
      );
      if (current.rows[0].changed) return "changed";
      const superseded = await client.query<{ cardMessageId: number | null; changesMessageId: number | null }>(
        `UPDATE transaction_corrections SET status = 'superseded', decided_at = now()
         WHERE transaction_id = $1 AND status = 'pending'
         RETURNING card_message_id AS "cardMessageId", changes_message_id AS "changesMessageId"`,
        [offer.transactionId],
      );
      const cardMessageId = superseded.rows[0]?.cardMessageId ?? null;
      const changesMessageId = superseded.rows[0]?.changesMessageId ?? null;
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO transaction_corrections (
           transaction_id, ingestion_id, telegram_update_id, raw_payload, correction,
           base, extraction, before, card_message_id, changes_message_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, ${SNAPSHOT("$1::uuid")}, $8, $9)
         RETURNING id`,
        [
          offer.transactionId,
          offer.ingestionId,
          offer.telegramUpdateId,
          JSON.stringify(offer.rawPayload),
          offer.correction,
          JSON.stringify(offer.base),
          JSON.stringify(offer.extraction),
          cardMessageId,
          changesMessageId,
        ],
      );
      return { id: inserted.rows[0].id, cardMessageId, changesMessageId };
    });
  } catch (err) {
    // The unique update id is the backstop for an offer of this update racing another purchase's.
    if (isUniqueViolation(err)) return "duplicate";
    throw err;
  }
}

/** The correction card the owner taps; null when none is live. */
export async function setCorrectionCardMessage(correctionId: string, messageId: number | null): Promise<void> {
  const db = await getPool();
  await db.query("UPDATE transaction_corrections SET card_message_id = $2 WHERE id = $1", [correctionId, messageId]);
}

/** The "What's changing" table above the correction card; null when none is live. */
export async function setCorrectionChangesMessage(correctionId: string, messageId: number | null): Promise<void> {
  const db = await getPool();
  await db.query("UPDATE transaction_corrections SET changes_message_id = $2 WHERE id = $1", [correctionId, messageId]);
}

export type CorrectionDecided = {
  ingestionId: string;
  transactionId: string;
  threadId: number | null;
  savedCardMessageId: number | null;
  correctionCardMessageId: number | null;
  changesMessageId: number | null;
  /** The purchase before this correction. */
  saved: Extraction;
  /** The correction. */
  extraction: Extraction;
  /** The transaction's recurring series, which a correction never changes. */
  seriesName: string | null;
};
export type CorrectionHandled = { handled: "confirmed" | "discarded" | "superseded" };

type CorrectionRow = {
  status: "pending" | CorrectionHandled["handled"];
  transactionId: string;
  ingestionId: string;
  extraction: Extraction;
  cardMessageId: number | null;
  changesMessageId: number | null;
};

const CORRECTION_COLUMNS = `status, transaction_id AS "transactionId", ingestion_id AS "ingestionId",
  extraction, card_message_id AS "cardMessageId", changes_message_id AS "changesMessageId"`;

function decided(row: SavedRow, correction: CorrectionRow): CorrectionDecided {
  return {
    ingestionId: row.ingestionId,
    transactionId: row.transactionId,
    threadId: row.threadId,
    savedCardMessageId: row.cardMessageId,
    correctionCardMessageId: correction.cardMessageId,
    changesMessageId: correction.changesMessageId,
    saved: row.saved,
    extraction: correction.extraction,
    seriesName: row.seriesName,
  };
}

/**
 * Applies a correction card to its saved transaction, in place (same id).
 * Only the fields, lines and tags that differ from the saved purchase are
 * written, so what was set on the transaction since (a merchant linked by the
 * mention review, the recurring link and its flag) stays. "stale": the
 * transaction changed since the card was made.
 */
export async function confirmCorrection(
  correctionId: string,
): Promise<CorrectionDecided | CorrectionHandled | "stale"> {
  return inTransaction(async (client) => {
    // A correction's transaction never changes, so read it unlocked and lock
    // the transaction first: the same order as offerCorrection, so the two
    // cannot deadlock.
    const target = await client.query<{ transactionId: string }>(
      `SELECT transaction_id AS "transactionId" FROM transaction_corrections WHERE id = $1`,
      [correctionId],
    );
    // A correction goes only with its transaction (on delete cascade).
    if (!target.rowCount) return { handled: "discarded" as const };
    const tx = target.rows[0].transactionId;
    await client.query(`SELECT 1 FROM transactions WHERE id = $1 FOR UPDATE`, [tx]);
    const locked = await client.query<CorrectionRow>(
      `SELECT ${CORRECTION_COLUMNS} FROM transaction_corrections WHERE id = $1 FOR UPDATE`,
      [correctionId],
    );
    const correction = locked.rows[0];
    if (correction.status !== "pending") return { handled: correction.status };
    const stale = await client.query<{ stale: boolean }>(
      `SELECT ${SNAPSHOT("c.transaction_id")} IS DISTINCT FROM c.before AS stale
       FROM transaction_corrections c WHERE c.id = $1`,
      [correctionId],
    );
    if (stale.rows[0].stale) return "stale" as const;

    const row = await savedRow(client, correction.ingestionId);
    if (!row || row.transactionId !== tx) {
      throw new Error(`correction ${correctionId} is not on its ingestion's saved transaction`);
    }
    const { saved } = row;
    const { extraction } = correction;
    // The handler refuses this before offering; a kind is never changed in place.
    if (extraction.type !== saved.type) throw new Error("correction changes the kind");
    const checks = validateExtraction(extraction, await loadTaxonomy(client));
    if (!checks.ok) throw new Error(`correction failed checks: ${checks.errors.join("; ")}`);

    const ids = await headerIds(client, extraction);
    // [column, saved value, corrected value, what to write]. The column names
    // are this fixed list, never data. type, is_recurring, recurring_series_id
    // and created_at are never written.
    const header: [string, unknown, unknown, unknown][] = [
      ["occurred_on", saved.date, extraction.date, extraction.date],
      ["amount", saved.amount, extraction.amount, extraction.amount],
      ["description", saved.description, extraction.description, extraction.description],
      ["merchant_id", saved.merchant, extraction.merchant, ids.merchantId],
      ["venue_id", saved.venue, extraction.venue, ids.venueId],
      ["channel_id", saved.channel, extraction.channel, ids.channelId],
      ["notes", saved.notes, extraction.notes, extraction.notes ?? null],
      [
        "funding_source_id",
        fundingSourceToPersist(saved.type, saved.funded_by),
        fundingSourceToPersist(extraction.type, extraction.funded_by),
        ids.fundingId,
      ],
      ["income_source_id", saved.income_source, extraction.income_source, ids.incomeSourceId],
      ["from_account_id", saved.from_account, extraction.from_account, ids.fromAccountId],
      ["to_account_id", saved.to_account, extraction.to_account, ids.toAccountId],
    ];
    // Absent and null are the same column value.
    const changed = header.filter(([, before, after]) => (before ?? null) !== (after ?? null));
    if (changed.length) {
      await client.query(
        `UPDATE transactions SET ${changed.map(([column], i) => `${column} = $${i + 2}`).join(", ")} WHERE id = $1`,
        [tx, ...changed.map(([, , , value]) => value)],
      );
    }
    if (persistedLines(saved.items) !== persistedLines(extraction.items)) {
      await client.query(`DELETE FROM transaction_items WHERE transaction_id = $1`, [tx]);
      await insertLines(client, tx, extraction);
    }
    if (JSON.stringify([...saved.tags].sort()) !== JSON.stringify([...extraction.tags].sort())) {
      await client.query(`DELETE FROM transaction_tags WHERE transaction_id = $1`, [tx]);
      await insertTags(client, "transaction_tags", "transaction_id", tx, extraction.tags);
    }

    await client.query(
      `UPDATE transaction_corrections c
       SET status = 'confirmed', decided_at = now(), after = ${SNAPSHOT("c.transaction_id")}
       WHERE c.id = $1`,
      [correctionId],
    );
    return decided(row, correction);
  });
}

/** Drops a correction card; the saved transaction is never touched. */
export async function discardCorrection(correctionId: string): Promise<CorrectionDecided | CorrectionHandled> {
  const db = await getPool();
  const result = await db.query<CorrectionRow>(
    `UPDATE transaction_corrections SET status = 'discarded', decided_at = now()
     WHERE id = $1 AND status = 'pending'
     RETURNING ${CORRECTION_COLUMNS}`,
    [correctionId],
  );
  const correction = result.rows[0];
  if (!correction) {
    const now = await db.query<CorrectionRow>(`SELECT status FROM transaction_corrections WHERE id = $1`, [correctionId]);
    return { handled: (now.rows[0]?.status ?? "discarded") as CorrectionHandled["handled"] };
  }
  const row = await savedRow(db, correction.ingestionId);
  if (!row) throw new Error(`correction ${correctionId} has no saved purchase`);
  return decided(row, correction);
}
