-- Migration 0029: a correction remembers its "What's changing" message
-- (card readability).
-- Contract: docs/DATA_MODEL.md.
--
-- A correction card is now sent with a small table above it saying what is
-- changing. The table is its own Telegram message, so Confirm, Discard and a
-- superseding reply can edit or clear it along with the card. A nullable
-- column, like card_message_id: null until the table is sent.
--
-- Grants: unchanged. Column privileges follow the table (0003, 0013, 0015).

alter table transaction_corrections add column changes_message_id integer;  -- the "What's changing" table; null until sent
