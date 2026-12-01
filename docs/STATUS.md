# Status

Living state of the project. Read this first; update it whenever work lands.

**Last updated:** 2026-12-01
**Current phase:** Phase 5 (Grafana) under way: D (This month) merged as #137 and applied 2026-11-09; feedback round 1 merged as #140 and applied 2026-11-10; round 2 (income in money, Trends dashboard, no time picker) merged as #141 and applied 2026-11-10; round 3 (unallocated cash, shorter tooltips, Trends grown to three panels) merged as #143 and applied 2026-11-10; round 4 (leaner cards, Trends at six panels) merged as #145 and applied 2026-11-10, waiting for the owner's look; the nightly now builds models on one thread (deadlock fix, DECISIONS 2026-11-15); round 5 (one income-and-buckets chart, per-bucket category tables, Ledger v1 with click-through) merged as #151 (`249efd3`) and applied 2026-11-15; round 6 (denser layouts, recurring, merchants, largest purchases, Ledger period) merged as #157 (`69d41fa`) and applied 2026-11-15; round 7 (design review fixes, weekday and pay-cycle views, recurring commitments, fuller Ledger; the Review dashboard is dropped) merged as #159 (`f6d49a6`) and applied 2026-11-16; round 8 (income line joined again, merchant and venue kept apart, Ledger periods and category table, plus three new dashboards: Tags and merchants, Income and financial future, Reliance on others) merged as #161, #162, #165, #166 (migration 0024, pushed, `dbt-nightly` dispatched and green), #167 and #168 (`6728598`) and applied 2026-11-16, waiting for the owner's look. **Owner step:** mark the support source in the database (`update income_sources set is_support = true where name = ...`); until then Reliance on others shows support as zero. **Next:** the owner's feedback on round 8. "Needs attention" is on hold until the owner rules (the recommendation is not to build it): on 2026-11-16 it would have listed nothing (nightly ledger health: no warnings, no future-dated entries), and of the 35 pairs the duplicate test first raised one was a real duplicate; the nightly ledger-health issue already covers it

## Phase progress

- [x] Planning: architecture, roadmap, and agent context written (2026-07-12)
- [x] Phase 0 — Repo on GitHub, accounts created, MIT license, README (2026-08-10)
- [x] Phase 1 — Supabase project, schema migrations, Notion history import (2026-08-13)
- [x] Taxonomy tweak — Hygiene + Beauty → Personal care (Health and wellness); buckets untouched (2026-08-13)
- [x] Phase 2 — Telegram bot walking skeleton (text only, no LLM) (2026-08-17)
- [x] Phase 3 — Gemini extraction (text → photo → voice) — **3a + 3b + 3c phone-tested; funding source applied; Edit phone-tested; context notes phone-tested; multi-event accepted by the Phase 3.6 journeys** (2026-10-28; S3 key prefix landed 2026-10-29)
- [x] Phase 3.6 — Regression test suite — **accepted 2026-10-29: deliberate-break PR #48 blocked (unit + inventory failed, BLOCKED), clean PRs #46/#47 green, smoke step green on deploy run 40803017809, `main` protected** (2026-10-29)
- [x] Phase 3.5 — Ingestion follow-ons — **accepted 2026-10-29 by the journey tests (no phone test): 25 of 25 passed in `line-tags`, `duplicates` and `merchants`; see Next concrete step** (2026-10-29)
- [x] Phase 4 — dbt semantic layer + MetricFlow — **accepted 2026-10-30: `dbt build`, the hand-written-SQL reconciliation and `mf query` vs the marts green in CI on the fixture (#72-#78) and on production in `dbt-nightly` run 41157900716 (87 of 87 nodes, 14 metrics, 5 months); real-month hand verification deferred** (2026-10-30)
- [x] Phase 4.5 — Proactive nudges (recurring series, daily digest, merchant recommendations) — **accepted 2026-11-07: the `recurring-digest`, `recurring-card` and `recurring-backfill` journeys passed 45 of 45 (3 files) against a throwaway Postgres, CI on `main` green for #115 (run 42443193526), and the production `nudge_runs` log holds 6 rows, all `sent`, 2026-11-02 to 2026-11-07; no phone test** (2026-11-07)
- [ ] Phase 5 — Grafana dashboards — **PR A merged as #119; PR B (marts as live views) merged as #128 (`563a311`); A2 `fct_ledger_entry` merged as #129 (`d9772f7`); A3 `fct_month_rolling` merged as #130 (`9d7a297`); A4 opening balances + `fct_account_month` merged as #131 (`772f6e2`); production `dbt-nightly` green after A4 (run 42544504594). C (Grafana folder + `finflow-marts` datasource) merged as #132 (`c3f8906`), applied 2026-11-08, Save & test green with `verify-full`; golden fold (#134) merged; D This month on `feat/grafana-this-month` (not merged, not applied), then E/F/reliance/G**
- [ ] Phase 6 — Claude analytics agent (subagents + Postgres MCP)
- [ ] Phase 7 — Open-source polish

**Migration 0023** (`finflow_analyst` `jit = off`) was pushed to production on
2026-11-09 (dry-run first); a dispatched `dbt-nightly` (run 42566935104)
passed `analyst_jit_off` against production.

## What exists right now

Phase 0 complete: public GitHub repo, MIT `LICENSE`, root `README.md`, accounts
(AWS, Supabase, Grafana Cloud, Google AI Studio, Telegram bot) with secrets in
a password manager, AWS hygiene (`ca-central-1`, non-root admin), and `infra/`
with pinned providers plus a `$1/month` budget filtered to `Project=finflow`.

Phase 1 complete (2026-08-13): data model v2 — header/lines schema with
item-level classification, taxonomy v2 in [TAXONOMY.md](TAXONOMY.md),
public-template/personal-overlay seed split (see DECISIONS.md 2026-08-13
entries). Git history rewritten and force-pushed to remove personal
references. Supabase project provisioned via Terraform (`ca-central-1`),
database password rotated out of band. Migrations 0001–0004 (schema, generic
taxonomy seed, read-only role, accounts.kind check) applied via
`supabase db push`. Personal seed overlay and the Notion import applied
through the pooler: the history import (a few hundred transactions, mostly
expenses). Production checks pass: counts match the rehearsed
reconciliation, zero expenses without lines, zero line-sum mismatches. Owner
spot-checked 10 random production rows against Notion — all matched.
Read-only role password set out of band. The import tooling remains
untracked (`scripts/import/`, gitignored).

Taxonomy merge (2026-08-13, migration 0005): Hygiene and Beauty collapsed into
**Personal care** under Health and wellness. `transaction_items.bucket` left
unchanged. Contract updated in [TAXONOMY.md](TAXONOMY.md); personal bucket
guide updated in untracked `docs/BUCKET_RULES.local.md`. Notion not yet
updated.

Phase 2 complete (2026-08-17): `finflow-ingest` Lambda + Function URL in
`ca-central-1`; SSM shells for bot token, webhook secret, chat allowlist, and
pooler DB URL (values out of band); GitHub OIDC deploy role + Actions workflow
(`Deploy ingest Lambda` on push to `main`). Ingest handler: text quick-log
regex → `ingestions` pending → Telegram Confirm/Discard; Confirm writes
`transactions` + one `transaction_items` line (Phase 2 placeholder: Other
personal / wants). Webhook registered; phone smoke test passed (2026-08-17:
`12.50 lunch chipotle` confirmed in Postgres). OIDC trust policy updated for
GitHub immutable repo-id `sub` claims (DECISIONS.md 2026-08-17).

Phase 3a complete (2026-08-17): all text through Gemini `gemini-3.6-flash`
(free); extractor then bucket specialist; full preview + cents/taxonomy
checks; Confirm writes classified lines. SSM: `/finflow/gemini/api-key`,
`/finflow/bucket-rules` (Advanced). Phone smoke test: `12.50 lunch chipotle`
→ Takeout / Quick Service / wants (not Other personal); Chipotle not in
merchant lookup so `merchant_id` null as designed. Merged as #5;
`Deploy ingest Lambda` on `main` passed (run 32088245837), so Actions owns
the zip.

Date HITL (2026-08-18, #7): text with no date → today + warning; Fix date →
`awaiting_date`; next text is the date (or “still waiting” if it is not a
date). Phone-tested: default-today Chipotle, Fix date → yesterday wrote
`occurred_on` 2026-08-17, `12.50 coffee` while waiting did not create a
transaction. Extraction `meta` hashes stored per row. Migration 0006
applied.

S3 receipts bucket applied (2026-08-20, #9): `finflow-receipts-<account_id>`
in `ca-central-1`, Block Public Access, SSE-S3, Glacier IR at 1 year, ingest
role `s3:PutObject` only.

Receipt photos merged as #10 (2026-08-27): camera/gallery `message.photo`
only. Largest size → Telegram `getFile` → Gemini vision (image + caption)
→ photo date policy → UUID → S3 `{id}.jpg`/`.png` → `ingestions` with
`source=photo` and `media_path`. Lambda timeout 60s; env
`RECEIPTS_BUCKET`. `Deploy ingest Lambda` on `main` passed (run
33138236837). Dateless receipts persist without Confirm (Fix date /
Discard stay). A photo while `awaiting_date` is still waiting, not a new
expense.

Voice notes (3c, #14): `message.voice` only (not `message.audio` or
document). Caption goes to Gemini with the audio. Date policy matches
text: missing date defaults to today with a warning; Confirm stays.
After checks, UUID → S3 `{id}.ogg` → `ingestions` `source=voice`.
A voice note while `awaiting_date` is still waiting.

Phone-tested 2026-08-29: one-header voice → Confirm wrote the ledger
row; `ingestions` `source=voice`, `status=confirmed`, `media_path` =
`{id}.ogg`, `transaction_id` set; that object is in the receipts
bucket. Dateless voice showed the today warning with Confirm still
offered. A voice note after Fix date was still waiting, not a new
expense.

Expense-only `funding_source_id` (#17, applied 2026-08-30): nullable;
CHECK expense ⇒ not null, income/transfer ⇒ null. Migration 0007
applied after `Deploy ingest Lambda`; existing income/transfer rows
backfilled to `NULL`. Confirm writes `NULL` for income/transfer.
Preview shows Funded by only on expenses. Gemini `funded_by` is
nullable; #18 defaults an omitted expense funder to `self`.
Phone-tested: expense preview `Funded by: self` and Confirm writes a
funding source; income and transfer previews omit Funded by and
Confirm writes `funding_source_id` NULL. CHECKs and backfill counts
match in production.

Edit HITL (merged as #19, 2026-09-08): Confirm card gains **Edit**
(`e:<uuid>`). Confirm / Discard on the first row, Fix date / Edit on
the second. Dateless photos still omit Confirm; Edit stays. Edit sets
`ingestions.status` to `awaiting_edit` (migration 0008, applied). Next
text is a freeform correction; Gemini patches the stored extraction
(no photo/voice re-download) then the bucket specialist. Checks fail
→ stay waiting. Checks pass → `pending` and a new preview. A photo
while waiting is still waiting; a voice note while waiting for a
correction is transcribed and applied as that correction (#169, one
extra Gemini call; while waiting for a date it is still refused). Discard works from
`awaiting_edit`. One outstanding wait at a time (`awaiting_date` or
`awaiting_edit`). Phone-tested 2026-09-08: amount, category, and a
photo while still waiting all held.

Scope set 2026-10-12 (DECISIONS.md): context notes and multi-event
close Phase 3; new Phases 3.5 and 4.5; Telegram albums parked. The
deploy workflow now also runs tests + bundle on PRs (AWS steps
push-only). A personal name in a test fixture was replaced.

Context notes (merged as #23, deployed 2026-10-12): Gemini extracts `notes`, the owner's
reason or circumstance in their words (translated to English), from
the message, caption, or voice and never from receipt text. The card
shows `Note: …` under the description; Confirm writes
`transactions.notes` (column since 0001, no migration). Edit can
change it. Rows extracted before notes write NULL. First `db.ts`
test (pg mock on the transactions insert). Phone-tested 2026-10-12:
text with a reason and voice saved the owner's words; text and a
receipt without a reason saved NULL (no note invented from receipt
text); a caption reason became the note; a note added through Edit
was saved. Notes were verbatim, typos included, until #27.

Gemini overload (2026-10-12): every logged error since 2026-09-30
(8 in ~28 interactions) was `Gemini HTTP 503` "high demand" from
`gemini-3.6-flash`; one attempt meant one 503 reached the owner as
"Couldn't read that receipt". `generateJson` now retries 500/503/504
twice (2s, 5s) and logs `Gemini HTTP <status>; retry <n>`; 429 and
other 4xx are not retried. If a 5xx still survives, the reply says
Gemini is overloaded instead of blaming the input (merged as #24).
The first receipt after that deploy still failed: three 3.6 attempts
over ~15s, all 503. A probe of five models showed 3.7/3.8 slow or
overloaded and `gemini-3.5-flash` fast and available, so retries now
move to the fallback: 3.6, then 3.5 after 2s and 5s. `meta.model`
records the model that answered the extraction; `meta.bucket_model`
the bucket step's. Log line: `Gemini HTTP <status> on <model>; retry
<n> on <model>`. DECISIONS.md 2026-10-12. Merged as #25.

The next two receipts after #25 still failed: 3.5 was shedding too.
Replaying the bot's real 153 KB receipt request showed both Flash
models returning 503 (and 3.5 a 429) while tiny text requests passed,
and `gemini-3.5-flash-lite` returning correct totals in ~1.7s with
wobbly categories. Third attempt is now Lite; 429 moves to the next
model (quota is per model). Cards Lite produced show "! read by a
lighter model while Gemini was busy — check categories and buckets".
Owner decision: if receipts still fail after this, move ingestion to
the paid tier. Merged as #26; the receipt that had failed went
through after deploy.

PDF/document remain later. New media lands at
`{source}/{yyyy-mm}/{id}.{ext}` (see the S3 key note below); older
objects keep flat `{id}.{ext}` keys.

First photo after merge failed with no Telegram reply: the Supabase
project was `INACTIVE` (paused). Pooler error
`tenant/user postgres.<ref> not found` at `findAwaitingIngestion`;
the handler returns 500 without sending a message. After restore, a
dated grocery receipt photo extracted with correct totals, taxonomy,
and buckets. Confirm (2026-08-28) wrote the `transactions` header and
`transaction_items` lines. `ingestions` `source=photo`,
`status=confirmed`, `media_path` = `{id}.jpg`; that object is in the
receipts bucket. Merchant was not in lookup (`merchant_id` null).
Receipt department labels are not stored.

English item descriptions merged as #12: header and line names are
ordinary English; brand names stay. The confirmed photo used that
prompt (an earlier discarded send had kept the receipt language).

Dateless-receipt persist (no Confirm) is not yet phone-tested.

Multi-event (2026-10-12, branch `feat/multi-event`; migration 0009
applied and verified): one text, photo, or voice message can become
several purchases, each its own `ingestions` row and card labelled
"(i of n)", confirmed independently; no "Confirm all". Split by place;
the same or no place stays one expense with lines; income and
transfers are always separate. Gemini returns `{events}` (split rule in
the text, photo, and voice prompts only); one bucket call covers all
lines; usage is stored on the first saved event. `event_index` default
0, unique `(telegram_update_id, event_index)`; the existing rows are
event 0. A per-update advisory lock stops a retry from saving a second
set (DECISIONS.md 2026-10-12). Only one card waits for a date or
correction at a time: Fix date or Edit on another card gets "Finish the
waiting card first." A card send that fails after the rows are saved is
logged and the other cards still go out, with no false "Couldn't
parse" reply.

Regression suite (Phase 3.6, 2026-10-28; DECISIONS.md): `lambda/tests/`
splits into a `unit` vitest project (mocks, no database) and an
`integration` project that recreates a `finflow_test` database on a
local `postgres:17`, applies every migration plus
`seed.personal.example.sql`, and runs every `db.ts` path against real
SQL, including two connections racing on one update. The harness
refuses any host but `localhost`. `.github/workflows/ci.yml` runs both
on every PR; the deploy workflow runs only on main.

Journeys (`lambda/tests/journeys/`) run the real handler against that
database. MSW fakes Telegram and Gemini, and any other outbound request
fails the test. `aws-sdk-client-mock` fakes S3, and a `chat` driver sends
messages and taps buttons the way the owner does. Gemini's answers come
from `lambda/tests/golden/*.json`; recorded lines without a bucket parse
as `wants`. The journeys cover every row of the retired phone-test table plus
everyday logging, Edit, owner-only access and failures.

Live eval (`lambda/eval/`, `npm run eval`): every golden case goes through
the production `extractFromText` / `extractFromPhoto` / `extractFromVoice`
/ `patchExtraction` with the taxonomy loaded from the throwaway database,
no bucket rules (the bot's no-rules fallback) unless the case names a
ruleset, and the eval's own key.
Gemini's first answer is checked against the case's `expect`; a miss gets
one retry. Requests start at least 13 s apart, and each response logs its
model and status (a 429 also its `quotaId` and `retryDelay`). When every
model answers 5xx or a per-minute 429 the run waits 2 minutes and tries
again, for at most 20 minutes per run. A per-day 429 takes that model out
of the run and production's chain moves on; the run fails at once only
when every model is out for the day. The job summary tables each case's
answering model.
`--record` rewrites a golden's
`recorded` only when the live answer satisfies `expect`. The CI `eval` job
always reports: with no change to a path in `RELEVANT`
(`lambda/eval/harness.ts`: source, goldens, eval, migrations, example
seed, the integration DB setup, `lambda/package*.json`, `ci.yml`)
since the base commit it passes without calling Gemini; otherwise a
missing secret fails it with one line. Golden media are synthetic: SVG
receipts rendered with `rsvg-convert`, and a macOS `say` clip encoded as
Opus by `afconvert` and wrapped in Ogg by `caf2ogg.py`.

One Gemini request per message (2026-10-28; DECISIONS.md): the
extractor now sets each line's `bucket_why` and `bucket` itself, with
the owner's SSM rules (or the no-rules fallback) after the taxonomy in
its system instruction. The item schema's `propertyOrdering` puts the
reason after the category and the label last. A text, photo, voice or
multi-event message is 1 request instead of 2, and an Edit is 1 instead
of 2. An Edit sends each line's stored bucket and reason back and keeps
them unless the correction changes that line, so "that one is a need"
now works. `meta` drops `bucket_sha256` / `bucket_model` and `usage`
drops `bucket`; older rows keep them. A full eval run is 13 requests,
down from 25. With no rules, the default_bucket hints now reach the
model; before, the bucket call was told to use hints it never got.

Enforcement (Phase 3.6 PR 4, 2026-10-28; DECISIONS.md): `docs/TESTING.md`
maps every bot behaviour to the tests that guard it and
`scripts/check-inventory.mjs` fails a row with no test or a cited title
that does not exist. The `inventory` CI job runs that check and
`npm run test:coverage`, whose floor is lines 90, statements 90, branches
84, functions 98 (measured 90.63 / 90.63 / 84.98 / 98.68). The deploy
workflow now runs after a successful CI run on `main`. Journeys wait out no
real retry delay: `retryWait.sleep` in `gemini.ts` is the test seam.

Bucket rule-following is automated instead of phone-checked (2026-10-28;
DECISIONS.md). Four `rules-*` goldens run under
`lambda/tests/golden/bucket-rules.synthetic.md`, a fictional ruleset the
eval sends where production sends `config.bucketRules`. Each lists the
bucket every line must get: a rule overruling the Taxis and rideshares
wants hint, a receipt split between needs and wants, a bill no rule
covers (its needs hint applies), and an Edit that calls one receipt line
a need and keeps the other two. A journey replays that Edit through
Confirm. A full eval run is 18 requests when every case passes first
time; `golden.test.ts` fails if the cases would need more than 20.
Two prompt fixes came with them, after Flash-Lite failed `voice-note` and
retried `transfer` on `main`: each extractor prompt now says a named
business is the merchant even when it is not in the Merchants list, and
the bucket line no longer asks for lines on income and transfers.

Needs/wants accuracy check (2026-10-28; TESTING.md): `npm run
eval:buckets` replays a seeded sample of the Notion-imported expenses
(owner-set buckets) through `extractFromText` with the private rules and
prints agreement, per-category confusion, model mix and mismatches. Reads
through `finflow_readonly` only; local only, never in CI.

Notes are copy-edited (#27, 2026-10-28; DECISIONS.md). The `NOTES`
instruction now asks Gemini, in the same request, to fix spelling, typos,
punctuation and grammar and to join broken fragments with connectors,
keeping the owner's wording and adding no facts. `golden:text-with-note`
sends a typo-laden reason and checks the corrections are present, the typos
gone, and the note no longer than a copy-edit allows. The raw text, caption
and voice `file_id` stay in `ingestions.raw_payload` (voice audio in S3),
written with the extraction after Gemini answers, so the original of every
saved card is recoverable.

Eval budget (2026-10-28; DECISIONS.md, TESTING.md): the eval replays a
case whose exact Gemini request (hashed with the model chain, stored as
`request_sha256` in its golden) already passed, and calls Gemini only for
the rest. "Today" is pinned and an edit patches its base's recording, so a
full live run is 18 requests for 18 cases. CI writes live passes' request hashes into the
`goldens` artifact for the PR to commit. A nightly workflow at 06:07 UTC
runs every case live with the model chain rotated per case, reports each
429's `quotaValue`, and keeps one `eval-nightly` issue open while it fails.

`/pending` (#29; DECISIONS.md 2026-10-28): the owner sends `/pending`
and the bot lists a link to each open purchase's topic, oldest first,
resending only a card that has no topic of its own or never arrived (see
Telegram topics, Stage 1 below); with none it replies "No pending cards.".
It asks Gemini nothing and runs before the date/correction wait, so it
cannot be taken as a date or a correction. It is one entry of the command
table, and so in the command menu (below).

Acks name the purchase (#30; DECISIONS.md 2026-10-28, superseded
2026-11-25): the toast and the chat message for Confirm and Discard name the
purchase, `Saved: Merchant · $amount.` and `Discarded: Merchant · $amount.`,
so two cards of one message are told apart without a position. The earlier
"(k of n)" batch position is gone. "Already handled." names the purchase and
where it stands, plain `Already handled.` only for an unknown row. A single
card, and one resent by `/pending`, get the same wording.

Tax and tip (#31, #60; DECISIONS.md 2026-10-29, 2026-11-07): an expense's
header is the total paid, tax and any tip included, even a tip printed below
the total. Gemini reads each line's pre-tax price and taxable mark, plus each
printed tax and the tip. `lambda/src/tax-tip.ts` shares the taxes over the
taxed lines (every line when none is marked) and the tip over every line, by
price, in integer cents with largest remainder. There is no tax or tip line,
and a total that does not match fails the line-sum check. An Edit sends the
parts. A tip correction replaces the old tip, and the total follows the
recomputed lines unless the correction states one. Cards look the same.
Goldens `receipt-with-tip` (Quebec GST + QST diner) and `edit-tip` pin each
line's amount. `receipt-line-tag` reads a synthetic Quebec grocery receipt
whose `FP` code marks two lines taxed and leaves one zero-rated, and pins
each line's amount (2026-11-08). #121 (DECISIONS.md 2026-11-08): an Edit
recomputes an unchanged total only for a tip or price correction, and never
on a card stored before prices. Anything else keeps the stored total, so the
line-sum check shows an error card. A discount on the whole order (a coupon)
is read into its own `discounts` list and taken off every line by price
before the taxes and tip are shared, so such a receipt keeps Confirm; an
Edit treats a corrected discount like a tip correction (DECISIONS.md
2026-11-08). `golden:receipt-order-discount` reads a printed member
discount off a receipt photo and pins each line's amount; the `tax-tip`
journey replays it through Confirm. #89 (merged as #125, `2843d57`): TAXONOMY.md
rule 8 and the prompt say a machine cycle has no goods item type
(a laundromat washer cycle is Housing / Laundry, never Laundry Supply); the
new `laundromat-cycles` golden takes the 20th slot (20 of 20). #164
(`fix/service-fee-shared-across-items`, DECISIONS.md 2026-11-23): a service
fee, delivery fee or service charge is read into its own `fees` list (text,
photo, voice, Edit), never a line or part of the tip, and shared over every
line by price with the tax and tip. The card shows no fee line; each line's
amount holds its share. An Edit sends the fees back and a tip correction
leaves them alone. The cap was full, so `same-place-lines` became a two-dish
order with a service fee and a tip (still 20 of 20). #154
(`fix/merchant-whole-name-match`, DECISIONS.md 2026-11-24): a merchant matches
only as a whole name. Text, photo and voice use a listed spelling only for
that business and nothing more, so a longer business that starts with a listed
name is shown as named, warned "not in lookup" and saved with no merchant.
`merchants.aliases` (hand-seeded, whole names) now reach the `Merchants:` line
as `Name (also written: A; B)`, and Confirm, the "not in lookup" warning and
the frequent-merchant hint accept the name or one alias. No migration. Still
20 of 20 goldens: `two-stores` and `expense-and-income` were extended, judged
by a new `merchantIs` expectation.

Duplicate warning (Phase 3.5 PR 1; DECISIONS.md 2026-10-29): every saved
card (new message, `/pending`, Fix date, Edit) gets at most one `!` line
under Checks when it looks like an earlier copy: `Same photo as a card
from <day> (saved|still pending)` when the largest photo's
`file_unique_id` was sent before, else `Possible duplicate: CAD <amount>
on <date>, "<description>" (saved|still pending)`, with `(+n more)`, for
the same type and amount within 3 days (income also the same source)
among confirmed transactions and the chat's open cards. Expenses, income
and transfers are all covered. Confirm stays, nothing is stored, no
Gemini call, no migration. Watch how often it fires on daily identical
purchases (spec risk; the fix would be "same merchant when both have
one").

Merchant commands (Phase 3.5; DECISIONS.md 2026-10-29): `/merchants` lists
the visible ones sorted, with a hidden count, `/addmerchant Name` adds one,
`/delmerchant Name` deletes one. Each writes at once; the typed command is
the confirmation. Names match ignoring case; an add trims and collapses
spaces and refuses an empty, over-100-character or comma name (a comma would
split one merchant in the prompt's list). `/delmerchant` on a merchant that
saved transactions use hides it (`merchants.hidden_at`, migration 0010):
it stays on them, leaves the `Merchants:` line, and Confirm no longer links
it. `/addmerchant` on a hidden name unhides it. A new or unhidden merchant
is linked to every saved transaction with no merchant whose stored
extraction names it, and the reply gives the count; this is the backfill
path (a read-only report ranks candidate names, the owner adds the ones
worth it). Merchants are never created on Confirm. A merchant added at
12:00 is in the 12:01 Gemini request (`loadTaxonomy` reads the table on
every message) and a deleted or hidden one is not; no prompt text changed.
Commands run before the wait, from the allowlisted chat only, and never
reach Gemini.

Migration 0010 (`merchants.hidden_at`, nullable) was applied to production on
2026-10-29, before the hide-and-backfill PR (#61) merged.

Frequent-merchant hint (Phase 3.5; DECISIONS.md 2026-10-29): a saved card
whose merchant is in no `merchants` row (visible or hidden) while 3 or more
confirmed purchases name it gets one `💡 You've bought from X n times. Send
/addmerchant X to track it.` line, on every render (new message, `/pending`,
Fix date, Edit). Counts bot-era confirmed ingestions only (Notion imports have
no merchant names), with the link-on-add normalisation, excluding the card's
own message. Fail-open like the duplicate check; no Gemini call, prompt change
or migration.

Merchant matching fix (DECISIONS.md 2026-10-29): the merchant key now also
ignores apostrophe style (`’ ‘ ´` and backtick read as `'`), in one SQL
expression and its TypeScript twin. Link-on-add also links a transaction with
no ingestion (a Notion import) and no merchant when its whole description
equals the name, never part of it, and `/addmerchant` on a visible merchant
runs the link and replies `Already a merchant: X. Linked N past transactions.`
Owner action after deploy: re-run `/addmerchant` for the merchant whose
imported rows used a curly apostrophe. No migration, prompt or golden change.

Merchant evidence on add (DECISIONS.md 2026-10-29, two confidence tiers):
`/addmerchant X` (new, unhidden or existing) links at once every transaction
with no merchant whose extraction merchant, `ingestions.media_merchant` or
(Notion import) whole description is X by key, and says `Linked N past
transactions that name it exactly.` Then it offers, never links, the ones whose
message text, caption or description mentions X as a whole word: a review
message, 8 rows at a time, one toggle button per row (`☐ Sep 15 · 12.50 ·
"…words around it…"`), Link selected / Select all / Skip and More ›. Ticks live
in the message's keyboard (stateless); Link selected writes only ticked rows
still without a merchant. Migration 0011 adds `ingestions.media_merchant`; the
one-off `npm run backfill:media-merchant` fills it from the archived photos and
voice notes (a few rows qualified on 2026-10-29). It reads only a message's
sole saved row, and only if that row is event 0; it asks for every business
the media names and stores one only when exactly one is named (at most 100
characters), counting the rest as skipped. No extraction prompt or golden
change. Aliases are whole names seeded by hand and linked on Confirm since
#154. Since #179, `/addmerchant` matches by the same whole name or whole alias
as Confirm: a spelling that is another merchant's alias adds nothing and
replies `X is already an alias of Y.`; link-on-add and an unhide link every
row named by the name or an alias. The media backfill and the mention review
still match the name only. There is no command that adds an alias, so no
shared alias can enter through the bot; a hand-seeded shared one still
resolves by name, then lowest `id`, and only a trigger could forbid it in the
table (not added: no migration here).

Venue and channel (#163 PR 1, DECISIONS.md 2026-11-24, branch
`feat/purchase-channel`, not merged): venue is always the kind of place; a
new nullable channel records the app an order went through. Migration 0025
adds `channels` (DoorDash, Uber Eats, Instacart, Too Good To Go) and
`transactions.channel_id`, moves rows whose venue was an app to that
channel with no venue, and drops the apps from `venues`. Text, photo, voice
and Edit read the channel; the card shows `Channel: X` under the venue only
when set; Confirm saves it; an Edit sets or clears it. **Owner step:** push
migration 0025 (`supabase db push`, dry-run first) before merging; the
Lambda reads `channels` at once. PR 1 merged as #183 (migration 0025
applied). PR 2 merged as #184: `stg_transactions`,
`fct_transactions` and `fct_ledger_entry` carry `channel_name`, and the
ledger `counterparty` reads merchant · venue · channel (a missing part
omitted); the fixture sends "Late lunch" through DoorDash and
`fixture_ledger_entry_channel_expected` pins it. PR 3
(`feat/grafana-purchase-channel`, not merged; DECISIONS.md 2026-11-24,
"Channel on the dashboards"): Ledger gains a Channel filter (All, Bought
directly, each app), "Selection by channel" and a Channel column in Line
items; Tags and merchants gains a Channels section mirroring Merchants;
Trends gains "Spent through apps per month" (SEMANTIC_LAYER.md recipe
"Spend through apps"). This month, Income and Reliance are unchanged. The
fixture's August "Dinners out" now goes through Uber Eats. Rendered locally
on the fixture before the PR. **After merge:** `terraform plan` (expect 3
dashboards to change) and `apply`; no migration, no `dbt-nightly` needed.

Trends "Wants by days since pay" (`fix/days-since-pay-axis`, not merged): the x-axis read "$0".."$14" because the text field inherited the panel's `prefix:$` unit; a by-name override sets it to `none`, bars stay in dollars. Rendered locally on the fixture. **After merge:** `terraform apply` (Trends changes).

Classification examples (#153 #155 #156, PR #185, branch
`fix/classification-examples`, not merged; DECISIONS.md 2026-11-24): one
shared `KEPT_GOODS` instruction and TAXONOMY.md rule 10 say a thing you keep
is Shopping. Travel gear bought for a trip is Clothing and accessories (a
pouch) or Other shopping (a luggage tag, a small travel bottle), with the
Travel tag; themed merchandise you wear or carry is Clothing and
accessories, never Entertainment and activities; a streaming subscription
is Memberships. Goldens stay at 20: `rules-override`, `receipt-no-date`
(now a two-line merch receipt) and `rules-default-hint` were extended.

Diner venue (#188, branch `fix/diner-not-fast-food`, not merged; DECISIONS.md
2026-11-24): `VENUE` and TAXONOMY.md say a restaurant with table service (a
diner, a bistro) is not Fast Food. `receipt-with-tip` guards it; goldens
stay at 20, all re-hashed.

Line notes (#171, branch `feat/line-item-notes`, not merged; DECISIONS.md
2026-11-24, "A note about one line goes on that line"): a reason the owner
gives about one item is that line's note, not the transaction's. Migration
0026 adds nullable `transaction_items.note`. Text, photo, voice and Edit
return a nullable `note` per line; `canonicalNotes` moves a note on every
line to a header that has none and drops a line note equal to the header's.
The card prints a line's note indented under that line; Confirm writes it;
an Edit can move a note between the header and a line. `fct_transactions`
gains `item_note` (its own column, never joined into `notes`);
`fct_ledger_entry` keeps the header note. Goldens stay at 20:
`receipt-line-tag` now carries a purchase reason and a bananas reason.
**Owner step:** push migration 0026 (`supabase db push`, dry-run first)
before merging; Confirm writes the column at once. **Follow-up (grafana/,
not in this PR):** Ledger "Line items" shows `f.notes` as Note, and the
search box matches `f.notes` only; both should read `f.item_note` too.

Ledger line note (#171, branch `feat/ledger-line-note`): "Line items" Note was `coalesce(f.item_note, f.notes)` (now two columns, below) and the Search box matches `item_note` too.

Ledger venue filter and income note (branch `feat/ledger-venue-filter-income-note`): a Venue variable (All, No venue, each venue) filters every spend panel like Channel, and "Income and transfers" gains a Note column that Search also matches; "Line items" swaps Note for Item note (`item_note`) and Purchase note (`notes`), so a line found by its purchase note shows it.

Fuller note rewrite (#172, branch `feat/fuller-note-rewrite`, not merged;
DECISIONS.md 2026-11-24, "A note is rewritten until it is clear"): `NOTES`
now rewrites the transaction note and a line note until someone who did not
hear the message can tell what happened (fragments joined, what is ambiguous
or out of order rephrased), still sounding like what was said and adding
nothing. `text-with-note` now sends a garbled, out-of-order reason and
fails a note that keeps the unresolved "it" or the "I mean" aside, adds a
fact, or reads as a third-person report. Goldens stay at 20, all re-hashed.

Migration 0011 is applied to production. Owner/CoS actions, in order: merge
the PR (it auto-deploys code that reads the column), then from `lambda/`:
`RECEIPTS_BUCKET=finflow-receipts-$(aws sts get-caller-identity --query Account --output text) AWS_REGION=ca-central-1 npm run backfill:media-merchant -- --dry-run`,
check the proposed names, and run it again without `--dry-run`. Then re-run
`/addmerchant` for the merchants that matter to link and review.

Item-level tags (Phase 3.5; DECISIONS.md 2026-10-29): a caption or voice
note can tag one line ("the bananas were for Partner"). The card shows it
indented under that line (`  Tags: Partner`), and Confirm writes it to
`transaction_item_tags` (migration 0012) for that line only. Whole-message
context ("road trip snacks" → Travel) stays on the header's `Tags:` line and
`transaction_tags`, and a tag the model puts on every line is stored once
there; income and transfer tags are unchanged. An Edit sends each line's
tags back and can move one. All four prompts and the item schema changed,
so every golden re-ran live; new golden `receipt-line-tag` (19 of 20).
A line tag missing from the Tags list is dropped and the card warns
(`! tag "X" is not in lookup; "Bananas" will save without it`) with Confirm
still offered; an unknown event tag still fails checks. Confirm rolls back
on a tag it cannot find, and an old card repeating a header tag confirms.

Command menu (DECISIONS.md 2026-10-29): `src/commands.ts` is the one command
table. The handler's run table is typed against it, and the last step of the
deploy workflow registers it with `setMyCommands` (`npm run telegram:commands`;
token read from SSM and masked). A failed registration turns the deploy run
red; the code stays deployed.

Data API lockdown (security fix, DECISIONS.md 2026-10-30): every `public`
table had RLS off while Supabase's `anon` and `authenticated` held grants on
them, so the project's anon key could read the ledger through PostgREST.
Migration 0015 revokes everything those roles hold on `public` (tables,
sequences, routines, schema) and on `staging` and `marts`, and the default
privileges that would grant them new tables. Guarded by the dbt test
`data_api_roles_reach_nothing`, which the nightly runs on production.
**Pending:** CoS applies 0015 to production (`supabase db push`, dry-run
first) before the PR merges; owner turns the Data API off in the dashboard
as well (not required).

Recurring foundation (Phase 4.5 PR 1, DECISIONS.md 2026-10-30): migration
0016 adds `recurring_series` (name, kind, owner-confirmed cadence, match
keys), `transactions.recurring_series_id` with a composite FK on (series,
type) so a payment only joins a series of its own kind, a trigger that makes
`is_recurring` follow the link (an unlinked insert keeps its flag until 0017),
dated non-overlapping `recurring_pauses` (GiST exclusion, `btree_gist` in
schema `extensions`), `recurring_skips`, `recurring_exclusions` and
`recurring_dismissed`. The tables ship empty. dbt tests
`recurring_link_matches_series_kind`, `recurring_link_not_excluded` and
`recurring_pauses_do_not_overlap` run nightly; the fixture's recurring rows
are now linked to generic series. `lambda/src/recurring.ts` (pure, no I/O)
detects cadence from calendar slots (a month never logged is a missing
payment, not a cadence change), predicts windows and missed payments with
pauses and skips, computes the amount band, and matches descriptions as word
sets because the same bill is logged under drifting wording with no
merchant. No bot change yet: nothing calls the module.

Recurring menu (Phase 4.5 PR 2, DECISIONS.md 2026-10-31): `/recurring` lists
the series by kind with cadence, usual amount and next window (or how many
are not logged, or the pause), and every button edits that message in place.
A series' detail pauses it (from today or the first payment not logged;
until resumed, one or three months on, or a date the owner replies with),
resumes, renames (a reply to a prompt) and deletes it (asked first). ➕ Add
makes a series from a saved payment, suggesting the cadence its similar
payments show, and then opens the review of all history: candidates as
toggles (strong and previously flagged ticked, weak unticked) and an Apply
whose label states the counts, which links the ticked and excludes the rest
shown. The legacy-flag screen clears or makes series from rows flagged
recurring with no series, and Suggestions tracks or dismisses detector
proposals. Writes happen only on taps whose labels say what they write;
repeats write nothing. No Gemini call. Screens read the whole recurring book
per tap (`lambda/src/recurring-db.ts`) and derive everything in
`recurring.ts`.

Card links the series (Phase 4.5 PR 3, DECISIONS.md 2026-10-31): a card
that can be confirmed is matched against every series (no Gemini call,
fail-open). A strong match shows `Recurring: <series>` on the card, a note
line when the amount is outside the series' band, and a last row
`↻ <series> ✓`; Confirm links the payment. Tapping the row turns it into
`↻ not <series>` (keyboard only) and Confirm then saves the payment
excluded from that series. Confirm re-reads the series inside its
transaction, so a deleted or no-longer-fitting series saves the payment
unlinked and the reply says so. Fix date and Edit clear the old card's
buttons before asking, so its Confirm cannot save the corrected payment
linked to the series proposed for the old reading. Gemini's `is_recurring` guess is no longer
saved; with no match it shows as `Recurring: not tracked yet` and puts
`↻ Track as recurring` on the `Saved.` reply, which opens the add flow.

Debt account kind (financial-future PR A, DECISIONS.md 2026-10-31, branch
`feat/debt-account-kind`, in review): migration 0017 widens `accounts.kind`
to `savings | investment | debt`. An extra loan payment is a transfer from
chequing into a debt account (in `transfers`, `account_kind = debt`); the
minimum payment stays a `needs` expense line. The dbt test
`debt_account_only_receives_transfers` fails on a transfer from a debt
account or an income source depositing into one. The bot needed no change;
a journey with a neutral `Car loan` account proves it. Migration 0017 must
be applied before merge. It takes the number the Phase 4.5 backfill CHECK
had pencilled in, so that migration (and the docs and comments that call it
0017) moves to the next free number when it is written.

Financial-future metrics (PR C, DECISIONS.md 2026-10-31, branch
`feat/financial-future-metrics`, in review): the 50/30/20 monthly view in
the contract, `fct_monthly_summary`, MetricFlow and `check_metrics.py` (25
metrics). `spendable_income = income - savings_income`; `financial_future
= transfers - withdrawals` (money actually moved, so a loan's extra payment
counts and a withdrawal lowers it); `needs_pct`, `wants_pct`,
`financial_future_pct`, `unallocated_pct` as shares of `spendable_income`
(null when it is 0); `financial_future_target` and `financial_future_gap`
in dollars; the three `*_target_pct` from the new one-row `budget_targets`
table (migration 0018, seeded 50/30/20, overridden in the untracked seed
overlay). `financial_future_identity` holds `spendable_income = spend +
financial_future + unallocated_cash` every month, nightly on production too;
`fixture_financial_future_expected` checks the spec's worked example, a car
loan month, June's interest and withdrawal, and two null months by hand.
Migration 0018 must be applied before merge. No bot or Telegram change
(Phase 5 charts the mart).

Nightly fix for issue #99 (branch `fix/financial-future-empty-months`, in
review): MetricFlow left `financial_future_gap` and `financial_future_pct`
null in a month with no transfer and no withdrawal, and the gap null in a
month with no income but money moved, because a derived metric has no row
in a month where none of its inputs has one. The three metrics now coalesce
those inputs; the contract and the mart were right. The fixture gains
2026-03 (only a withdrawal), 2026-04 (only a transfer) and 2026-05
(income, interest and spend, nothing moved). No migration.

Phase 4.5 PR 5 (`feat/recurring-digest`, #105, merged 2026-11-02): the daily digest. At
09:00 Toronto `finflow-nudge` (`lambda/src/nudge.ts`, `npm run
bundle:nudge`) sends each allowlisted chat one HTML message: Due now, Coming
up (7 days), Not logged (10 shown, the rest in an expandable quote), the 🧹
review and 🔎 suggestion counts, and `⚠️ No digest on <day>` after a missed
day. Silent unless a payment turned not logged or a fixed expense's window
opened that day; a varying amount (interest) only says "log it when it
posts". Each chat's day is claimed in `nudge_runs` (migration 0019) before
the send: a duplicate or retry sends nothing, a send Telegram refused is
retried by the schedule (three attempts at most), one with no answer is not.
Its buttons arrive at the webhook: ⏭ Skip and ↩ Undo write or remove one
`recurring_skips` row and redraw the digest in place (found by chat and
message id); 🔍 Find lists unlinked look-alikes around that date as review
toggles, or says how to log it. The deploy workflow now also ships the nudge
code (`Update nudge function code`).

Duplicate warning sums parts (branch `fix/duplicate-sum-of-parts`, DECISIONS.md
2026-11-01): an expense card that no single entry matches also gets `! may
repeat 2 earlier entries around <date> that add up to this total` when 2 or 3
saved entries or open cards within 1 day add up to its amount exactly (nearest
12 tried). Warning only. Follow-up: offer to merge a receipt into earlier typed
entries: needs design.

Date sanity warning (branch `fix/card-date-sanity`, DECISIONS.md 2026-11-02):
a receipt read as day/month/year instead of year/month/day put a purchase in
2022 and the card said nothing. A saved card now adds `! date <date> is more
than a year ago: check it` (or `is in the future`, or `is before your oldest
saved entry (<date>): check it`). Warning only, no Gemini call, no migration.

Extraction prompt rules (branch `fix/extraction-venue-date-tax-rules`,
DECISIONS.md 2026-11-02): text, photo, voice and Edit prompts now say the
venue is null unless the place clearly is a listed one, and a receipt's 4-digit-
year date beats a 2-digit NN/NN/NN one (an NN/NN/NN alone is read within the
12 months before today). The 20-case golden cap holds: `receipt-with-tip` and
`two-stores` carry the new assertions. No migration. Not covered by a golden:
an NN/NN/NN date with no 4-digit one. Tax and tip moved to code in #118
(squash `c69a590`, deployed by run 42448444674; see Tax and tip above;
DECISIONS.md 2026-11-07). The 20 cases passed live and were recorded locally on
2026-11-07. Only `receipt-with-tip` and `edit-tip` take new answers. The
other 18 keep the recordings the journeys quote, with new hashes. No
migration. The model reading a receipt's taxable codes is covered by
`receipt-line-tag` since 2026-11-08.

## Telegram topics, Stage 1 (built 2026-11-25, not deployed)

Branch `feat/telegram-topics`; design in the untracked spec
`docs/superpowers/specs/2026-11-25-telegram-topics-card-redesign-design.md`,
Telegram facts and live checks in
`docs/superpowers/research/2026-11-24-telegram-card-ux.md` ("Live results
(Stage 1 build, 2026-11-25)"). DECISIONS.md has the 2026-11-25 entries.

What changes for the owner: each purchase gets its own topic, named
`Merchant · $amount`; a message with several purchases keeps its topic for the
first and opens a topic for each further one, linked back with a one-line
note. Confirm turns the card's buttons into one disabled `Saved` and renames
the topic `✅ Merchant · $amount` instead of posting a message. Discard deletes
the purchase's topic. Fix date and Edit wait only in the purchase's topic.
Replies to commands and failures stay in their topic, and a command or
no-purchase topic is deleted when its work is done (an hour after the last
message at most, tidied by the next invocation; no scheduler). `/pending`
links to each open purchase's topic.

Deploy order: push migration 0027 (`supabase db push`, dry-run first) before
the code merges; topic mode turns on in the last step of the deploy
(`Register bot command menu and topic mode`). Every topic call is best effort:
a refusal is logged and never blocks saving, the card or the reply.

Known ceiling: the album auto-topic race is unverified live. The handler does
no `media_group` handling, so two invocations of one album could both keep
the same thread.

Owner notes for the deploy:
- A card from before topics that is waiting for a date or an Edit takes the
  next main-view message as its answer, so a purchase sent then is not
  logged. Finish such cards before topic mode goes live, or tap Keep as is.
- Cards sent before the deploy have no stored card id, so `/pending` cannot
  take their buttons away and sends a second live card in the new topic. Tap
  either one; the other then answers `Already handled: …`.

Still open from the research: the maximum number of topics and deleting a
topic older than 48 hours (both unverified); a cross-topic quote is not
shown, so the link-back is a plain link.

Known limit: if the owner deletes a purchase topic by hand, Telegram
probably does not tell the bot. The row keeps its thread and card id, so
`/pending` lists a dead link and never resends the card; the purchase stays
`pending` and still counts as a duplicate-check match. A later stage could
clear the thread when a send fails with `message thread not found`.

Fix 2026-11-27 (branch `fix/tap-never-loops`): a tap whose answer Telegram
refuses ("query is too old") still finishes and returns 200, and a Confirm
whose save fails answers `Couldn't save this one — tap Confirm again, or
Edit/Discard.` with a 200 instead of a 500 that Telegram resent for minutes.
Only a lost database connection still 500s for Telegram's retry
(DECISIONS.md 2026-11-27).

Next: Stage 3 (a text in a purchase topic
becomes a correction; `findIngestionByThread` and `ingestions.card_message_id`
are already filled for every card sent after Stage 1).

## Telegram topics, Stage 2 (built 2026-11-28, not deployed)

Branch `feat/telegram-rich-card`; it deploys when the PR merges. No migration,
no infra, goldens unchanged at 20. DECISIONS.md has the 2026-11-27 reaction entry
and the 2026-11-28 rich-card entry;
Telegram facts and live results are in the untracked notes
`docs/superpowers/research/2026-11-24-telegram-card-ux.md` ("Live results
(Stage 2 build, 2026-11-27)") and
`docs/superpowers/research/2026-11-27-received-indicator-ux.md`.

What changes for the owner:
- A message the bot sends to Gemini (photo, voice, text purchase, Edit
  correction) gets 👀, then 👍 when anything was saved (its card normally
  out), or 😢 when nothing was, after the final failure reply. Best effort
  with a 2 s cap, cut to the Lambda's time left so the closing reaction never
  eats the reply margin; reactions do not notify, and offline only the latest
  one shows.
- Confirm is green, Discard red, and Edit comes before Fix date.
- A saved purchase's card is a rich message (Variant A table). The plain card
  goes out only if Telegram refuses it with a 4xx; a 5xx or no answer sends
  nothing more and `/pending` recovers the card. Plain cards from before keep
  working: taps edit only the keyboard.

Follow-up closed (2026-11-28): `nudge.ts` now marks a digest run failed only
on a 4xx; a 5xx is left `claimed` like no answer, so a retry never repeats a
digest that may have arrived (DECISIONS 2026-11-28, digest).

Fixed after Stage 2 (2026-11-28): a saved Edit correction whose corrected card
cannot be sent is logged and gets 👍, not "Couldn't apply that" and 😢;
`/pending` recovers the card (DECISIONS.md 2026-11-28, second entry).

Next: Stage 3 (corrections by reply), built below.

## Telegram topics, Stage 3 (built 2026-11-29, not deployed)

Branch `feat/telegram-corrections-by-reply`; the code deploys when the PR
merges. **Migration 0028** (`transaction_corrections`, a table for corrections to
a saved purchase) is not applied to production: the chief of staff runs
`supabase db push --dry-run`, then `supabase db push`, before merging, so it is
true once the PR is merged. No infra change and no dbt change. One golden
extended (`edit-tip`, re-recorded live, never hand-written); goldens stay at 20
cases. An opus-level code review is a merge gate, because this changes saved
data. DATA_MODEL.md, TESTING.md and DECISIONS.md carry the matching rows and
entries. Telegram facts for editing cards and reply targets are in the
untracked note `docs/superpowers/research/2026-11-24-telegram-card-ux.md`
(Stage 3 live results, Task 1) and the probe script
`docs/superpowers/research/tg-spike/stage3_live.py`.

What changes for the owner:
- A correction is a text or voice note written in the purchase's topic.
- An unsaved card is fixed in place: its values change on the same card, and a
  second correction that overtakes the first gets "That card changed while I was
  reading your message. Send the change again."
- A saved purchase is fixed through a correction card that shows what changed.
  It starts from the saved rows, so values changed after saving survive. Another
  reply builds on an open correction card only while the purchase is unchanged
  since that card; after a change elsewhere it starts from the saved rows again,
  so Confirm keeps that change. Confirm
  applies it in place (the transaction is locked before the correction); Discard
  keeps the saved purchase. A Confirm on a stale correction closes it. A change
  of kind is refused with a reply.
- A card inside its own topic has only Confirm and Discard (a card with no date
  shows only Discard until the date is written). No line on the card says to
  write there (card readability, below). The series toggle stays. Cards outside a
  topic keep today's keyboard, and the old `e:` and `f:` card buttons (and the
  waiting prompt's `k:`) still work.
- A date written alone in the topic fixes the date without calling Gemini and
  gets no reaction; a date inside a sentence goes to the patch.
- A text in a purchase topic is now always a correction, even one that reads
  like a new purchase; a photo is still a new purchase.
- Refusal replies are best effort and never fail the update.
- `/addmerchant` links a corrected purchase by its merchant as corrected, never
  by the name it was first read with.

Not yet checked: the live phone behaviour. Stage 3's own acceptance is the
journeys and unit tests on this branch; no roadmap phase acceptance check is
claimed here.

Next: the opus-level review, then the migration push and merge.

## Card readability (merged as #205 `087541b` and deployed 2026-11-30)

Merged as #205 (`087541b`) on 2026-11-30, after all five checks went green
(unit, integration, inventory, dbt, eval). Deploy ingest Lambda, Terraform and
CI succeeded on `087541b` the same day. **Migration 0029**
(`20261130000029_correction_changes_message.sql`, a column remembering a
correction's What's changing message) was applied to production before the merge:
the dry run listed only 0029, and afterwards the remote database was up to date.
No infra, dbt or golden change. **Not yet checked:** the new cards on the owner's
phone after deploy.

What changes for the owner:
- Bucket reasons leave the item rows. They sit in one collapsed "Why these
  buckets" block at the end of the card; one tap opens it. Plain-text fallback
  cards keep their reason lines.
- No card says "write here" any more (the line is gone, plain cards too).
- A correction to a saved purchase sends What's changing as its own table
  (Item | Field | Before | After), then the ordinary card of the corrected
  purchase, with no "Correcting the saved purchase" header. On Confirm or
  Discard the table is retitled; a stale correction is retitled "Not applied"
  and keeps its old rows.

Variants taken, from the 2026-11-30 test-bot live checks (untracked note
`docs/superpowers/research/2026-11-24-telegram-card-ux.md`, "Live results (card
readability, 2026-11-30)"): HINT = none (an input-field placeholder beside an
inline keyboard did not show on the phone); REASONS = collapsed block (Telegram
rich HTML has no footnote syntax); the table keeps its headers (a small
sideways scroll was judged acceptable). A retitle edit needs no `reply_markup`.

Checked live on the test bot, by script: a rich edit that carries `<details>` is accepted. No owner step is outstanding.

## Gemini deadline (2026-11-27, merged as #198 `32722da`; the tap fix as #199 `e3df2bb`)

Fix for the 2026-11-26 queue stall: each Gemini attempt aborts before the
Lambda's deadline, a hang fails over to Flash-Lite, and out of time the bot
sends the overload reply with a 200 so Telegram stops redelivering. The
Lambda timeout stays 60 s (DECISIONS.md 2026-11-27). No Terraform change.

## Dashboard dollar amounts with cents (merged as #208 `fbfe4f0` and applied 2026-12-01)

All six dashboards show every dollar amount with two decimals; percentages,
counts, day numbers and dates are unchanged (DECISIONS.md 2026-12-01). The 11
signed-text columns (Change, Spare, Without support) now read `+$567.25`.
`check_dashboards.py` fails a `prefix:$` field without decimals 2 and a dollar
text column without cents, and the `dbt` job proves both on broken copies.
Checked on the fixture: `make dashboards` clean, every dashboard rendered in a
local Grafana 13.3.1, counts and the `Day` axis still whole numbers.

Chart axis ticks read `$500.00`: Grafana has no axis-only decimals, and the
owner chose cents on the axes after seeing the render.

Merged as #208 (`fbfe4f0`) after all checks went green (unit, integration,
inventory, dbt, eval, terraform). `terraform plan` showed 0 to add, 6 to
change (the six dashboards), 0 to destroy; `apply` completed the same.
**Not yet checked:** the owner's look at the live dashboards.

## Next concrete step

Phase 4.5 is accepted (2026-11-07; check and output in Phase progress).
The backfill is done: June-October 2026 are complete months. PR 6 (#115)
merged with migration 0020 applied. Next, in order:

1. Deterministic tax/tip PR: merged as #118 (squash `c69a590`); `Deploy
   ingest Lambda` run 42448444674 succeeded. The receipt follow-up (a golden
   for the model reading taxable codes, and whole-order discounts) merged as
   #122 (`f39374e`); CI and the deploy on it passed. `make check` now runs the
   same checks as CI (#123, `8f42359`).
2. A not-a-duplicate acknowledgement for ledger-health: merged as #117
   (`2f7275f`); migration 0021 is applied to production (`supabase migration
   list --linked`, 2026-11-08). The owner acknowledged the pairs and #109 is
   closed.
3. Card redesign (#89 #92 #96 #97): #89 merged as #125 (`2843d57`); #96
   merged as #126 (`6fac862`). #92 and #97 wait until after the first
   dashboards. Golden cap stays 20. Branch `test/fold-deposit-golden`
   (not yet a PR): `transfer-withdrawal` now also sends a deposit and
   checks it (from chequing into an account), `transfer` is retired, and
   its slot holds `receipt-order-discount`, a receipt with a member
   discount on the whole order (20 of 20; DECISIONS.md 2026-11-08). Both
   were recorded live with `--record`, so their `request_sha256` is set.
4. Phase 5 (Grafana). PR A (planning marts) merged as #119 (`a2b5dc2`);
   PR B (marts as live views) merged as #128 (`563a311`); A2
   (`fct_ledger_entry`) merged as #129 (`d9772f7`); A3
   (`fct_month_rolling`) merged as #130 (`9d7a297`); A4 (opening
   balances + `fct_account_month`) merged as #131 (`772f6e2`);
   production `dbt-nightly` after A4 passed (run 42544504594).
   Migration 0022 is on production. Owner grilling 2026-11-08 locked
   Rev 11. **C is merged as #132 and applied** (`terraform apply`
   2026-11-08: 2 added, 0 changed, 0 destroyed). The stack allowed a
   service-account token (Admin role) and "Save & test" passed with
   `verify-full` (no fallback needed). The `finflow_analyst` password was
   reset first because the 2026-10 one was never stored. **D (This
   month) is built on `feat/grafana-this-month`** (see "This month
   dashboard" below); after merge the CoS runs `terraform plan` (expect 2
   to add: the dashboard and the organization preferences; 0 to change
   or destroy) and `apply`, then the owner opens This month once on
   desktop. Then E Ledger (it also wires This month's Ledger links),
   F Review, reliance, G Trends.
   ROADMAP Phase 5 rewrite waits for F. SEMANTIC_LAYER's August-partial
   note waits for F.

Planning marts (Phase 5 PR A, merged as #119;
SEMANTIC_LAYER.md "Planning marts", DECISIONS.md 2026-11-07, TESTING.md):
three dbt relations in `marts` for the dashboards and the Phase 6 agent, not
metrics (no MetricFlow change). As of PR B they are views like the other
marts. `fct_month_plan` plans each month in
dollars: a complete month from its actual `spendable_income`, the current
month from the greater of income so far and the mean of the up-to-3
complete months before it, so early-month shares of income so far never
reach a dashboard; it also carries `as_of_day`, `income_received_share` and
rolling 3-month shares of complete months. `fct_pace_day` gives each day's
month-to-date for needs, wants, variable needs, financial future and
spendable income against the usual curve of the baseline months (matched
by day of month, the last day to their last day). `fct_subcategory_month`
zero-fills every (bucket, subcategory) pair across months, with baseline
means, deltas and a few-lines flag. The fixture now pins Toronto's today to
2026-10-15 (`FINFLOW_TODAY`), so its October is a current month with a
baseline. Five invariant tests run nightly on production; three hand-worked
fixture tests pin the values. No migration.

Ledger listing mart (Phase 5 PR A2, merged as #129;
SEMANTIC_LAYER.md "Listing marts", DECISIONS.md 2026-11-08, TESTING.md):
`fct_ledger_entry`, one row per `transactions` header, a view like the
other marts. Counterparty, category summary, distinct subcategory paths,
bucket summary, needs/wants amounts and the union of tags are on the
header; nested line items stay on `fct_transactions`. `stg_transactions`
carries the linked series' name and cadence. Not a MetricFlow model. Two
invariant tests run nightly; the analyst grant scan and the CI login list
include the view. No migration.

Rolling-window mart (Phase 5 PR A3, merged as #130;
SEMANTIC_LAYER.md "Planning marts", DECISIONS.md 2026-11-08, TESTING.md):
`fct_month_rolling`, long format, one row per (month, N) for N in var
`window_months` (default 3, 6 and 12). Sums of spendable income, needs,
wants, financial future, unallocated cash, spend and income, plus the
four share ratios and `unspent_rate`; null unless the whole window is
complete. N = 3 equals `fct_month_plan.*_pct_3m`. A view like the other
marts. Not a MetricFlow model. Two invariant tests run nightly; two
fixture tests pin a hand-worked 3-month row and a null 12-month window.
The analyst grant scan and the CI login list include the view. No
migration.

Account-balance mart (Phase 5 PR A4, merged as #131;
SEMANTIC_LAYER.md "Account marts", DECISIONS.md 2026-11-08, TESTING.md):
migration 0022 adds
`account_opening_balances` (one row per account, `as_of`, amount). Owner
values stay out of the repo; a placeholder SQL snippet in TESTING.md is
run in the Supabase SQL editor. `fct_account_month`, one row per (month,
account), zero-filled: deposits, withdrawals, moves, savings income,
net flow, cumulative, and a savings `balance` (opening plus flows after
`as_of`). Investment is contributed-since-tracking (`balance` null);
debt has no balance. A view like the other marts. Not a MetricFlow
model. Five invariant tests run nightly; a fixture test pins a synthetic
savings opening. The analyst grant scan and the CI login list include
the view. Migration 0022 is on production. Owner opening values stay
out of git; the TESTING.md snippet in the SQL editor is still pending.

Grafana data source (Phase 5 PR C, #132, applied 2026-11-08; DECISIONS.md
2026-11-08): `infra/grafana.tf` adds the `FinFlow`
folder (uid `finflow`) and the `FinFlow marts` Postgres data source (uid
`finflow-marts`) as `finflow_analyst` through the session pooler, port
5432, `verify-full` against `supabase/prod-ca-2021.crt` sent as
certificate content. The provider reads `GRAFANA_URL` / `GRAFANA_AUTH`
from the environment. The password is not in Terraform; the owner enters
it in the Grafana UI and later applies leave it alone. New variable
`supabase_pooler_host` (gitignored tfvars). Every `terraform plan` now
needs `GRAFANA_URL`, `GRAFANA_AUTH` and `supabase_pooler_host` set. `terraform fmt -check` and
`terraform validate` pass; since PR D the non-required `Terraform`
workflow (`.github/workflows/terraform.yml`, outside CI so it cannot hold
back the deploy) and `make terraform-check` run them. "Save & test": green, `verify-full`.

This month dashboard (Phase 5 PR D, merged as #137 and applied 2026-11-09;
DECISIONS.md 2026-11-08; reshaped by the feedback round below): `grafana/dashboards/this-month.json`
(uid `finflow-month`) in the `FinFlow` folder, shipped by
`grafana_dashboard.this_month` and made Grafana's home by
`grafana_organization_preferences.finflow`. Six panels on `finflow-marts`
only: status line, wants left (+ per remaining day), bucket table, wants
and everyday-needs pace charts, wants by category. CI step `every Grafana
dashboard query runs as finflow_analyst on the fixture, and no dashboard
holds data or hosts` (`grafana/scripts/check_dashboards.py`, also `make
dashboards`) runs all 7 queries for each of the fixture's 8 months; a
second step proves it fails on a bad column, a TestData source, saved
query data, a Supabase or Grafana Cloud host and a project-ref-shaped
string. `grafana_organization_preferences` sets `timezone` explicitly;
each apply resets theme and week start to Grafana's defaults, so the CoS
reads the live preferences before the first apply. **Not verified:** how the panels render (no local Grafana);
the owner opens it once on desktop. Watch on that check: the status line
and wants-left titles (a text column titling each stat value), the
horizontal bar order (largest at the top), the gauge and status cells.
Known limit: the Ledger links wait for PR E. (The pace charts no longer
follow the time range: see round 2 below.)

This month, feedback round 1 (merged as #140, `94854f1`; `dbt-nightly`
dispatched and green; applied 2026-11-10, Grafana API showed 8 panels and
the `income_base` variable; DECISIONS.md 2026-11-10): the owner saw the dashboard
and asked for bucket shares of income against the 50/30/20 targets
instead of plan and pace. Eight panels now: status line, wants left, needs left,
"Buckets vs targets" (So far, % of income, Target, Status) with a new
`income_base` variable (expected income, or income received so far), the
two pace charts with the line red where it runs above the mean of the
previous 3 full months and a flat wants target, wants by category with a
like-for-like to-date mean (new `fct_subcategory_month.spend_to_date_avg_3m`,
guarded by `dbt:subcategory_to_date_matches_pace`) and one-off categories
left out, and "Buckets by month" (complete months, stacked shares plus an
income line). Checks run locally on the fixture: `dbt build` 208 of 208,
`check_dashboards.py` 128 queries. **Order after merge:** dispatch
`dbt-nightly` first (the category panel reads the new column), then
`terraform plan` (expect 1 to change, the dashboard) and `apply`. **Not
verified:** how the panels render; the owner looks after the apply. Still
open from the owner's feedback: clicking a category to see its entries
waits for the Ledger (PR E).

Next rounds (DECISIONS.md 2026-11-10, "Owner answers"): a "Needs
attention" panel on This month (needs a mart first), then E Ledger (line
items, six filters), F Review, G Trends (bucket shares by month over 3, 6
and 12 months; no balances).

Dashboards, feedback round 4 (merged as #145, `955eb55`; applied 2026-11-10;
DECISIONS.md 2026-11-10, "round 4"). This month: one "Income" card
(received, plus expected only while it is above what was received), card
bodies no longer repeat their titles. Trends, six panels: "Buckets by
month" (shares, axis follows the data, may pass 100%), "Income by month"
(the same bars in dollars, so bar height is the income), "Months in
numbers", "Average bucket shares", "Spending by category and month"
(matrix, `bucket` variable), "Biggest changes last month". No mart
changed. The plan showed 2 to change. Rendering **was checked** this round, on the fixture, in a local
Grafana container with headless Chrome screenshots (nothing tracked;
see DECISIONS for the recipe). Everything pending from that plan has
since shipped or been dropped (rounds 6 to 8; DECISIONS 2026-11-16).

Dashboards, feedback round 3 (merged as #143, `f96734a`; `dbt-nightly` dispatched and green; applied 2026-11-10;
DECISIONS.md 2026-11-10, "round 3"). This month: income is two stats
("Income received", "Expected income") so each has its own description,
a new "Unallocated cash" stat (`fct_monthly_summary.unallocated_cash`),
"Buckets vs targets" is full width so it does not scroll, and every panel
description is one or two short sentences. Trends: "Buckets by month"
has a fixed 0 to 100% axis, shows no 0% labels and includes this month
"(so far)"; "Income by month" is a line (time series, complete months);
new "Average bucket shares" table over 3, 6 and 12 full months
(`window_months` var now `[3, 6, 12]`). The plan showed 2 to change (the two dashboards). **Not verified:**
rendering.
Not possible in Grafana's bar chart: labels centred in their segments.

This month, feedback round 2 (merged as #141, `e95cf17`; applied 2026-11-10;
DECISIONS.md 2026-11-10, "round 2"): the owner liked round 1 and asked for
income in money, "Buckets by month" off this page, and one control for the
period. Now: an "Income" panel (income received; expected for the month
while the month is open); the two day charts are Trend panels with the day
of the month on x, so every panel follows the `month` dropdown and the
time picker is hidden; "Buckets by month" moved to a new **Trends**
dashboard (`finflow-trends`, `grafana_dashboard.trends`) as a stacked bar
chart with months as categories, with "Income by month" under it (bars:
the bar chart panel draws no line). The plan showed 1 to add (Trends) and 1 to change (This month); the
Grafana API then showed This month at 8 panels with two `trend` panels
and both dashboards with the time picker hidden. **Not verified:** how the Trend and
bar chart panels render.

Phase 4 is accepted (2026-10-30). Optional and deferred: hand-verify real
numbers for one complete month against the owner's records (on hold until
the owner names a complete month; until then the production run proves the
pipeline and the invariants, not the figures). The follow-ups listed below
stay.

Phase 4 record. The metric contract is in
[SEMANTIC_LAYER.md](SEMANTIC_LAYER.md) (2026-10-29; fourteen since 2026-10-30): metrics with
formulas, mart columns and edge cases, and DECISIONS.md records the owner's
rulings. PR-B (migration 0013, the `finflow_dbt` and `finflow_analyst` roles,
`staging` and `marts` schemas) merged as #73. Both role passwords are set in
production and the `FINFLOW_DBT_HOST`, `FINFLOW_DBT_USER` and
`FINFLOW_DBT_PASSWORD` GitHub Actions secrets exist.

Nightly dbt on production (PR-F, 2026-10-30; DECISIONS.md, TESTING.md "The
nightly dbt build"): `.github/workflows/dbt-nightly.yml` runs at 08:45 UTC
and on dispatch from `main` only, never on `pull_request`. As `finflow_dbt`
through the session pooler with verified TLS, it runs
`dbt build --exclude tag:fixture`, `mf validate-configs` and
`check_metrics.py`; its public log shows node names and statuses only, and
a failure, step timeout or cancel keeps one `dbt-nightly` issue open.
Without the secrets (forks) or off `main` it skips green. **First production
dispatch on `main` (run 41157900716, 2026-10-30): green** as `finflow_dbt`;
`dbt build --exclude tag:fixture` passed all 87 nodes (every invariant test
and the reconciliation test), `mf validate-configs` passed, and
`check_metrics.py` reported "mf query matches fct_monthly_summary: 14
metrics, 5 months". The public log held node names and statuses only, with
host, user and password masked.

Ledger health tests (branch `feat/ledger-health-tests`, 2026-11-02;
DECISIONS.md, TESTING.md): `occurred_on_within_ledger` fails a row dated
before the ledger start (dbt var, 2026-06-01) or after tomorrow;
`no_likely_duplicates` warns (and `recurring_flag_has_series` did until
PR 6 made it an error-level mirror of 0020's CHECK), and the
nightly lists their ids in the job summary and one `ledger-health` issue,
never failing on them. Green on the fixture in CI; **not yet run on
production**: the first nightly after merge must pass, which needs the
2022-dated row already re-dated.

Not-a-duplicate acknowledgements (branch `feat/ledger-health-acknowledge`,
2026-11-07; DECISIONS.md, TESTING.md "The nightly dbt build"): migration
0021 adds `duplicate_acknowledgements`, one row per unordered pair of
transaction ids, deleted with either transaction. `no_likely_duplicates`
leaves acknowledged pairs out. The owner adds one with a SQL snippet in
the Supabase SQL editor; there is no bot command, since the ledger-health
surface is a GitHub issue, not Telegram. A second warn test,
`likely_duplicates_reworded` (#114), lists pairs of one type and amount at
most a day apart whose descriptions differ, leaving out pairs under 3.00
whose rows were both imported, pairs in one series and acknowledged pairs.

Pre-run check of `finflow_dbt` (2026-10-30, `has_table_privilege` and
`has_schema_privilege` over `verify-ca` TLS with the tracked CA, no writes): SELECT on `public.transactions` true;
INSERT, UPDATE and DELETE on it false; CREATE on schema `public` false;
CREATE on `staging` and on `marts` true.

A branch dispatch skips the build, so the spec's
throwaway-branch proof of the issue path no longer applies: the issue
table and open/close logic were exercised locally with a stubbed `gh`, and
the first real failure on `main` is the live proof.

MetricFlow (PR-E, 2026-10-30; DECISIONS.md 2026-10-30): `fct_transactions`
is a MetricFlow semantic model and `dim_date` its time spine, in
`dbt/models/marts/_marts.yml`; all fourteen contract metrics are MetricFlow
metrics of the same name, none excluded (`unallocated_cash_cumulative` is a
cumulative metric). `dbt/scripts/check_metrics.py` fails unless the metric
names in SEMANTIC_LAYER.md and the semantic manifest are the same set and
`mf query` equals `fct_monthly_summary` for every metric and month. The
`dbt` job runs `mf validate-configs` and the check, and proves the check
bites (`spend` without its self-funded filter, a metric missing from the
contract). Pins: dbt-core 1.12.6, dbt-postgres 1.11.0, dbt-metricflow
0.15.0 (metricflow 0.213.0), installed together on Python 3.12.

The dbt docs site is not hosted; browse it locally with `dbt docs generate`
and `dbt docs serve` (TESTING.md, "Browse the dbt docs locally"; DECISIONS.md
2026-10-30).

dbt marts (PR-D, 2026-10-30): four tables in schema `marts`, rebuilt in full
every run: `dim_date`, `fct_transactions` (one row per ledger line, with
effective tags), `fct_category_month` and `fct_monthly_summary` (one column
per SEMANTIC_LAYER.md metric). PR B (#128) made every `marts` model a view,
queried live, with definitions still replaced nightly.
`monthly_summary_matches_hand_written_sql` recomputes every month from
`public` with the contract's reference SQL;
`fixture_sample_month_expected` pins the fixture's 2026-06 to hand-worked
values; `analyst_reads_every_mart` checks the analyst's grants after each
rebuild. The `dbt` job proves the reconciliation bites (a mart metric moved
by 0.01 fails it alone) and logs in as `finflow_analyst`. Contract change:
the month list runs to a later month if a row is dated in it (DECISIONS
2026-10-30). Ran green against production on 2026-10-30 (see nightly dbt above).
Every production month is partial until the owner says it
is complete (backfill under way); once one is, hand-verify its numbers
against the owner's records and record which months passed, no amounts.

dbt staging (PR-C, 2026-10-29): `dbt/` holds the dbt project (dbt-core
1.12.6, dbt-postgres 1.11.0, Python 3.12), three staging views in schema
`staging` (`stg_transactions`, `stg_transaction_items`, `stg_item_tags`)
and the ledger invariant tests, cited in TESTING.md as `dbt:<name>`. The CI
job `dbt` builds them as `finflow_dbt` on every PR against a synthetic
fixture, and proves that a line moved by 0.01 fails
`expense_lines_sum_to_header` and nothing else. `dbt` is now one of the
five required checks on `main`.

Withdrawals and income deposit accounts (PR 1 of 2, 2026-10-30;
DECISIONS.md 2026-10-30): the two known limits of `unallocated_cash`.
Migration 0014 adds `transactions.from_account_id` (null = chequing) and
`income_sources.deposit_account_id` (null = chequing), and replaces the
"transfer needs `to_account_id`" check with "a transfer names at least one
account, not the same one twice; only a transfer has `from_account_id`".
The bot extracts `from_account`: "took 200 out of <savings account>" gives a
card with `From account: <savings account>` / `To account: chequing`;
"moved 500 from <savings account> to Retirement account" names both; a deposit's card
is unchanged. The duplicate warning compares a transfer's two accounts. New
golden `transfer-withdrawal` (20 of 20). Order: apply migration 0014 to
production, put the owner's interest source's `deposit_account_id` in the
overlay, then merge (it auto-deploys code that writes the column).

Withdrawals in the contract and the marts (PR 2 of 2, 2026-10-30;
DECISIONS.md 2026-10-30): SEMANTIC_LAYER.md now has fourteen metrics.
Chequing is the null side of `from_account_id`, `to_account_id` and
`deposit_account_id`. New `savings_income` (income whose source lands in an
account) and `withdrawals` (account to chequing); `transfers` is chequing
to an account only; a move between two accounts is in no metric;
`unallocated_cash = income − savings_income − spend − transfers +
withdrawals` (its running sum follows); the residual rate (now `unspent_rate`) is unchanged.
`stg_transactions` and `fct_transactions` carry the from and deposit
accounts; `fct_monthly_summary` adds both columns.
(2026-10-31: the residual rate is renamed `unspent_rate` in the contract,
the mart, MetricFlow and `check_metrics.py`; formula unchanged; DECISIONS.md
2026-10-31.)
`dbt:transfer_has_account` now encodes migration 0014's check, so a saved
withdrawal passes. The fixture's June gains interest into savings, a
withdrawal and a move; its hand-worked values were redone. A withdrawal can
now be saved.

Phase 3.5 acceptance (2026-10-29): the journey tests are the check, not a
phone test. Against a throwaway Postgres (`cd lambda && npm run db:up`), then
`TEST_DATABASE_URL=$(npm run -s db:url) npm test -- tests/journeys/line-tags.test.ts tests/journeys/duplicates.test.ts tests/journeys/merchants.test.ts`,
then `npm run db:down`, the output was `Test Files 3 passed (3)`,
`Tests 25 passed (25)`. They cover the Done-when clauses: a line tag lands on
that line only (`line-tags`), a re-sent confirmed receipt shows the
duplicate warning (`duplicates`), and a merchant added from Telegram is
listed in the next extraction while a deleted one is not (`merchants`).
Migration 0012 was applied before the item-tags PR merged.

Owner: add `GEMINI_EVAL_API_KEY=<eval key>` to the gitignored `.env` in the
main checkout, then run `npm --prefix lambda run eval:buckets` for a
baseline agreement figure.

Watch the first nightly runs: the summary's quota line names
Flash-Lite's daily limit once it runs out.

S3 keys (2026-10-29): new media is archived at
`{source}/{yyyy-mm}/{id}.{ext}` in the same bucket, e.g.
`photo/2026-10/<uuid>.jpg` or `voice/2026-10/<uuid>.ogg`; the month is
America/Toronto at persist time. Existing rows keep flat `{id}.{ext}` keys, no
migration. Readers must use the stored `ingestions.media_path`, never
rebuild the key. The Lambda role's `s3:PutObject` is on `bucket/*`, so no
infra change.

## Open questions

- ~~Whether `merchants.aliases` is seeded by hand or learned from extractions
  over time.~~ Answered 2026-11-24 (#154): by hand, whole names only
  (DECISIONS.md 2026-11-24).
- ~~Was anything spent or earned from 2026-08-13 to 2026-08-16, between the
  Notion import and the bot going live?~~ Answered 2026-11-07: August 2026
  is complete. SEMANTIC_LAYER.md still marks it partial until updated.
- Grafana Cloud free tier's connection limits against a Supabase free project
  that pauses on inactivity — verify before building Phase 5 dashboards on it.

## Known risks

- Postgres JIT on the stacked mart views: with `jit` on, a dashboard query
  took 7-10 s on the fixture against about 0.1 s with it off, because the
  views' cost estimates are inflated. `finflow_analyst` now defaults to
  `jit = off` (migration 0023), and `check_dashboards.py` passes no flag,
  so CI runs the dashboards' queries with the role's own settings, as
  Grafana does. A new role reading the marts needs the same default.

- Supabase free projects pause after ~1 week of inactivity. Hit empirically
  2026-08-27 (`INACTIVE`; bot silent). The nightly dbt workflow connects
  every day once merged, which should keep it warm; if it still pauses,
  restore from the dashboard.
- GitHub disables scheduled workflows in a public repo after 60 days without
  repository activity; the nightly dbt build and eval-nightly would then
  stop silently.
- Gemini free-tier quotas and model names change. Pinned to `gemini-3.6-flash`
  with `gemini-3.5-flash` and `gemini-3.5-flash-lite` as fallbacks (DECISIONS.md
  2026-08-17, 2026-10-12); `gemini-2.5-flash` rejected new keys with HTTP 404.
  A retired fallback 404s, and 404 is not retried: the chain stops there.
- AWS fails open on cost; keep the Phase 0 `Project=finflow` budget active and
  activate the `Project` cost allocation tag in Billing when it appears.
- One Advanced SSM parameter is $0.05/month (`/finflow/bucket-rules`).
- Gemini free tier sheds receipt-sized requests first at peak demand.
  Fallbacks 3.5 then Lite; all three failing still fails the message
  (the owner resends). If that keeps happening, the owner moves
  ingestion to the paid tier (DECISIONS.md 2026-10-12).
  `ingestions.extraction->'meta'->>'model'` shows which model answered.
- All three models ending on 429 replies with the generic "Couldn't
  read…" message, not the overload one: a daily quota would make "send
  it again in a minute" wrong.
- Multi-event gaps: a failed send of card 2 leaves that row pending
  without a card (logged as `card send error`; no reply to the owner
  until they send `/pending`); a retried photo/voice still uploads an extra S3 object
  before the insert decides; migration 0009 is forward-only once any
  update has `event_index > 0`.

Deploy role reads the bot token (DECISIONS.md 2026-10-29): the deploy role
may `ssm:GetParameter` exactly `/finflow/telegram/bot-token` (applied), and
the menu-registration step that uses it now exists (see Command menu above).
