# Architecture

## System overview

```mermaid
flowchart TD
    SRC["photo · voice · text"]

    subgraph ING["INGESTION"]
        TG["Telegram Bot API"]
        LM["AWS Lambda + Function URL<br/>stateless webhook"]
        EX["Gemini Flash · extractor<br/>facts + taxonomy + needs / wants"]
    end

    subgraph STO["STORAGE"]
        S3["AWS S3<br/>receipt images + voice notes"]
        RAW[("Supabase · ingestions<br/>raw audit + confirm state")]
        TX[("Supabase · transactions<br/>confirmed rows")]
    end

    subgraph SEM["SEMANTIC LAYER — dbt-core"]
        STG["staging/<br/>light renames"]
        MRT["marts/<br/>fct_transactions · fct_monthly_summary<br/>fct_category_month · dim_date"]
    end

    subgraph OUT["CONSUMPTION"]
        GRF["Grafana Cloud<br/>dashboards"]
        SQL["Supabase SQL editor<br/>ad hoc"]
    end

    subgraph AGT["AGENT LAYER"]
        MCP["Postgres MCP<br/>read-only role"]
        SUB["Claude subagents<br/>data-analyst · sql-runner · spend-coach<br/>bucket-classifier"]
    end

    SRC --> TG --> LM
    LM -->|"1 · extract (one request; a second only if an expense has no items)"| EX
    EX -->|"lines with buckets"| LM
    LM -->|"2 · validate + persist pending"| RAW
    LM -->|"archive media on persist"| S3
    LM -->|"3 · card: Confirm / Discard (+ Edit / Fix date outside a topic)"| TG
    RAW ==>|"human presses Confirm"| TX
    TX -->|"nightly GitHub Action"| STG
    STG --> MRT
    MRT --> GRF
    MRT --> MCP
    MCP --> SUB
    TX -.->|"ad-hoc SQL"| SQL
```

Text, receipt photos, and voice notes share the same confirm loop.
Photos and voice download from Telegram, extract with Gemini (vision or
audio), then archive to S3 only when the ingestion is persisted.
**Edit** patches the stored extraction from a freeform correction (no
media re-download). PDF/document remains later in Phase 3.
`funding_source_id` is expense-only (null on income and transfer).
Multi-event: one text, voice, or photo caption with 2+ independent
headers (split by place; income and transfers always separate) becomes
one `ingestions` row and one Confirm card per event, labelled "(i of n)".
A grocery trip alone is one transaction with lines on every channel.
One Telegram update is one Gemini request, however many events, and an
Edit is one more (DECISIONS.md 2026-10-28). A second request happens only
when an expense comes back with no items: one re-ask for the message
(DECISIONS.md 2026-11-21).

`docs/SEMANTIC_LAYER.md` is the metric contract for the marts layer: both the
dbt models and the agent read it, so numbers agree everywhere.

## Component choices and rationale

### Ingestion — Telegram Bot + AWS Lambda
- Telegram Bot API is free, has first-class photo/voice/file APIs, and inline
  keyboards for the confirm loop.
- **Lambda + Function URL** (TypeScript, Node runtime). A Function URL gives a
  valid HTTPS endpoint on port 443 — exactly what Telegram's `setWebhook`
  requires — with no API Gateway in front, so no API Gateway bill.
- Lambda's free tier is **perpetual**, not 12-month: 1M requests and 400k
  GB-seconds per month, against a workload of ~150 invocations. Ingestion
  compute is $0 indefinitely, not $0 until a trial expires.
- The handler is intentionally thin: authenticate → react 👀 (Gemini-bound messages only,
  ≤ 2 s, best effort) (a text or voice note in an unsaved purchase's own
  topic patches that purchase instead of extracting a new one, and its card
  is edited in place) → extract (one Gemini request) → validate → persist
  pending → duplicate check → reply → react 👍 or 😢. The
  duplicate check is one read-only query per saved card (also on
  `/pending`, Fix date and Edit), adds at most one `!` warning line, and
  never removes Confirm; if it fails the card goes out without it. A second
  read-only query adds a `💡` line when the card's merchant is unlisted but
  bought from 3+ times, with the same fail-open rule. A card that can be
  confirmed is then matched against the recurring series
  (`src/recurring-card.ts`, reading the whole recurring book, no Gemini
  call): a strong match names the series on the card, adds a toggle row,
  and makes Confirm link to it, with the same fail-open rule. Confirm
  re-reads that series inside its transaction and saves the payment
  unlinked when the series is gone or no longer fits, so a link never
  fails Confirm. The card is a rich message (`sendRichMessage`, an HTML
  table): if Telegram refuses it with a 4xx, the plain-text card goes
  instead; if Telegram does not answer or answers a 5xx, nothing is resent. Photos and voice
  download media first; S3 archive happens only on persist (UUID, then
  PutObject, then INSERT). All state lives in Postgres, so it stays
  stateless. Slash commands (`src/commands.ts` is the table) skip
  extraction and come before the date/correction wait, so one is never
  taken as a date or a correction. `/pending` lists every open row of that
  chat, linked to its topic, and sends a card only where one is missing:
  a row whose card never arrived (rows are saved before their cards are
  sent, so a failed send leaves a row with no card) gets it in its topic,
  and a row with no topic of its own gets a new topic and a new card.
  `/merchants`, `/addmerchant` and `/delmerchant` read and write the
  `merchants` lookup directly, with no Confirm; the next message's
  `loadTaxonomy` sees the change. The deploy workflow's last step
  registers the same table as the Telegram command menu and sets topic mode.
  `/recurring` (`src/recurring-menu.ts`) sends one message whose buttons
  edit it in place: list, detail, pause/resume/rename/delete, add from a
  saved payment, the review that links past payments, and suggestions. Each tap reads the whole recurring book
  (`src/recurring-db.ts`) and derives everything in `src/recurring.ts`;
  what is ticked lives in the keyboard, and only a tap whose label states
  the effect writes (one statement, safe to repeat). A text reply to one of
  its prompts (rename, a pause's end date) within 15 minutes carries the
  series id in the prompt's text and is routed after commands and before
  the wait, so there is no waiting state; media, a stale prompt, or text
  that reads as an expense falls through to extraction. No Gemini call.
- Topics (Stage 1): each purchase's card lives in its own Telegram topic.
  A reply goes to the topic of the message or the tapped card; what the
  bot sends on its own (the daily digest) posts in the main view. A row
  stores its topic (`telegram_thread_id`) and its card
  (`card_message_id`). Before the reply, the handler notes a topic no
  purchase owns (a command's, or a message with no purchase such as a
  failed extraction) in `utility_topics`, so a concurrent sweep never takes
  a topic in use; after the reply it sweeps: the first owner message an
  hour or more after the last one in a noted topic deletes it (Close on a
  `/recurring` menu deletes its topic at once). That row is the one
  exception to "nothing is written until extraction and validation pass":
  it holds the chat, thread, command name or `No purchase`, and a
  timestamp, no message content. A purchase that takes such a topic over
  removes its row in the same statement that stores its thread. Topic
  calls are best effort: a refusal is logged and never blocks saving, the
  card or the reply.
- Corrections (Stage 3): after commands, `/recurring` prompt answers and
  any open wait, a text or voice note in an unsaved purchase's own topic
  goes through the Edit patch (`patchExtraction`) instead of extraction.
  The new extraction is written by compare-and-set on the stored one
  (`applyIngestionCorrection`), so a Confirm or Discard that landed first
  wins, and the card is edited in place with its keyboard. A refused edit
  sends the card anew; no answer clears `card_message_id` for `/pending`.
  A photo there is still a new purchase in a new topic. A topic that also
  holds a guest card (its own topic was refused) takes only a reply to its
  owner's card. In a saved purchase's (✅) topic the same message is
  patched from the saved purchase (or from the open correction card) and
  offered as a correction card (`sc:` / `sd:`); it is a proposal row in
  `transaction_corrections` (`offerCorrection`), and the next reply
  supersedes it and edits that card in place. Confirm (`confirmCorrection`)
  locks the transaction, refuses it if the transaction changed since the
  card was made, and writes only the fields, lines and tags that changed,
  on the same transaction id; the original card and the topic are redrawn,
  best effort. Discard touches neither the transaction nor the topic.
- Idempotency: one Telegram update may yield several `ingestions` rows
  (one per event), unique on `(telegram_update_id, event_index)`. Telegram
  retries webhooks, and a retry re-runs Gemini, which can return a
  different set of events, so the unique alone is not enough: the batch
  insert takes `pg_advisory_xact_lock(telegram_update_id)` inside its
  transaction and reports "duplicate" if any row for that update exists.
  The composite unique is the backstop.
- Secrets (Telegram bot token, webhook secret token, chat-ID allowlist, Gemini
  key, Supabase connection string) live in **SSM Parameter Store** as
  `SecureString`, read at cold start. Parameter Store's standard tier is free;
  Secrets Manager would be ~$0.40/secret/month for no benefit here.
- Connect to Supabase through the **transaction pooler** (port 6543), not a
  direct connection — Lambda concurrency and per-connection Postgres do not mix.
  Irrelevant at 5 messages/day, correct by default.
- Region: `ca-central-1` — low latency for a Canadian user and keeps
  personal financial data in Canada. Marginally pricier than `us-east-1` on S3
  ($0.025 vs $0.023/GB); immaterial at this volume.

### Scheduled nudges — EventBridge Scheduler + a second Lambda
- The bot speaks first through its own function, `finflow-nudge`
  (`infra/nudge_lambda.tf`), not a path in the webhook. It has **no Function
  URL**: the only caller is the scheduler's role, which may
  `lambda:InvokeFunction` on that one function. The webhook URL is public; a
  scheduled-only job should have no public trigger.
- **EventBridge Scheduler** runs `cron(0 9 * * ? *)` in `America/Toronto`.
  The scheduler applies the time zone and DST itself, so the digest stays at
  09:00 local all year with no seasonal edit (the GitHub Actions crons are
  UTC and drift by an hour). The payload carries
  `<aws.scheduler.scheduled-time>`, so a retry keeps the original run date.
- Retry policy: 2 retries within 1 hour, no dead-letter queue. Delivery is
  at-least-once, so the handler (`lambda/src/nudge.ts`) claims a
  `nudge_runs` row per chat and day before it sends. Only a send Telegram
  answered with an error is marked `failed` and claimed again by the retry;
  a send with no answer stays `claimed` and is never repeated (at most once:
  a duplicate is the nag to avoid, a lost day costs one day). A lost day is
  noted in the next digest, which recomputes everything.
- Least privilege: the nudge role reads exactly three SSM parameters (bot
  token, chat-ID allowlist, database URL) and no Gemini key, webhook secret
  or S3.
- Cost: 31 invocations a month against Scheduler's 14M free and Lambda's
  perpetual free tier. Both are bounded by the schedule itself (one fire a
  day, at most 3 attempts), so it cannot run away; $0 added.
- Taps on digest buttons still arrive at the webhook: Telegram has one
  webhook per bot. Sending is the nudge function's job; handling the taps is
  the webhook's (`parseDigestTap` in `handleCallback`, ahead of every other
  button). A tap finds its digest's day by `(chat_id, message_id)` in
  `nudge_runs` and redraws that digest in place from the database, so the
  webhook stays stateless.

### Extraction — Gemini Flash (free tier)
- Handles images (receipts) and audio (voice notes) natively — one API for all
  three input types. Free-tier quota comfortably covers personal volume
  (a handful of requests/day). Model pinned: `gemini-3.6-flash`, with
  `gemini-3.5-flash` then `gemini-3.5-flash-lite` as overload/quota
  fallbacks (429/500/503/504). Cards Lite produced carry a warning.
- Privacy cost of the free tier: Google may use unpaid-tier inputs to
  improve its products, and human reviewers may read them. Receipt
  photos, voice notes, and messages go there. Accepted under the
  no-paid-ingestion constraint.
- One structured-output call in the Lambda: the **extractor** returns
  facts, taxonomy (including `item_type`) and each line's needs/wants
  with a short reason. The personal rules from SSM sit after the
  taxonomy in its system instruction. This replaced a separate bucket
  call to stay inside the free tier's 20 requests a day
  (DECISIONS.md 2026-10-28).
- Extractor prompt includes the live taxonomy (fetched from Postgres, contract
  in docs/TAXONOMY.md). Output matches the `extraction` schema in
  DATA_MODEL.md. Line amounts (tax allocated proportionally) must sum to the
  header; that check is **code** (integer cents), not another model.
- The bot replies with the full proposed ledger row plus check results.
  Confirm / Discard / Fix date / Edit appear when checks pass; in a purchase's
  own topic only Confirm and Discard, and a ✏️ line; corrections are written in
  the topic. Text and
  voice with no date default to today and warn. Photos with no
  printed/caption date persist without Confirm. Edit sets
  `awaiting_edit`; the next text, or a voice note (transcribed first), patches the stored JSON. A message with
  several events gets one such reply per event. Funded by appears on expense previews only.

### Storage — Supabase Postgres (rows) + AWS S3 (media)

Storage is deliberately split. Postgres and object storage have different
constraints here, and the free tiers that fit them are on different clouds.

**Supabase Postgres** — the system of record.
- Free tier: 500 MB database + 5 GB egress/month. Verify against Supabase's
  pricing page before relying on these — free-tier limits move.
- Headroom: a Telegram update's `raw_payload` is ~1–3 KB, so `ingestions`
  grows a handful of MB per year against 500 MB. Transactions themselves are
  rounding error. This does not become a problem within the project's lifetime.
- Kept over RDS/Aurora because there is no durable free Postgres on AWS — see
  the costed comparison in DECISIONS.md 2026-08-10. Studio's SQL editor also
  doubles as the ad-hoc query console.
- Note: free projects pause after ~1 week of inactivity; daily logging keeps it
  warm, and the nightly dbt Action acts as a heartbeat.

**AWS S3** — receipt images and voice notes, key stored in
`ingestions.media_path`. The bucket is named `finflow-receipts-<account_id>`
for history; it is the ingest media store, not photos-only.
- ~$0.023–0.025/GB-month with no cap, versus Supabase Storage's 1 GB ceiling.
  At ~150 KB per Telegram-compressed photo, a few years of receipts is ~$0.05
  per month. The image-retention question disappears rather than being deferred.
- Bucket is private with Block Public Access on, SSE-S3 (AES256), and a
  TLS-only deny. The ingest role may `s3:PutObject` only. Extraction uses
  Telegram file bytes, so the Lambda never reads S3. The one reader is the
  one-off `backfill:media-merchant` script, run by hand with the operator's
  credentials, which re-reads archived media to fill
  `ingestions.media_merchant` (DECISIONS.md 2026-10-29). Any future UI would
  use presigned URLs.
- Keys are currently `{id}.jpg` / `.png` / `.ogg` at the bucket root.
  Prefixes `{source}/{yyyy-mm}/{id}.{ext}` are a leftover (one bucket,
  no second bucket, no AWS rename).
- Lifecycle rule transitions objects to Glacier Instant Retrieval after 1 year
  — media is written once and essentially never read again.

### Schema

The full DDL lives in **[DATA_MODEL.md](DATA_MODEL.md)** — that file is the
schema contract and must stay in sync with `supabase/migrations/`. The
rationale for its shape:

- Notion's "Financial Future" rows become `type = 'transfer'` with a
  `to_account_id` — savings are not expenses.
- Transactions are headers; classification (subcategory, item type, and the
  needs/wants `bucket`) lives on `transaction_items` lines, because one
  receipt can span categories and the same subcategory can be a need or a
  want depending on the line. Subcategories keep a `default_bucket` only as
  an extraction hint.
- Money is `numeric`, never `float`.
- `ingestions` separates "what arrived" from "what I confirmed" — auditability,
  reprocessing (better prompts later can re-run old receipts), and a natural
  place for the confirm/edit state machine.

### Semantic layer — dbt-core + SEMANTIC_LAYER.md
- dbt project in `dbt/`: `staging/` (light renames from raw tables) →
  `marts/` (views in schema `marts`, recreated in full every run):
  `fct_transactions` (one row per ledger line), `fct_monthly_summary` (one
  row per month, one column per metric), `fct_category_month` (spend per
  subcategory per month) and `dim_date` (the day spine). The planning
  marts `fct_month_plan`, `fct_pace_day` and `fct_subcategory_month` turn
  those metrics into the dashboards' plans, pace and baselines.
- Canonical metric definitions (formulas, grain, month boundaries, mart
  columns) live only in `docs/SEMANTIC_LAYER.md`. Both dbt models and the
  agent reference that file so numbers agree everywhere.
- Runs free on GitHub Actions nightly cron (public repo = unlimited minutes).

### Consumption — Grafana Cloud + Supabase Studio
- Grafana Cloud free tier connects straight to Supabase Postgres; rebuild the
  Notion views first: cumulative monthly spend (ex-rent, ex-externally-funded),
  fixed-expenses donut, most-expensive-wants bar, per-day spend line.
- Ad-hoc SQL: Supabase Studio editor.
- Optional later: Evidence.dev static site (built by Actions, hosted on
  S3 + CloudFront) for a shareable, versioned report layer.

### Agent layer — Claude Code in this repo
- `.mcp.json` configures a Postgres MCP server (read-only role pointed at
  Supabase) so Claude can query the warehouse directly.
- `.claude/agents/` defines subagents:
  - `data-analyst` — answers questions, produces charts/tables from marts
  - `sql-runner` — translates NL → SQL against the semantic layer, read-only
  - `spend-coach` — monthly reviews: anomalies, category drift, unspent rate
  - `bucket-classifier` — same rules as ingest, for backfill / explain /
    owner-requested reclassify only; not the Telegram hot path
- `AGENTS.md` (imported by `CLAUDE.md`) indexes STATUS, DECISIONS, DATA_MODEL
  and SEMANTIC_LAYER, so any session rebuilds full context from a fresh clone.
  Marginal cost: $0 (existing Claude plan).

### Infrastructure as code — Terraform (`infra/`)
- Providers: `aws` (Lambda, Function URL, IAM role + policies, S3 bucket +
  lifecycle + Block Public Access, SSM parameters, CloudWatch log groups,
  EventBridge Scheduler schedule, Budgets alarm), `supabase` (project, settings — **not** schema; schema lives
  in `supabase/migrations/`), `grafana` (stack, data source, dashboards as code).
- Applied incrementally: each resource is terraformed in the phase where it
  first appears (Supabase in 1, Lambda + S3 + IAM in 2, Grafana in 5).
- State is local and gitignored — Terraform state embeds secrets and this repo
  is public. Secret *values* are written to Parameter Store out of band and
  referenced by ARN; they are never Terraform variables and never in state.
- **A budget alarm is a required resource, not a nice-to-have.** The Supabase
  and Grafana free tiers fail closed — you hit a limit and things stop. AWS
  fails open and bills. The alarm is what replaces that safety property. It
  filters on cost allocation tag `Project=finflow` (matched by provider
  `default_tags`), not the whole account.
- Not terraformable, documented as manual steps in the deploy guide: GitHub
  repo, AWS/Supabase/Grafana accounts, BotFather bot creation, Gemini API key,
  and writing the secret values into Parameter Store.

#### Infrastructure / code boundary

Terraform owns the Lambda **function resource, IAM role, and Function URL**.
It does not own the function's **code**. Deploys push code separately.

This is forced, not stylistic: Terraform state is local and gitignored (it
embeds secrets and the repo is public), so CI has no state to plan against and
cannot run `terraform apply`. Code therefore has to ship by another path.

```hcl
resource "aws_lambda_function" "ingest" {
  function_name = "finflow-ingest"
  role          = aws_iam_role.ingest.arn
  handler       = "index.handler"
  runtime       = "nodejs22.x"          # verify latest supported at build time

  # First apply only: a stub so the resource can exist. Real code arrives
  # via update-function-code. Generated, so no binary is committed.
  filename         = data.archive_file.bootstrap.output_path
  source_code_hash = data.archive_file.bootstrap.output_base64sha256

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
}
```

The `ignore_changes` block is the load-bearing line. Without it, the next
`terraform apply` after any deploy sees drift and reverts the function to the
bootstrap stub — a silent production rollback triggered by an unrelated infra
change.

**Deploy path:** GitHub Actions on push to `main` → esbuild bundles TypeScript
to a single `dist/index.js` → zip → `aws lambda update-function-code`. Actions
authenticates via **OIDC** assuming a deploy role whose only permission is
`lambda:UpdateFunctionCode` on the project's functions (`finflow-ingest`,
`finflow-nudge`), plus reading the bot token for the command menu. The nudge
function follows the same `ignore_changes` rule. No long-lived AWS access keys
exist anywhere, which matters more than usual on a public repo.

**Consequence to remember:** `terraform destroy && terraform apply` yields a
working function running the *stub*, not the app. Re-running the deploy workflow
is part of any rebuild, and the "deploy your own" guide must say so.

## Security
- Public repo: all credentials in SSM Parameter Store (`SecureString`), GitHub
  Actions secrets, or `.env`. Never in tracked files, never in Terraform state.
- The Lambda handler validates Telegram's `X-Telegram-Bot-Api-Secret-Token`
  header and ignores updates from any chat ID other than the owner's. The
  Function URL is public by necessity (Telegram must reach it), so these two
  checks are the entire authentication boundary — they run before any other work.
- Lambda's IAM role is least-privilege: `s3:PutObject` scoped to the receipts
  bucket prefix, `ssm:GetParameter` scoped to the project's parameter path,
  `kms:Decrypt` for those parameters, and CloudWatch Logs write. No wildcards.
- The GitHub Actions deploy role may update the one function, and read exactly
  one parameter, `/finflow/telegram/bot-token` (`ssm:GetParameter` on its ARN,
  plus `kms:Decrypt` on the `aws/ssm` key via Parameter Store only), so a
  deploy step can register the bot's command menu and set topic mode.
- S3 bucket: Block Public Access enabled, default encryption on, no bucket
  policy granting anything to `*`.
- The MCP database role is `finflow_analyst`: `SELECT` on marts only, nothing
  on `public` (no raw Telegram payloads). dbt runs as `finflow_dbt`, which reads
  `public` and writes only `staging` and `marts`, so it cannot change the
  ledger. Both are created by migration 0013 without passwords.
- Every database client connects to Postgres directly, never through
  Supabase's Data API (PostgREST, GraphQL). Its roles `anon` and
  `authenticated` hold no privilege on `public`, `staging` or `marts`
  (migration 0015), so the project's anon key reads nothing; a nightly dbt
  test checks production. RLS is off on purpose: the `finflow_*` readers have
  no policies (DECISIONS.md 2026-10-30).
- AWS billing is a security concern here, not just a cost one: a leaked key on
  a public repo is exploitable for compute. Budget alarm + least-privilege IAM
  + no long-lived access keys in CI (use OIDC if Actions ever needs AWS).
