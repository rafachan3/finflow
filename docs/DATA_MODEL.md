# Data model

The schema contract. `supabase/migrations/` must agree with this file; change
both in the same commit. For *why* the storage layer looks like this, see
[ARCHITECTURE.md](ARCHITECTURE.md); for the classification taxonomy the seed
data implements, see [TAXONOMY.md](TAXONOMY.md); for when each choice was
made, see [DECISIONS.md](DECISIONS.md).

## Shape in one paragraph

Transactions are `income | expense | transfer` **headers**; classification
lives on `transaction_items` **lines**. A three-level taxonomy — 11 categories
→ 54 subcategories → item types where they earn their keep (see
[TAXONOMY.md](TAXONOMY.md)) — classifies each line, along with a per-line
needs/wants `bucket`. Every expense has at least one line; a receipt with
line-item detail has many, and lines from one receipt may belong to different
categories. Merchants, venues, channels, funding sources, income sources, and accounts
are lookup tables; tags stay for free-form *context* only (Travel, Social,
Avoidable…), on the header when they cover the whole transaction and on a
line when the owner gives them for that line only. Every Telegram message lands in `ingestions` before it can
become a confirmed transaction.

## Entity-relationship diagram

The diagram shows entities, keys, and relationship cardinality only. Check
constraints, enum values, and cross-table rules (tax allocation, the
item-type/subcategory category match) are not representable here — the DDL
below and [Invariants](#invariants) remain the authority.

```mermaid
erDiagram
  categories ||--o{ subcategories : "groups"
  categories ||--o{ item_types : "scopes"
  transactions ||--o{ transaction_items : "has lines"
  subcategories ||--o{ transaction_items : "classifies"
  item_types |o--o{ transaction_items : "details"
  merchants |o--o{ transactions : "sold by"
  venues |o--o{ transactions : "bought at"
  channels |o--o{ transactions : "ordered through"
  income_sources |o--o{ transactions : "earned from"
  accounts |o--o{ transactions : "transferred to"
  accounts |o--o{ transactions : "transferred from"
  accounts |o--o{ income_sources : "deposited into"
  accounts ||--o| account_opening_balances : "opening"
  funding_sources |o--o{ transactions : "paid by"
  transactions ||--o{ transaction_tags : ""
  tags ||--o{ transaction_tags : ""
  transaction_items ||--o{ transaction_item_tags : ""
  tags ||--o{ transaction_item_tags : ""
  transactions |o--o{ ingestions : "confirmed from"
  recurring_series |o--o{ transactions : "recurs as"
  recurring_series ||--o{ recurring_exclusions : "not this series"
  transactions ||--o{ recurring_exclusions : ""
  recurring_series ||--o{ recurring_pauses : "paused for"
  recurring_series ||--o{ recurring_skips : "skipped once"
  transactions ||--o{ duplicate_acknowledgements : "not a duplicate of"
  transactions ||--o{ transaction_corrections : "corrected by"
  ingestions ||--o{ transaction_corrections : "saved from"

  transactions {
    uuid id PK
    date occurred_on
    transaction_type type "income | expense | transfer"
    numeric amount "12,2 — always positive"
    char3 currency "CAD"
    text description
    integer merchant_id FK "nullable"
    smallint venue_id FK "nullable; the kind of place"
    smallint channel_id FK "nullable; null = bought directly"
    smallint income_source_id FK "required if income"
    smallint from_account_id FK "transfer only; null = chequing"
    smallint to_account_id FK "null = chequing"
    smallint funding_source_id FK "required if expense"
    boolean is_recurring "follows recurring_series_id"
    integer recurring_series_id FK "nullable; series of the same kind"
    text notes "nullable"
    timestamptz created_at
  }

  recurring_series {
    integer id PK
    text name UK "case and spaces ignored"
    transaction_type kind "income | expense | transfer"
    recurring_cadence cadence "owner-confirmed"
    boolean amount_varies
    integer merchant_id FK "expense only, nullable"
    smallint subcategory_id FK "expense only, nullable"
    smallint income_source_id FK "required if income"
    smallint from_account_id FK "transfer only"
    smallint to_account_id FK "transfer only"
    text_array keywords
  }

  recurring_exclusions {
    integer series_id PK,FK
    uuid transaction_id PK,FK
  }

  recurring_pauses {
    integer id PK
    integer series_id FK
    date paused_from
    date resumed_on "nullable; exclusive"
  }

  recurring_skips {
    integer series_id PK,FK
    date due_on PK
  }

  recurring_dismissed {
    text group_key PK
  }

  nudge_runs {
    date run_date PK
    bigint chat_id PK
    text status "claimed | sent | empty | failed"
    smallint attempts "1-3"
    integer message_id "set once sent"
  }

  duplicate_acknowledgements {
    uuid first_id PK,FK "the smaller id"
    uuid second_id PK,FK
    timestamptz acknowledged_at
  }

  transaction_items {
    uuid id PK
    uuid transaction_id FK
    text description
    numeric amount "12,2 — tax allocated in"
    smallint subcategory_id FK
    smallint item_type_id FK "nullable"
    bucket_type bucket "needs | wants"
    text note "nullable — this line only"
  }

  transaction_tags {
    uuid transaction_id PK,FK
    smallint tag_id PK,FK
  }

  transaction_item_tags {
    uuid transaction_item_id PK,FK
    smallint tag_id PK,FK
  }

  ingestions {
    uuid id PK
    text source "photo | voice | text"
    bigint telegram_update_id "UK with event_index"
    smallint event_index "0..n-1 within one update"
    jsonb raw_payload
    text media_path "nullable — S3 key"
    jsonb extraction "nullable — LLM output"
    text media_merchant "nullable — business the archived media names"
    text status "pending | awaiting_date | awaiting_edit | confirmed | discarded"
    uuid transaction_id FK "nullable until confirmed"
    integer telegram_thread_id "nullable — the purchase's topic"
    integer card_message_id "nullable — the card the owner taps or replies to"
    timestamptz created_at
  }

  categories {
    smallint id PK
    text name UK
  }

  subcategories {
    smallint id PK
    smallint category_id FK
    text name
    bucket_type default_bucket "nullable hint"
  }

  item_types {
    smallint id PK
    smallint category_id FK
    text name
  }

  merchants {
    integer id PK
    text name UK
    text_array aliases
    timestamptz hidden_at "nullable"
  }

  venues {
    smallint id PK
    text name UK
  }

  channels {
    smallint id PK
    text name UK
  }

  income_sources {
    smallint id PK
    text name UK
    smallint deposit_account_id FK "nullable; null = chequing"
    boolean is_support "regular support from another person"
  }

  accounts {
    smallint id PK
    text name UK
    text kind "savings | investment | debt"
  }

  account_opening_balances {
    smallint account_id PK,FK
    date as_of
    numeric amount "12,2"
  }

  funding_sources {
    smallint id PK
    text name UK
  }

  tags {
    smallint id PK
    text name UK
  }
```

## DDL

```sql
create type transaction_type as enum ('income', 'expense', 'transfer');
create type bucket_type      as enum ('needs', 'wants');

create table categories (
  id   smallint generated always as identity primary key,
  name text not null unique
);

create table subcategories (
  id             smallint generated always as identity primary key,
  category_id    smallint not null references categories(id),
  name           text not null,
  default_bucket bucket_type,      -- extraction hint only; the authoritative
                                   -- bucket is per line item
  unique (category_id, name)
);

-- Third classification level, only for categories where it earns its keep
-- (see TAXONOMY.md). Scoped to a category, not a subcategory: Food & drink
-- item types apply across all its channels.
create table item_types (
  id          smallint generated always as identity primary key,
  category_id smallint not null references categories(id),
  name        text not null,
  unique (category_id, name)
);

create table merchants (
  id      integer generated always as identity primary key,
  name    text not null unique,
  aliases text[] not null default '{}',           -- for LLM normalization
  hidden_at timestamptz                           -- set: kept on past rows, not offered or linked
);

-- Venue: the kind of place that sold it (Supermarket, Coffee Shop, Pharmacy,
-- ...), the same however it was ordered. Single-valued per transaction, unlike tags.
create table venues (
  id   smallint generated always as identity primary key,
  name text not null unique
);

-- Channel (migration 0025): the app or service the purchase went through
-- (DoorDash, Uber Eats, Instacart, Too Good To Go). A transaction with none
-- was bought directly, including through the seller's own app or site.
-- 0025 moved the venues that were channels here (TAXONOMY.md).
create table channels (
  id   smallint generated always as identity primary key,
  name text not null unique
);

create table accounts (
  id   smallint generated always as identity primary key,
  name text not null unique,                      -- values seeded locally
  -- debt (migration 0017): a loan an extra payment is transferred into
  kind text not null check (kind in ('savings', 'investment', 'debt'))
);

-- One-off opening per account (migration 0022). Values are entered by the
-- owner in the database, never in tracked files. The mart turns this into
-- a savings balance; investment and debt never get one.
create table account_opening_balances (
  account_id smallint      not null references accounts(id) on delete cascade,
  as_of      date          not null,
  amount     numeric(12,2) not null,
  primary key (account_id)
);

-- deposit_account_id is where income from this source lands (interest paid
-- into a savings account); null means chequing. Set in the seed overlay, not
-- per transaction: the source already says where its money goes.
-- is_support marks regular support from another person (migration 0024).
-- It changes no metric; the owner sets it in the database, never here.
create table income_sources (
  id                 smallint generated always as identity primary key,
  name               text not null unique,        -- values seeded locally
  deposit_account_id smallint references accounts(id),
  is_support         boolean not null default false
);

-- Who paid for an expense. Null on income and transfer. The tracked seed
-- contains only 'self'; additional sources are personal and live in the
-- untracked overlay.
create table funding_sources (
  id   smallint generated always as identity primary key,
  name text not null unique
);

-- Free-form context only (Travel, Social, Avoidable, ...). Venues and
-- merchants are NOT tags.
create table tags (
  id   smallint generated always as identity primary key,
  name text not null unique
);

create table transactions (
  id                uuid primary key default gen_random_uuid(),
  occurred_on       date not null,
  type              transaction_type not null,
  amount            numeric(12,2) not null check (amount > 0),
  currency          char(3) not null default 'CAD',
  description       text not null,
  merchant_id       integer  references merchants(id),
  venue_id          smallint references venues(id),
  channel_id        smallint references channels(id),  -- migration 0025; null = bought directly
  income_source_id  smallint references income_sources(id),
  from_account_id   smallint references accounts(id),  -- null = chequing
  to_account_id     smallint references accounts(id),  -- null = chequing
  funding_source_id smallint references funding_sources(id),
  is_recurring      boolean not null default false,  -- follows the link (trigger below)
  recurring_series_id integer,                       -- migration 0016; FK below
  notes             text,
  created_at        timestamptz not null default now(),
  check (type <> 'income'   or income_source_id is not null),
  -- A transfer names at least one account, and not the same one twice:
  -- to set is a deposit, from set a withdrawal, both a move between accounts.
  constraint transactions_transfer_accounts check (
    type <> 'transfer'
    or (coalesce(from_account_id, to_account_id) is not null
        and from_account_id is distinct from to_account_id)),
  constraint transactions_from_account_transfer_only
    check (type = 'transfer' or from_account_id is null),
  check (type <> 'expense'  or funding_source_id is not null),
  check (type =  'expense'  or funding_source_id is null)
);
create index on transactions (occurred_on);

-- Receipt line items. Classification lives here, not on the header, because
-- one receipt can span categories and one meal can span item types. A simple
-- quick-log expense gets exactly one line mirroring the header.
create table transaction_items (
  id             uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references transactions(id) on delete cascade,
  description    text not null,
  amount         numeric(12,2) not null check (amount > 0),
  subcategory_id smallint not null references subcategories(id),
  item_type_id   smallint references item_types(id),
  bucket         bucket_type not null,
  -- The owner's reason about this line only (migration 0026); a reason about
  -- the whole purchase is transactions.notes.
  note           text
);
create index on transaction_items (transaction_id);
create index on transaction_items (subcategory_id);

-- Whole-transaction context ("road trip snacks" -> Travel). The only place
-- income and transfers, which have no lines, carry a tag.
create table transaction_tags (
  transaction_id uuid     not null references transactions(id) on delete cascade,
  tag_id         smallint not null references tags(id),
  primary key (transaction_id, tag_id)
);

-- Context the owner gives for one line only ("the bananas were for
-- Partner"). Migration 0012.
create table transaction_item_tags (
  transaction_item_id uuid     not null references transaction_items(id) on delete cascade,
  tag_id              smallint not null references tags(id),
  primary key (transaction_item_id, tag_id)
);

-- Audit + human-in-the-loop staging. Every Telegram message lands here first.
create table ingestions (
  id                 uuid primary key default gen_random_uuid(),
  source             text not null check (source in ('photo','voice','text')),
  telegram_update_id bigint not null,             -- one update → 1..n rows
  event_index        smallint not null default 0  -- order within the update
                     check (event_index >= 0),
  raw_payload        jsonb not null,              -- full Telegram update
  media_path         text,                        -- S3 object key: {source}/{yyyy-mm}/{id}.{ext}; older rows are flat {id}.{ext}
  extraction         jsonb,                       -- LLM structured output
  media_merchant     text,                        -- business a re-read of the
                                                  -- archived media names (backfill)
  status             text not null default 'pending'
                     check (status in ('pending','awaiting_date','awaiting_edit','confirmed','discarded')),
  transaction_id     uuid references transactions(id),
  telegram_thread_id integer,                     -- the purchase's topic; null before topics, or when its card shares another purchase's topic
  card_message_id    integer,                     -- the card the owner taps or replies to; null until a card is sent
  created_at         timestamptz not null default now()
  ,unique (telegram_update_id, event_index)       -- idempotent webhook retries
);
create index ingestions_thread_idx on ingestions (telegram_thread_id)
  where telegram_thread_id is not null;

-- Recurring series (migration 0016, Phase 4.5). The tables ship empty; the
-- owner's series live only in their database. Anchor day, expected window,
-- typical amount and missed count are derived on read by
-- lambda/src/recurring.ts and never stored. Needs Postgres 15+ (SET NULL
-- with a column list) and btree_gist, installed in schema extensions.
create extension if not exists btree_gist with schema extensions;

create type recurring_cadence as enum
  ('weekly', 'biweekly', 'semimonthly', 'monthly', 'quarterly', 'yearly');

-- Match keys: income source (income), accounts (transfer); an expense matches
-- on merchant, subcategory, or its description against the name, keywords
-- and linked descriptions by token overlap, so the name is enough of a key.
create table recurring_series (
  id               integer generated always as identity primary key,
  name             text not null check (btrim(name) <> '' and length(name) <= 60),
  kind             transaction_type not null,
  cadence          recurring_cadence not null,         -- owner-confirmed, so thin history still has one
  amount_varies    boolean not null default false,     -- true: no typical amount, no band
  merchant_id      integer  references merchants(id),
  subcategory_id   smallint references subcategories(id),
  income_source_id smallint references income_sources(id),
  from_account_id  smallint references accounts(id),   -- null = chequing
  to_account_id    smallint references accounts(id),
  keywords         text[] not null default '{}',       -- extra phrases a description may use
  created_at       timestamptz not null default now(),
  unique (id, kind),
  check (kind <> 'income' or income_source_id is not null),
  check (kind =  'income' or income_source_id is null),
  check (kind <> 'transfer'
         or (coalesce(from_account_id, to_account_id) is not null
             and from_account_id is distinct from to_account_id)),
  check (kind =  'transfer' or (from_account_id is null and to_account_id is null)),
  check (kind =  'expense' or (merchant_id is null and subcategory_id is null))
);
create unique index recurring_series_name_key on recurring_series (lower(btrim(name)));

-- A linked transaction's type equals its series' kind. Deleting a series
-- clears only the link.
alter table transactions add constraint transactions_recurring_series_fkey
  foreign key (recurring_series_id, type) references recurring_series (id, kind)
  on delete set null (recurring_series_id);
create index transactions_recurring_series_idx
  on transactions (recurring_series_id) where recurring_series_id is not null;

-- A candidate the owner unticked: never offered to that series again.
create table recurring_exclusions (
  series_id      integer not null references recurring_series(id) on delete cascade,
  transaction_id uuid    not null references transactions(id)     on delete cascade,
  excluded_at    timestamptz not null default now(),
  primary key (series_id, transaction_id)
);
create index recurring_exclusions_transaction_idx on recurring_exclusions (transaction_id);

-- [paused_from, resumed_on); null resumed_on = still paused. No overlap per series.
create table recurring_pauses (
  id          integer generated always as identity primary key,
  series_id   integer not null references recurring_series(id) on delete cascade,
  paused_from date not null,
  resumed_on  date,
  check (resumed_on is null or resumed_on > paused_from),
  constraint recurring_pauses_no_overlap
    exclude using gist (series_id with =, daterange(paused_from, resumed_on, '[)') with &&)
);

-- One expected payment that will not happen; settles the expected date nearest due_on.
create table recurring_skips (
  series_id  integer not null references recurring_series(id) on delete cascade,
  due_on     date not null,
  skipped_at timestamptz not null default now(),
  primary key (series_id, due_on)
);

-- Detector proposals answered "not recurring", by recurring.ts's group key.
create table recurring_dismissed (
  group_key    text primary key,
  dismissed_at timestamptz not null default now()
);

-- 0016: a link or unlink sets is_recurring, and so does any write of the
-- flag; a linked INSERT is marked recurring. An unlinked INSERT keeps the
-- value given, so one flagged true with no series is refused by 0020's
-- CHECK (on transactions, below) rather than silently cleared.
create function transactions_sync_recurring() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.recurring_series_id is not null then
      new.is_recurring := true;
    end if;
  else
    new.is_recurring := new.recurring_series_id is not null;
  end if;
  return new;
end $$;
create trigger transactions_sync_recurring
  before insert or update of recurring_series_id, is_recurring on transactions
  for each row execute function transactions_sync_recurring();

-- is_recurring is exactly the link (migration 0020, after the owner's
-- backfill emptied the legacy flags).
alter table transactions
  add constraint transactions_recurring_flag_is_link
  check (is_recurring = (recurring_series_id is not null));

-- The 50/30/20 targets (migration 0018): one row, percentages of spendable
-- income that sum to 100, seeded 50/30/20 (a tracked default, nothing
-- personal). A person changes them with an UPDATE in the untracked seed
-- overlay. dbt reads them as fractions (SEMANTIC_LAYER.md, "Targets"); no
-- effective dates, so a change restates every month on the next rebuild.
create table budget_targets (
  id                       boolean primary key default true check (id),  -- one row only
  needs_percent            numeric(5,2) not null check (needs_percent between 0 and 100),
  wants_percent            numeric(5,2) not null check (wants_percent between 0 and 100),
  financial_future_percent numeric(5,2) not null check (financial_future_percent between 0 and 100),
  check (needs_percent + wants_percent + financial_future_percent = 100)
);
insert into budget_targets (needs_percent, wants_percent, financial_future_percent)
values (50, 30, 20);

-- The daily digest's runs (migration 0019): one row per Toronto day per chat,
-- claimed before the send so a retried or duplicated schedule sends nothing.
-- Only a definite Telegram refusal ('failed') is claimed again, at most three
-- attempts. message_id is the sent digest; its buttons find the run by it.
create table nudge_runs (
  run_date   date     not null,
  chat_id    bigint   not null,
  status     text     not null check (status in ('claimed', 'sent', 'empty', 'failed')),
  attempts   smallint not null default 1 check (attempts between 1 and 3),
  message_id integer,
  updated_at timestamptz not null default now(),
  primary key (run_date, chat_id),
  check ((status = 'sent') = (message_id is not null))
);
create unique index nudge_runs_message_key on nudge_runs (chat_id, message_id)
  where message_id is not null;

-- Topics a command or a message with no purchase opened (migration 0027);
-- deleted by the webhook an hour later; holds no message content.
create table utility_topics (
  chat_id   bigint      not null,
  thread_id integer     not null,
  label     text        not null check (length(label) between 1 and 64),
  opened_at timestamptz not null default now(),
  primary key (chat_id, thread_id)
);

-- Pairs the owner ruled are not duplicates (migration 0021). The nightly
-- ledger-health tests leave them out; the owner adds one with the SQL in
-- TESTING.md ("The nightly dbt build"). One row per unordered pair, smaller
-- id first; deleting either transaction deletes the row.
create table duplicate_acknowledgements (
  first_id        uuid        not null references transactions(id) on delete cascade,
  second_id       uuid        not null references transactions(id) on delete cascade,
  acknowledged_at timestamptz not null default now(),
  primary key (first_id, second_id),
  check (first_id < second_id)
);

-- Corrections to a saved purchase, made by replying in its topic (migration
-- 0028). A row is a proposal until Confirm; the original ingestion is left
-- as it was.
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
  changes_message_id integer,                                   -- the "What's changing" table; null until sent
  created_at         timestamptz not null default now(),
  decided_at         timestamptz,                               -- when it left pending
  check ((status = 'pending') = (decided_at is null)),
  check ((status = 'confirmed') = (after is not null))
);

-- One open correction card per saved purchase: a further reply supersedes it.
create unique index transaction_corrections_one_pending
  on transaction_corrections (transaction_id) where status = 'pending';
```

## Roles and schemas

Three login roles, all created without a password (set out of band, never in a
tracked file). Migrations 0003 and 0013 create them.

| Role | Reads | Writes | Used by |
|---|---|---|---|
| `postgres` (Supabase's migrating role) | everything | everything; owns `public`, `staging`, `marts` | migrations, the Lambda |
| `finflow_readonly` (0003) | `public` | nothing | owner-local `eval:buckets` |
| `finflow_dbt` (0013) | `public` | `staging` and `marts` only | dbt (nightly build) |
| `finflow_analyst` (0013) | `marts` only | nothing | Grafana, Postgres MCP |

- `staging` and `marts` are owned by the migrating role. `finflow_dbt` has
  `USAGE, CREATE` on them: it can build, replace and drop the relations it
  creates, but cannot drop either schema. It has `USAGE` on `public`, `SELECT`
  on every table there, and no `CREATE`, `INSERT`, `UPDATE`, `DELETE` or
  `TRUNCATE`. `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON
  TABLES TO finflow_dbt` keeps tables added by later migrations readable, as
  0003 does for `finflow_readonly`.
- `finflow_analyst` has `USAGE` on `marts` and
  `ALTER DEFAULT PRIVILEGES FOR ROLE finflow_dbt IN SCHEMA marts GRANT SELECT
  ON TABLES TO finflow_analyst`, so every relation dbt creates in `marts` is
  readable at once and again after every drop and rebuild, with no grant step
  in dbt. Postgres treats views as tables for that default privilege, so
  marts materialized as views (DECISIONS 2026-11-08) stay covered. It holds
  nothing on `public` (so no raw Telegram payloads in `ingestions`) and
  nothing on `staging`.
- `finflow_analyst` also carries `jit = off` as a role default (0023): with JIT
  on, the stacked mart views took 7-10 s through the pooler, against about
  0.1 s with it off, and Grafana cannot set it per connection.
- `ALTER DEFAULT PRIVILEGES FOR ROLE` requires the migrating role to be a
  member of `finflow_dbt`. Supabase's `postgres` is not a superuser, so 0013
  grants itself the membership for that statement and revokes it right after.
- Roles are cluster-wide, so 0013 creates each only when absent.
- Supabase's Data API roles, `anon` and `authenticated`, hold nothing:
  migration 0015 revokes their privileges on every table, sequence and
  routine in `public`, their grants on `public`, `staging` and `marts`, and
  the migrating role's default privileges that would grant them later
  tables. Nothing in FinFlow uses the Data API. RLS stays off: grants are the
  boundary (DECISIONS.md 2026-10-30). A table a later migration adds needs no
  revoke; `data_api_roles_reach_nothing` (dbt, nightly on production) fails
  if either role reaches anything.
- Neither schema is in the Data API's exposed schemas, so PostgREST does not
  serve them. Over the pooler the usernames are `finflow_dbt.<project-ref>` and
  `finflow_analyst.<project-ref>`.

## Seed data: tracked template + personal overlay

The repo is public and the seed data splits accordingly:

- **Tracked seed migration** — everything generic and fork-ready: categories,
  subcategories (with `default_bucket` hints), item types, venues, channels,
  context tags, and the `'self'` funding source. This is the template a fork starts
  from; [TAXONOMY.md](TAXONOMY.md) is its contract.
- **Untracked personal overlay** — `supabase/seed.personal.sql`, gitignored,
  applied once by hand (`psql -f`). Holds the owner-specific lookup values:
  accounts, income sources, additional funding sources, personal tags, and
  recurring merchants, and an UPDATE of `budget_targets` when the 50/30/20
  default does not fit. A tracked `supabase/seed.personal.example.sql` shows
  the format with placeholder values so a fork can build its own overlay.

Nothing in a tracked file may name a personal account, income source,
funding source, tag, or merchant.

## Extraction payload

`ingestions.extraction` holds the LLM's structured output. Item amounts
include proportionally allocated tax, so they always sum to the transaction
amount:

```json
{
  "type": "expense",
  "amount": "27.60",
  "currency": "CAD",
  "date": "2026-08-08",
  "date_source": "stated",
  "description": "McDonald's lunch",
  "merchant": "McDonald's",
  "venue": "Fast Food",
  "channel": null,
  "tags": ["Social"],
  "funded_by": "self",
  "is_recurring": false,
  "income_source": null,
  "from_account": null,
  "to_account": null,
  "items": [
    { "description": "Burger combo", "amount": "19.55",
      "category": "Food and drink", "subcategory": "Takeout / Quick Service",
      "item_type": "Meals & Prepared Food", "tags": [], "note": null,
      "bucket": "wants", "bucket_why": "takeout is discretionary" },
    { "description": "Coke", "amount": "8.05",
      "category": "Food and drink", "subcategory": "Takeout / Quick Service",
      "item_type": "Non-Alcoholic Beverages", "tags": [], "note": null,
      "bucket": "wants", "bucket_why": "soft drink" }
  ],
  "confidence": 0.91,
  "usage": {
    "extractor": { "input": 1200, "output": 180 }
  },
  "meta": {
    "model": "gemini-3.6-flash",
    "extractor_sha256": "…64 hex…",
    "taxonomy_sha256": "…64 hex…",
    "rules_sha256": "…64 hex…"
  }
}
```

`income_source` is required when `type` is `income`. A `transfer` names
`from_account`, `to_account`, or both, never the same account twice; the
side left null is chequing, so "took 200 out of savings" is `from_account`
only. `from_account` is null on income and expense, and rows extracted
before it existed have none (read as null). `funded_by` is required when `type` is `expense` and must be
null on income and transfer. The extraction call sets each line's `bucket`
and `bucket_why`; on income and transfer lines the bucket is ignored. The header's `tags` are
context for the whole transaction; a line's `tags` are context for that line
only, and rows extracted before line tags have none (read as `[]`). Notes
split the same way: the header's `notes` is the owner's reason about the
whole purchase, a line's `note` a reason about that line only, and rows
extracted before line notes have none (read as null). `date_source`
is `stated` (user, caption, or receipt), `today_default` (text with no date),
`missing` (photo with no date — Confirm omitted), or `fix` (owner typed a
date after Fix date).

`correction_update_id` (number, optional) is the Telegram update id of the
last correction applied by reply in the purchase's topic; a resend of that
update, or of an older one, is not applied again. It is only ever written by
a correction by reply, and it is never sent to Gemini (`extractionForPatch`
lists the fields it sends).

Low confidence is stored on the payload for later Edit buttons. Phase 3a
still only offers Confirm / Discard; failed mechanical checks omit Confirm.

`meta` identifies what the model saw: pin name, plus sha256 of the static
extractor instructions (today's calendar date is a placeholder so the hash
does not rotate daily), the live taxonomy blob, and the rules string actually
sent in the same prompt. Rows from before 2026-10-28, when buckets took a
second call, also carry `bucket_sha256`, `bucket_model`, and `usage.bucket`.
An Edit sends each line's stored `bucket` and `bucket_why` back with the
correction, and keeps them unless the correction changes that line. This is not an
accuracy label. A Phase 4 mart can group token cost (and later Edit diffs)
by these hashes. Do not use a manual prompt-version string — it will not
bump when SSM rules change.

## Invariants

- Money is `numeric(12,2)`. Never float.
- A row in `transactions` exists only because a human pressed Confirm on the
  corresponding `ingestions` row.
- Every `expense` transaction has at least one `transaction_items` row, and
  the line amounts sum to `transactions.amount` (tax allocated
  proportionally at extraction). Income and transfer transactions have no
  lines. Enforced by application logic and dbt tests, not triggers.
- `funding_source_id` is set on expenses and null on income and transfer
  (check constraints).
- A transfer has `from_account_id`, `to_account_id`, or both, and they differ;
  null on either side means chequing. `from_account_id` is null on income and
  expense (check constraints).
- A `debt` account (a car loan, say) only receives transfers: it is never a
  transfer's `from_account_id` and never an income source's
  `deposit_account_id` (dbt test `debt_account_only_receives_transfers`). It
  has no balance; an extra payment on the loan is a transfer into it.
- An opening balance is at most one row per account (`account_id` PK),
  with `as_of` and `amount numeric(12,2)` (migration 0022). The owner
  enters values in the database, never in this repo. `fct_account_month`
  computes a balance only for a savings account that has a row; an
  investment account is contributed-since-tracking, and a debt account
  still has no balance.
- An item's `item_type_id`, when set, must belong to the same category as
  its `subcategory_id` (dbt test).
- `(ingestions.telegram_update_id, event_index)` is UNIQUE. One Telegram
  update yields one row per ledger event, inserted in one transaction that
  takes a per-update advisory lock and skips the update if any row for it
  already exists, so a webhook retry inserts nothing. The composite unique
  is the backstop.
- A line's effective tags are its `transaction_item_tags` plus its
  transaction's `transaction_tags`. A line tag never repeats a header tag,
  and a tag on every line of an expense is stored once, on the header
  (application logic: `normalizeTaxonomyNames`).
- A line note never repeats the header note, and one note on every line of
  an expense is stored once, on the header, when the header has none
  (application logic: `normalizeTaxonomyNames`).
- A transaction belongs to at most one recurring series (one FK column), and
  only to a series of its own kind: the composite FK `(recurring_series_id,
  type) → recurring_series (id, kind)` refuses a salary in an expense series
  (dbt test `recurring_link_matches_series_kind`).
- Linking a transaction sets `is_recurring`, unlinking clears it, and
  deleting a series unlinks its transactions (trigger). `is_recurring` is
  true exactly when `recurring_series_id` is set (CHECK, migration 0020; dbt
  test `recurring_flag_matches_series`): an unlinked row flagged recurring
  is refused.
- A transaction is never both linked to and excluded from the same series
  (application logic, dbt test `recurring_link_not_excluded`).
- Pauses of one series never overlap (exclusion constraint, dbt test
  `recurring_pauses_do_not_overlap`).
- At most one digest run per Toronto day and chat (primary key), and a run
  has a `message_id` exactly when it was sent (check constraint). A run
  stuck at `claimed` (the send's outcome is unknown) is never claimed again:
  the digest is sent at most once a day.
- A not-a-duplicate acknowledgement names two different transactions, the
  smaller id first, once per pair (check constraint, primary key), and goes
  when either transaction is deleted (cascade).
- A correction changes a saved transaction only when a human presses Confirm
  on its `transaction_corrections` row, and that Confirm writes only that
  transaction, with the same id. Merchant review is the other writer: it
  sets `merchant_id` on a transaction that has none (`/addmerchant`'s
  auto-link and the mention review's Link selected). At most one correction per
  transaction is pending (partial unique index).
- Migrations are never edited after merge; correct forward with a new one.
