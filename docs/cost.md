# Token cost — mental model + investigation playbook

Read this before you "optimize a tool" or "fix the cost of a phase." The intuition most people start with is wrong.

## Cost lives in the context, not in the tools

Every tool in [src/server/tools/](../src/server/tools/) is deterministic TypeScript. **Zero of them consume Anthropic tokens.** What costs tokens is the **assistant reply that contains the `tool_use` block** — the model reads the whole conversation history plus the system prompt to decide to make that call. Removing a mutator like `close_job` or `update_job_interaction` doesn't remove its telemetry cost; the model pays rent on the whole apartment every time it crosses the room.

The only tools whose _results_ meaningfully add cost are the ones that dump a lot of content back into the conversation — `scrape_jobs_for_company` (one row per job; big boards = 50–200 rows), `read_job_description` (full posting body), `fetch_url` (cleaned page text). Everything else returns a status/id confirmation under 200 B. **These big-result tools are the real cost drivers** — the bulk of tool-result content that lands in history comes from `scrape_jobs_for_company` + `read_job_description`.

## Cache_create dominates the bill, not cache_read

Most input tokens flow through `cache_read`, which tempts the conclusion "cache is working, we're fine." That misses the unit economics: on the main agent's model (V4 Pro) a token that isn't a cache hit costs **30× a cache hit**, and 50× on V4.1 Flash (see [Pricing](#pricing)). On Claude that's `cache_create`; DeepSeek has no cache writes and bills it as plain input. So even when most input is cache_read, most of the bill is the new content.

**What changes every message goes after the conversation, not before it.** DeepSeek's cache is by prefix, so a section ahead of the conversation that changes re-bills all of it. With the clock (to the minute) and the on-screen block in the system prompt, a message's first call hit the cache for about 7k of its ~56k input tokens (measured Dec 2026). So those ride in a note after the conversation (`afterHistory` in [system.ts](../src/server/agent/hank/system.ts)), and what stays in the system prompt changes on fewer than one message in ten. The open boards ride there too: one mark on a 299-role board would re-bill the whole conversation from the system prompt, so the block comes after it, and small enough to pay for on every call (passes are a count, not a list).

**The lever is "how much new content arrives per turn," not "how much history persists."** New content per turn = the latest user message + any tool results that just came back, and tool results dominate. Every `scrape_jobs_for_company` call adds its payload to cache_create on the next turn, then to cache_read on every subsequent turn — which is why the big-result tools above drive spend.

## What's tracked

All instrumented via `recordUsage` in [src/server/platform/runs/usage.ts](../src/server/platform/runs/usage.ts). Tools that touch the network but never call Anthropic (ATS scrapers incl. the headless ones, application-question fetchers, `fetch_url`, all DB-only tools) produce **zero LLM cost** and are correctly absent. If a new tool doesn't call `client.messages.*`, don't add `recordUsage` to it.

| Operation                  | Model             | Call site / notes |
| -------------------------- | ----------------- | ----------------- |
| `chat`                     | deepseek-v4-pro   | 1 per agent turn in a chat message |
| `profile_enrichment_check` | deepseek-flash    | 0–1 per gate run — what's-next rung 0, `commit_profile` and `find_jobs` (search bar), `work_on_job` (apply bar); the length rule skips most calls |
| `compact_summary`          | deepseek-flash    | 1 per compaction (summary pass) |
| `snip_summary`             | deepseek-flash    | 1 per long block (3k+ chars) in a chat's replay, once, after the reply — what it replays as once snipped |
| `memory_consolidation`     | deepseek-v4-pro   | 1 per wrap — runs BEFORE compaction, from `runConsolidateSessionMemory` |
| `read_pdf`                 | claude-sonnet-5-5 | 1 per PDF read: each PDF résumé upload, each `read_attachment` on a PDF (vision → Anthropic) |
| `parse_resume`             | deepseek-v4-pro   | 1 per resume upload (text only; a PDF is read by `read_pdf` first) |
| `logo_verifier`            | deepseek-flash    | 1 per company enriched (vision) |
| `board_recipe`             | deepseek-v4-pro   | 2–8 per board no wired provider recognizes — authors a read-plan, never postings |
| `shortlist_jobs`           | deepseek-flash    | 1 per round — transform (no tools). Was a judgement tool loop, and every captured prod run spent ≥1 extra turn re-sending a ~15k-token context; front-loading what it read cut the round to a single call |
| `application_decider`      | deepseek-flash    | 1 per job — draft/skip/ask_user verdict; cached on `JobInteraction.draftDecision`; gates `application_drafting`. Transform (no tools): it decides whether a usable prior EXISTS, so it's shown a catalog of past work rather than the bodies — reading those is `application_drafting`'s job |
| `application_drafting`     | deepseek-flash    | 1–4 per draft — judgement; only fires for the decider's `draft`-verdict items. The extra turns are `read_reusable_application` fetching a comparable prior letter/answer, which is the whole reason it's a loop |
| `application_critic`       | deepseek-v4-pro   | 1 per draft — post-draft recruiter-lens critic; feeds revisions back to the drafter |
| `job_search_terms`         | deepseek-flash    | 1 per role-search round that needs titles (usually 1–2 per `find_jobs`) — transform, no tools |
| `search_job_postings`      | deepseek-flash    | 1 per 5 search queries, run in parallel (~2 per round) — relays prebuilt `site:` queries to the hosted `web_search`; the hits are read from the search results, which bill as input tokens. A `find_jobs` run also pays `pre_scan_job_batch` per 30 postings it saves, `enrich_job` + `scan_job` per posting the pre-scan keeps (capped at 150 full reads), and one `shortlist_jobs` |
| `find_companies`           | deepseek-flash    | 1–12 per call — grow-the-watchlist judgement; `web_search` (10-use budget) + `fetch_url` available (decides). Merges the former `discovery_search` + `company_suggestions` |
| `company_basic_info`       | deepseek-flash    | 1–20 per call — judgement + web_search/scrape probe tools (free); high `maxTurns` (giving up early is costly) |
| `enrich_job`               | deepseek-flash    | scan pass 1 — user-independent enrichment (body → summary + scalars), cached on `Job` |
| `scan_job`                 | deepseek-flash    | scan pass 2 — per-user match verdict (summary + thesis → SCANNED / CLOSED). The role is the last thing in the prompt, so every call after the first reads the profile, background and company from the cache |
| `pre_scan_job_batch`       | deepseek-flash    | 1 per 30 new roles on a board — the metadata-only obvious-no pass, on a company's board and after each role-search round; skipped on cold-start |

**Legacy operations** — old `TokenUsage` rows only, no live emitter: `prescan_deep`, `whats_next`, `eval_fit`, `scrape_html`, `users_distill`, `rescan`, `company_hunter` (alias of `company_basic_info`). The `UsageOperation` union in [track.ts](../src/server/platform/runs/usage.ts) keeps them so old rows still price. Harness-side keys (`qa_audit_persona`, `session_audit`, `subagent_runtime_audit`) are dev spend, not product.

**The model column is today's pin.** Each sub-agent declares its own `MODEL: LlmModel` ([llm-providers.md](llm-providers.md)); a row records the model that actually ran, so older rows name older tiers (`claude-sonnet-4-6`, `claude-haiku-4-5`, `deepseek-v4-flash`) and are priced as such.

Two reading notes: **tool-loop sub-agents fire N rows per call** (one `TokenUsage` row per turn, disambiguated by `turn=N` in `notes` — sum all of them); **a session wrap is two sequential calls** (`memory_consolidation`, then `compact_summary`). It fires at deterministic boundaries (`runWrapSegment` when a company or discovery round ends, `runCommitProfile`), and on a long stretch: when the replayed history is still past `LONG_STRETCH_CHARS` after old long blocks are snipped (see [memory.md → Snipped blocks](memory.md)).

Adding a call site: add `recordUsage`, add the operation string to the `UsageOperation` union (type-only, no migration), and pass `resolved.model` + `resolved.billedToServer` from `resolveLlmClient` to BOTH `messages.create/stream` and `recordUsage`. Populate `toolName?` (from `primaryToolName(final.content)` for agent turns) when meaningful. **User-stopped turns still bill** — `runAgentTurn` catches the abort, reads `stream.currentMessage.usage`, and writes a row tagged `stopped_by_user`.

## Server-key vs user-key spend

`TokenUsage` rows record what a call cost (`costUsd`), not whose money it was — the `userId` says who triggered the call, not whose bill got hit. Which key paid is snapshotted per row in `TokenUsage.billedToServer` (`true` = server key, `false` = the user's own key); `/admin/usage` splits the dollar total into "billed to us" vs "billed to users' keys" on that flag, while `pnpm usage` reports the unsplit total.

## Per-account budget on the server key

An account can be capped on how much of the server's key it spends: `User.serverKeyBudgetUsd`, null = no cap. [`serverKeyBudget.ts`](../src/server/platform/runs/serverKeyBudget.ts) owns the whole thing. "Spent" is the sum of that account's `billedToServer` rows' `costUsd` — the same number `/admin/usage` shows as "billed to us" for that user — so calls made on the user's own key never count.

Two lines come from the one number:

| Line | Where it is | What it stops | How |
| --- | --- | --- | --- |
| **Budget** | `serverKeyBudgetUsd` | A NEW chat message | `runUserMessage` checks `isServerKeyBudgetSpent` before opening a run and says `SERVER_KEY_BUDGET_SPENT`; nothing is written |
| **Ceiling** | budget + `RUN_OVERSHOOT_USD` ($1) | Work already under way, on any path | Both key resolvers call `assertUnderServerKeyCeiling`; a chat run also registers `watchServerKeyCeiling`, which aborts it the way Stop does |

The gap between them is deliberate: a reply that crosses the budget finishes instead of being cut off mid-thought, and the ceiling bounds how far past it one run can go. A typical message costs about $0.05 and the dearest observed about $0.33 (60 days to 2026-12-18), so the ceiling is a backstop, not something a normal run reaches. Paths that aren't a chat run (a résumé upload, a server action) are bounded by the ceiling only.

The ceiling is checked before every LLM call, so both lines read an in-memory per-account tally rather than the table: seeded by one grouped query, advanced by `recordUsage` as each call is recorded, and re-read after 60s so spend this process didn't see (a script, another instance) can't skew it for long. On more than one server process the tallies are per process, which makes both lines approximate by up to a minute of another process's spend. The budget itself is read off the `User` row on every check, so an admin's change applies to the account's next call.

`TRIAL_BUDGET_USD` ($2) is what a first grant caps an account at; the grant, the Cap switch, and the editable amount are all on [`/admin/users`](admin.md#users-adminusers).

## Investigation playbook

Every entry point sums the same stamped column, `TokenUsage.costUsd` (see [Pricing](#pricing)), so they can't disagree:

- **`pnpm usage`** ([scripts/cost/usage.ts](../scripts/cost/usage.ts)) — CLI, aggregates by `(operation × model)`.
- **`/admin/usage`** ([src/app/admin/usage/](../src/app/admin/usage/)) — same numbers in the browser.

When a spike shows up: (1) check the token-type breakdown — high `cache_create` means new content is landing (a `scrape_jobs_for_company` on a big board, a chain of `read_job_description`), high `cache_read` means the conversation ran long without compaction; (2) cross-reference tool-result sizes via a `LENGTH(content::text)` query over `ChatMessage` role=TOOL for the day; (3) check whether `compact_summary` ran between companies. If `pnpm usage` and the provider's dashboard (DeepSeek's usage page, the Anthropic console) disagree by >5%, suspect a call site not going through `recordUsage` (grep `client.messages.` vs `recordUsage` callers), a swallowed insert (`[usage] recordUsage failed:` in stderr), or a price change `pnpm prices:check` hasn't been run against.

## Pricing

**A call's cost is stamped on its row when it is recorded.** [`recordUsage`](../src/server/platform/runs/usage.ts) prices the call with `costOf` from [pricing.ts](../src/server/platform/runs/pricing.ts) at the instant it writes the row, and stores it as `TokenUsage.costUsd` (with `createdAt` set to that same instant). Nothing reprices a row on read. Two facts force this rather than pricing on every read:

- **Providers re-price.** DeepSeek has changed its rates four times since this app first called it. A single rate table applied on read prices every past call at today's rates.
- **DeepSeek charges double in peak hours**: 01:00–04:00 and 06:00–10:00 UTC (09:00–12:00 and 14:00–18:00 Beijing), Monday to Friday, except Chinese public holidays. That's US weekday evenings, so the same tokens cost twice as much depending on when they were spent.

So `pricing.ts` holds each model's **price history**: a list of eras, each in force from its `from` until the next one, the DeepSeek ones marked with which days their peak hours apply on. Which days are Chinese public holidays comes from the [`chinese-days`](https://www.npmjs.com/package/chinese-days) package. The table is typed over every `LlmModel`, so a model added to `MODELS` without a price fails to compile. A model with no price (another deployment's old row) is charged Sonnet 4.6 rates and logs a warning.

**When a price changes, add an era starting at the moment the change took effect. Don't edit the current one.** Rows already written keep what they cost either way. Editing an era only matters for a backfill, which is a migration: [20261218180000_token_usage_cost](../prisma/migrations/20261218180000_token_usage_cost/migration.sql) is the worked example, and it checks out against `costOf` row for row.

**The price check** ([priceCheck.ts](../src/server/platform/runs/priceCheck.ts)) reads DeepSeek's and Anthropic's pricing pages and the published Chinese holiday schedule, and reports where the code disagrees with them:

- a DeepSeek model the app runs that DeepSeek no longer lists, or lists only as a retired alias it routes to a newer model (the response's `model` field echoes whatever was requested, so a call can't tell);
- a current rate in `pricing.ts` that differs from the provider's page;
- a change to the peak-hour or web-search rules `pricing.ts` implements;
- this year's holidays missing from the installed `chinese-days`, or next year's once they're published (fix: `pnpm update --latest chinese-days`).

Neither provider publishes prices through an API, so the check can only notice a change; a person adds the era. A production server runs it daily at 07:17 UTC ([dailyPriceCheck.ts](../src/server/platform/runs/dailyPriceCheck.ts), scheduled from [instrumentation.ts](../src/instrumentation.ts)) and pushes a finding to the admins' devices through `notifyAdmin`, again each day until it's fixed. `pnpm prices:check` runs the same check on demand; it reads no database, calls no LLM and needs no key, so it's free to run.

Rates today ($/M tokens; Anthropic web search is $10 per 1k searches):

| Model | input | cache write | cache hit | output |
| --- | --- | --- | --- | --- |
| deepseek-flash (V4.1 Flash), off-peak / peak | $0.15 / $0.30 | — | $0.003 / $0.006 | $0.60 / $1.20 |
| deepseek-v4-pro, off-peak / peak | $0.66 / $1.32 | — | $0.022 / $0.044 | $1.98 / $3.96 |
| claude-sonnet-5-5 | $2 | $2.50 | $0.10 | $10 |
| claude-haiku-4-5 (older rows only) | $1 | $1.25 | $0.10 | $5 |
| claude-opus-5-5 (graders and personas) | $4 | $5 | $0.20 | $20 |

DeepSeek reports no cache writes: it caches by prefix with no write surcharge. Its server-side web search was billed per search ($0.75 per 1k) only between 1 and 18 November 2026. Before and after that, search results are billed as input tokens only.

## Cost ideas backlog

Forward-looking tactics and rejected ones, kept so they aren't re-litigated. **v0 usage shape:** single-user, short bursts, each job read once per session — this rules out anything that depends on amortizing work across re-reads, and favors within-session reductions with no quality risk.

**Deferred (forward-looking):**

- **Haiku-summarize `read_job_description` results** — cache a ~500-token summary on `Job.summary`, return it by default with a `full: true` escape hatch. Only pays back on re-reads, so it waits for multi-user / persistent re-engagement.
- **Per-mode prompt narrowness** — re-split the mode-aware Hank prompt to trim ~3k static-prefix tokens per cold session. Small win; re-introduces the spontaneous-CRUD dead-ends the merge fixed. Revisit if the static prefix becomes a meaningful share of cost.
- **Aggressive system-prompt audit** — a further ~17% prompt trim exists but is ~$0.10/heavy-day against a treadmill of feature growth. Not a meaningful lever today.
- **Bespoke application-form extraction sub-agent** — for `unsupported`-ATS apply pages; rare enough not to move the needle.
- **Generic `create_sub_agent` tool** — premature abstraction; revisit if purpose-built sub-agents reveal shared scaffolding.

**Considered & dropped:**

- **Paging `scrape_jobs_for_company` via a `list_jobs` tool** — the agent needs the full list for PRE_SCAN; paging adds round-trips without saving cache_create.
- **Cap `scrape_jobs_for_company` at top-N** — a quality change, not a cost one; silently drops jobs the PRE_SCAN pass should see.
- **Disable hosted `web_search`** — ~1% of spend; not worth losing ATS-URL hunting.
- **Trim inline tool descriptions** — cached after the first call; marginal benefit, real disambiguation risk.
