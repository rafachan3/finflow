-- Migration 0028: corrections to a saved purchase, made by replying in its
-- Telegram topic (Telegram topics, Stage 3).
-- Contract: docs/DATA_MODEL.md.
--
-- One row per correction message. Nothing here changes a transaction: a row
-- is a proposal until the owner taps Confirm on its card, and Confirm then
-- updates the transaction in place (same id). The original ingestion keeps
-- the message the purchase came from; this row keeps the correction message,
-- the saved transaction as it was when the card was made (before) and as
-- Confirm left it (after).
--
-- Grants: the default privileges of 0003 and 0013 make it readable by
-- finflow_readonly and finflow_dbt; nothing for the Data API roles (0015).

create table transaction_corrections (
  id                 uuid primary key default gen_random_uuid(),
  transaction_id     uuid not null references transactions(id) on delete cascade,
  ingestion_id       uuid not null references ingestions(id),   -- the purchase's own ingestion: its topic and original message
  telegram_update_id bigint not null unique,                    -- the correction message; a resend is a no-op
  raw_payload        jsonb not null,                            -- the full Telegram update of the correction
  correction         text not null check (btrim(correction) <> ''),  -- what was applied: the typed text, or caption + transcript
  base               jsonb not null,                            -- the extraction the patch started from
  extraction         jsonb not null,                            -- the corrected purchase (Extraction)
  before             jsonb not null,                            -- snapshot of the saved transaction when the card was made
  after              jsonb,                                     -- snapshot right after Confirm; null until then
  status             text not null default 'pending'
                     check (status in ('pending', 'confirmed', 'discarded', 'superseded')),
  card_message_id    integer,                                   -- the correction card; null until sent
  created_at         timestamptz not null default now(),
  decided_at         timestamptz,                               -- when it left pending
  check ((status = 'pending') = (decided_at is null)),
  check ((status = 'confirmed') = (after is not null))
);

-- One open correction card per saved purchase: a further reply supersedes it.
create unique index transaction_corrections_one_pending
  on transaction_corrections (transaction_id) where status = 'pending';
