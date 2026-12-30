# Agent tool patterns

Things to know before adding or modifying a tool: the flat one-file-per-tool registry, how an agent turn dispatches them, the replay/abort invariant, the structured error shape, and the two mid-turn-refresh opt-ins.

Every callable tool is one `ToolDef` in **one file** under [src/server/tools/registry/](../src/server/tools/registry/). Hank's live set is assembled by [`hankTools()`](../src/server/agent/hank/toolset.ts) (one import per tool).

**The registry holds every ToolDef, not just Hank's — and five are SUB-AGENT ONLY, on purpose.** Hank never sees them; each is handed to the sub-agents that need it through their `readTools`:

| Tool | Used by |
| --- | --- |
| `probe_ats` | `company_basic_info` (the board hunt) |
| `test_scrape` | `company_basic_info` — built per run, see below |
| `test_recipe` | `board_recipe` (recon) — built per run, see below |
| `fetch_url` | `company_basic_info`, `board_recipe`, `find_companies` |
| `read_reusable_application` | `application_drafting` (voice match) |

Each file says so in its header, and [toolset.ts](../src/server/agent/hank/toolset.ts) lists them as deliberately absent — don't add them to `hankTools`.

**Two tools are exported as a factory rather than a `…Tool` const**, because each needs a fact the caller holds and the model must not be the one to supply. [`testRecipeToolFor({ boardUrl, companyName })`](../src/server/tools/registry/testRecipe.ts): the board a recipe is tested against — a test against a different board than the one the recipe will be stored for proves nothing. [`testScrapeToolFor({ companyName })`](../src/server/tools/registry/testScrape.ts): the company being hunted, which is what lets a result say that a board never mentions it — a name the model supplied would be whichever one made the note go away. The def's `readTools` closes over both. Reach for the same shape only when a tool input must not be the model's to supply. They live in the registry anyway: same `ToolDef` contract, same dispatch loop, and a reader grepping a tool name should find one file wherever it's used.

**The zod `parser` is a tool's ONLY schema.** It validates the model's input AND is what the model sees: [`toolInputSchema`](../src/server/platform/agent/toolInputSchema.ts) derives the JSON schema from it (`z.toJSONSchema`, `io: "input"`). Field prose for the model goes on each zod node with `.describe(…)`. When a parser is deliberately looser than what the model should be shown (a reason param taken as a bare string so the handler can name the right sibling list in its error), add the model-facing constraint with `.meta({ enum: [...] })` — it shapes the schema, never validation.

**Filename, const, and `name:` are one name in three casings** (AGENTS.md → "One name per concept"): `markJobApplied.ts` exports `markJobAppliedTool` whose `name` is `"mark_job_applied"`. The camelCase file and const are the camelCase of the snake_case tool name; the const suffix is always `Tool` (never `ToolDef` — that's the *type* in [tools/lib/types.ts](../src/server/tools/lib/types.ts)). A mismatch (a `promoteResume.ts` that defines `attach_resume_to_profile`, a `url.ts` that defines `fetch_url`) means a reader grepping the tool name can't find its file — don't introduce one. Shared tool infra lives in the sibling [`tools/lib/`](../src/server/tools/lib/) — `types.ts` (Hank's specialization of the platform tool contract in [platform/agent/tool.ts](../src/server/platform/agent/tool.ts)), `resolveEntityArg.ts`, `paginate.ts`, `slugLookupError.ts`. `toolError` and the schema derivation are platform: [platform/agent/](../src/server/platform/agent/). `tools/` itself is just `registry/` + `lib/`. **`tools/lib/` is abstract infra ONLY** — no domain-specific constant, schema, rule, or write (see the "Tool handlers are thin" section below).

## Tool handlers are thin — the logic lives in the domain layer

A tool `handle()` is the **agent I/O boundary**, nothing more. It does four things and stops:

1. Resolve the agent's slugs → ids (`resolve*BySlug`) and parse its local-time strings → `Date` (`parseEventDateTime`).
2. Call ONE domain function — in `entities/<domain>/` or `procedures/registry/`.
3. Format the agent-facing result string / shape the `toolError`.
4. Return.

Everything else — the `$transaction`, the DB writes, status computation, event→status mapping, the clear-on-transition reason nulling, cascades, slug minting — is **business logic and belongs in the domain layer**, so a second surface (a pipeline, a procedure, another tool) reuses the *exact* same behavior. The reference split is [`create_opportunities`](../src/server/tools/registry/createOpportunities.ts) (thin) → [`entities/opportunities/createOpportunities.ts`](../src/server/entities/opportunities/createOpportunities.ts) (the work): the tool translates slugs + local-time and formats; the entity owns the transaction, the seed events, and the slug mint. `mark_job_applied` / `close_job` / `draft_application` follow the same shape — the handler resolves + delegates + formats.

**Read tools:** a `SELECT` + markdown formatting is presentation — fine to keep in the tool. But a genuine read-*model* — a "which statuses count as active" default ([`listCompanyJobs`](../src/server/entities/jobs/listCompanyJobs.ts)) — is domain: extract a loader (returning a status *enum*, not the human phrase) and let the tool render. When the shape is set by a SCREEN rather than the domain, that loader is a view: `view_application_questions` renders [`loadApplicationView`](../src/server/views/application.ts), the same payload the user's application page draws.

**Reuse before you write a helper.** Before adding a function, grep `entities/<domain>/` + `procedures/registry/` for one that already does the job. The write **seams** are deliberately single-implementation — a second copy silently drifts from the first:

- **Timeline event + status-cache write** — [`logJobEvents`](../src/server/entities/jobs/logJobEvents.ts) (jobs) · [`logCompanyEvent`](../src/server/entities/companies/logCompanyEvent.ts) (companies) · [`logOpportunityEvent`](../src/server/entities/opportunities/logOpportunityEvent.ts) (leads). Never `prisma.jobEvent.create` + a hand-rolled status flip at a call site — `close_job`/`defer_job`/`mark_job_applied`/`log_job_events` and the bundled/close-company batch all go through `logJobEvents`. Each costs a CONSTANT number of statements whatever the item count (read prior state → decide in JS → `createMany` + [`bulkUpdate`](../src/server/db/bulkUpdate.ts)); a caller that also has its own writes calls `planJobEvents` and runs `plan.write(tx)` inside its own transaction rather than passing a transaction in.
- **Company status write** — always [`companyStatusFields()`](../src/server/entities/companies/companyStatusFields.ts) (populates the new status's reason pair, nulls the other two statuses' four fields). Hand-nulling only some columns is the exact bug it exists to prevent (it stranded a `pauseReason`/`blockReason` on a re-blocked/re-attached row).
- **Stubs / slugs** — `createCompanyStubs`, `mint*Slug`.

If the behavior is genuinely new, add it to the domain layer and have the tool call it — don't grow the handler.

## Tool dispatch in an agent turn

Agent turns dispatch tool_use blocks **sequentially** via [`runAgentTurn`](../src/server/platform/agent/runAgentTurn.ts). Every tool runs the same way: look the name up in `hankTools()`, `tool.parser.safeParse(input)`, then `await tool.handle(input, ctx)`. **The set is flat — there is no per-flow filter** (the old `hankTools(flow)` is gone with the flow column): Hank gets every tool every turn, including the additive CRUD set, so he can capture spontaneous information at any point. What used to be flow-scoping is now enforced inside the handler where it matters — `commit_profile` guards defensively in [`runCommitProfile()`](../src/server/procedures/registry/commitProfile.ts). There is **no streaming dispatch** — a tool that runs a long internal chain (the enrich batch behind `enrich_companies`) drains that generator inside its own `handle()` and returns one result; a simpler one (`scrape_jobs_for_company`) just `await`s a plain-async procedure.

Implications when adding a handler:

- **`ToolContext` is rebuilt per dispatch with a fresh `trace.parentToolUseId`.** Don't share mutable closure state across dispatches.
- **Tools that fan out internally** (`scrape_jobs_for_company`, the enrich batch behind `enrich_companies`) compose normally — the runner `await`s each tool's `handle()` (which awaits its own internal work) before dispatching the next tool.
- Agent turns are intentionally narrow; if one emits 5 tools per turn, the prompt is wrong (the procedures should drive most actions deterministically).
- To serialize an operation against itself, use a session-scoped lock inside the handler — don't reintroduce a worker pool.

## Tools that fan out internally

Every tool follows the simple `ToolDef<Input>` contract in [tools/types.ts](../src/server/tools/lib/types.ts) — sync request, single result. There is no streaming tool variant, and a new tool should not introduce one: the drafting / scan / shortlist work that would want phase captions is driven deterministically by the walkthrough state machine, not by a Hank tool.

A tool that runs a long internal procedure is still a plain `ToolDef` whose `handle()` awaits it and returns one result. A narrating procedure gets the tool's own `say` — typically a [`sayTo`](../src/server/contracts/events.ts) collector that keeps what Hank should hear (the `draft_application` tool keeps the failure lines) and drops the rest — and the enrich batch behind `enrich_companies` just omits its `onProgress`.

The thinner shape is a tool that just resolves its slug and `await`s a plain-async **procedure**: [`scrape_jobs_for_company`](../src/server/tools/registry/scrapeJobsForCompany.ts) → [`runScrapeJobsForCompany`](../src/server/procedures/registry/scrapeJobsForCompany.ts), whose scrape→persist core ([`runSyncCompanyBoard`](../src/server/procedures/registry/syncCompanyBoard.ts)) is the same one the walkthrough's on-entry board refresh runs — a thin tool wrapper and a pipeline call both delegating to one shared unit, the convention in [AGENTS.md](../AGENTS.md).

For multi-phase orchestrators (company enrich: URL hunt → commit → logo verify), the orchestrator is a procedure the tool wrapper calls. Key rules: spread `ctx` (`{ ...ctx, companyId }`) so `trace` and `signal` reach every sub-agent and outbound fetch; **bracket the procedure in a [trace span](../src/server/platform/runs/span.ts)** so its sub-agents nest under it in the run-tree inspector instead of flat under the tool; and **don't wrap the whole chain in a hard timeout wall** — per-sub-agent turn caps + the scrape's own timeout + the user's Stop button are the bounds. See [enrichCompanies.ts](../src/server/procedures/registry/enrichCompanies/enrichCompanies.ts).

**A phase does not stream its own captions.** Live in-flight visibility is the sub-agent `trace`, which renders in the expandable chip; the structured outcome is the procedure's RETURN VALUE. Don't add a progress-event channel a caller has to drain, and never smuggle an outcome through a formatted result string for a collector to re-parse.

## Entity params are slugs, not ids

Every LLM-facing tool param that identifies a company / job / opportunity / contact is a **slug**, not a cuid — named for the entity (`company`, `job`, `jobs`, `opportunity`, `contact`, `sourceJob`), loosened to `z.string()`, and resolved slug-**or**-id at the top of `handle` via `resolve*BySlug` from [entities/resolveBySlug.ts](../src/server/entities/resolveBySlug.ts). Result strings emit the slug too. The full convention (naming map, resolve-then-use, batch `resolveJobsBySlug`, mint-at-create with `mint*Slug`, and the deliberate list of things that stay cuids — widget payloads, the in-memory `Entry`, sub-agent I/O) lives in **[docs/entity-slugs.md](entity-slugs.md)**. A param named `jobId` invites the model to invent a cuid; `job` invites the slug it was shown.

## Normalize fixable URL inputs at the parser boundary

The cheapest "better error" is no error at all. Agents routinely hand URL params a bare hostname with no scheme; `z.string().url()` rejects that generically and `detectAts()` anchors on `^https?://` anyway. Every agent-facing URL param normalizes through [`normalizeUrlInput`](../src/shared/utils/url.ts) before validating:

```ts
url: z.string().transform(normalizeUrlInput).pipe(z.string().url()),
```

Order is load-bearing — the `.transform()` runs before `.pipe(z.string().url())`, so the validator sees the normalized form and the handler persists the canonical scheme-prefixed URL. `normalizeUrlInput` prepends `https://` only when there's no `scheme://` already; genuinely bad input still fails `.url()`. Applied at `test_scrape`, `fetch_url`, update-company `url`/`logoUrl`, and job `sourceUrl`. Use it on any new agent-supplied URL param instead of a bare `z.string().url()`.

## Replay + abort invariant

Anthropic's API rejects an assistant message containing a `tool_use` block unless the immediately-following user message contains a matching `tool_result`. If a runner crashes (or a reply is cut off — Stop, a dropped connection, or a mid-stream error) between persisting the assistant message and the tool result, replay would 400. [`loadSessionMessages`](../src/server/agent/session/) defends against this by post-processing rows **convert → coalesce → strip → repair**: pipeline UI blocks render to text, `coalesceSameRole` merges consecutive same-role messages (conversion can leave back-to-back assistant messages, also rejected), then `stripOrphanToolResults` and `repairOrphanToolUses` run **last** — the latter injects synthetic `is_error=true` tool_result blocks for orphan `tool_use`s. Coalescing never changes the user/assistant sequence, so keep it before the repair passes. Don't remove `repairOrphanToolUses` — it's the only thing between a mid-tool crash and a permanently-broken session.

The **Stop button** leans on the same machinery. The stop endpoint aborts a `runController` that [`runUserMessage`](../src/server/agent/runtime/runUserMessage.ts) threads through every Anthropic SDK call and into `ToolContext.signal` for every dispatch. It's **single-press and immediate** — no soft/hard two-tier (the old dead `softStop` flag + 5s timer are gone):

- One bodyless `POST /api/chat/stop` calls `runController.abort()` (see [`activeRuns.ts`](../src/server/platform/agent/activeRuns.ts)), tearing down the in-flight model stream + the currently-running tool at once. `runAgentTurn` catches the `APIUserAbortError`, degrades to the partial that streamed (`stopped:true`), and the runner persists it via `appendAssistantMessage(..., { stoppedByUser: true })` — including any `tool_use` blocks, deliberately **without** matching `tool_result` rows. `repairOrphanToolUses` catches them on next replay. Don't synthesize per-stop `tool_result` rows; you'd duplicate the loader's recovery and create two divergent paths.
- **The same save-partial path also fires for two non-Stop cut-offs**, so `stoppedByUser` marks any interrupted reply, not just a Stop press: a transient server↔Anthropic socket drop (`isTransientStreamError` → `stopped:true`, clean end) and a genuine mid-stream fault (an API 4xx/5xx that isn't a socket drop → `errored:<err>`; the runner persists the partial, records usage, then **re-throws** so the error still surfaces via the key-modal classification). [`loadSessionMessages`](../src/server/agent/session/) injects a cause-neutral `STOPPED_REPLY_RESUME_NOTE` after a cut-off reply so Hank can offer to continue.

**When adding a handler that wraps an Anthropic SDK call, an outbound `fetch()`, or a sub-agent — forward `ctx.signal`** (`{ signal: ctx.signal }` / `runMySubAgent({ …, signal: ctx.signal })`). The helpers null-check, so pass it verbatim. Forgetting it means Stop only closes the SSE while the server keeps spending tokens. And because Stop now rips a tool **mid-flight**, a handler that does multiple writes must be abort-safe — wrap them in one `prisma.$transaction` (or make them idempotent/resumable) so a partial can't desync the audit-event log from a status cache.

## Tool errors

`ToolResult.error` is a structured `{ code, message, dedupHint? }` — build it with [`toolError(code, message, dedupHint?)`](../src/server/platform/agent/toolError.ts), never a hand-written `{ content, error: true }`. Streaming tools keep a boolean `error` and use `toolErrorStreamResult(...)` instead; both bake an inert `<!--tool-error:{…}-->` marker onto `content` so audits/dashboards parse one stable token via `parseToolErrorMarker()` (the live chip strips it via `stripToolErrorMarker()`; markdown surfaces hide the HTML comment).

- **`message`** — the human-readable, LLM-facing text the agent reads.
- **`code`** — a broad bucket picked from the `ToolErrorCode` union (the authoritative set + when-to-use-each lives in [toolError.ts](../src/server/platform/agent/toolError.ts) — read it before picking one, don't re-list it here). The specific "why" lives in `dedupHint`, so a debatable code is never load-bearing.
- **`dedupHint`** — the AdminNote `dedupKey` convention `<source>:<failure mode>:<input shape>` (e.g. `view_application_questions:unsupported:greenhouse`). Pick it deliberately and grep for collisions (AGENTS.md "Admin observation gotchas").

[`runAgentTurn`](../src/server/platform/agent/runAgentTurn.ts) returns `toolError(…)` for unknown tool / parse failure / thrown handler exceptions and plumb the error into the persisted `tool_result` block as `is_error: true` (the model sees it on next-turn replay) and into the `tool_use_complete` SSE event (the chip turns red).

**What needs a `toolError`:** the operation didn't happen and the agent must not believe it did — `GATE_BLOCKED` / `INVALID_INPUT`; an identifier couldn't be resolved — `ENTITY_NOT_FOUND` / `AMBIGUOUS_INPUT` (check explicitly, don't let a raw `P2025` bubble from the dispatch wrapper); a transport failure — `UPSTREAM_FETCH_FAILED`. **What doesn't:** informational empty states the agent can act on (an empty `read_memory` note, empty `list_companies`). Litmus: if the agent would correctly proceed by reading the content, return plain `{ content }`; if it should not believe its plan changed anything, `toolError`. A system-prompt rule also tells Hank never to narrate a failed mutation as success.

**Actionable content.** The `message` should say what it tried (name the entity/operation), why it was blocked (the specific invariant), and what to do (name the resolving tool(s), and include the blocked entities' **slugs** — capped at 10–15 — so the agent doesn't have to re-fetch state). When a gate rejects multiple bad states, **name the state, not just the desired one** — bucket blocked ids by current status and emit a per-bucket fix sentence; a blanket "do tool Z" misleads when a different state needs a different tool. Note there is no cross-enum reason validation to write: the status tools are one-tool-per-status, so a job reason and a company reason are never parameters of the same call. See [lifecycle.md](lifecycle.md).

## Mid-turn view refresh: `affectsViewedState` + `refresh_viewed_state`

A tool that mutates user-visible state (dashboard buckets, focused company/job/opportunity views) triggers a mid-turn refresh, or the user sees stale data until the turn's `done` event. **The default is opt-OUT** — a def that leaves `affectsViewedState` unset counts as `true`, so a forgotten flag still refreshes (a redundant refetch is cheap; stale data on screen is not).

- **Mutation tools:** do nothing — the unset default already refreshes. [`runAgentTurn`](../src/server/platform/agent/runAgentTurn.ts) reads the flag straight off the dispatched tool's def (unset → `true`), so a new tool is covered automatically — nothing to register.
- **Pure reads / non-visible writes opt OUT** with an explicit `affectsViewedState: false` — read-only tools (`list_*`, `read_*`, `fetch_url`, `list_job_events`), focus-only routing (which pushes its `focus` UiEvent payload inline, so a refetch is pointless), and memory-note/AdminNote/observation-channel writes. Setting `false` just skips a wasted fetch; forgetting it only costs a redundant one.
- **Side-effecting "getters" refresh correctly by default** — `view_application_questions` (lazily fetches + persists `applicationQuestions`) and `read_job_description` (auto-promotes NEW/PITCHED → SCANNED) read like reads but mutate viewed state, so leaving them unset is right. Don't reflexively mark a `get_*` tool `false` without checking the handler for writes.
- **Company set-aside tools** refresh too: `block_company` and `update_company_interaction` ([updateCompanyInteraction.ts](../src/server/tools/registry/updateCompanyInteraction.ts) — corrects one company's status + reason as a pure row write, non-handoff so Hank keeps working after).

Server-side: [`runAgentTurn`](../src/server/platform/agent/runAgentTurn.ts) reads the flag off the def, tags the `tool_use_complete` SSE event, and the client debounce-refetches `/api/dashboard` + viewed-entity payloads (~300ms trailing; the `done` handler cancels any pending debounce).

**Deterministic procedures** (the walkthroughs, the watchlist enrich loop) mutate state without dispatching a tool, so they instead say `{ type: "refresh_viewed_state" }` **immediately after a persist** (not on a pre-write "Drafting…" status line). It carries no payload, isn't a content block, and the client calls the same debounced refresh. `pipeline_widget` events already refresh for free. Set `affectsViewedState: false` to skip the refetch on read-only tools, chat-text-only tools, and tools that only write `MemoryNote`/`AdminNote`/observation channels. When in doubt, leave it unset — the default refreshes, and a redundant refresh is cheap while a missing one leaves stale data on screen.

## How a tool talks back: `ctx.say`, `ctx.queue`, and `handoff`

**Tools are dumb.** A tool does its one thing and reports back; it never decides what runs after it. Two hooks on its [`ToolContext`](../src/server/tools/lib/types.ts):

- **`ctx.say`** shows something: a panel move (`{type:"ui"}` — `sayUiEvents(ctx.say, events)`) or a status line (`ctx.say(statusEvent(…))`). It's typed to exactly those two — never text (that's the model's) and never a widget (asking the user is a procedure's job). The loop shows what was said once the tool's chip completes, in order, and persists status lines on a follow-up row written after the tool_result. Saying something never ends Hank's turn — he reads the tool's result and carries on ([runtime.md → Provenance](runtime.md#provenance-the-system-note-channel)).
- **`ctx.queue(entry)`** hands Hank's request to a procedure. Only a tool with `handoff: true` may call it.

A **handoff** tool is an ENTRY into a sequence: it resolves what Hank asked for into an [`Entry`](../src/server/contracts/entry.ts) and queues it — `company_walkthrough`, `work_on_job`, `find_companies`, `commit_discovery`, `find_jobs`, `commit_job_search`, `show_whats_next`, `scrape_jobs_for_company` (after scraping, the company walkthrough), `commit_shortlist` (after committing, the walkthrough's continuation), and `commit_profile` (the chooser — or the search Hank names in `next` — only when the verdict passes). A turn that queued something ends Hank's agent loop and the chat loop runs the Entry — no free post-handoff turn in which to narrate (and invent) a surface the procedure hasn't drawn. **One hand-off per turn**: a second `queue` throws, and Hank reads it as a `STATE_CONFLICT` error. **A handoff that fails hands nothing off**: a queue from a tool that then returns an error is dropped, so Hank reads the error and keeps going. What `find_jobs` starts [runs in the background](runtime.md#background-work), so the message it ends is over in seconds; `stop_job_search` ends the search early and is a mutation, not a handoff, so "stop that and look for this instead" is the two calls in one turn.

**Mutations are never handoff — and move nothing.** `close_company` / `pause_company` / `block_company` / `caught_up_company` finish a company, but finishing is not entering, and the flag has a real cost: it ends Hank's turn, so it would cut his reply off mid-sentence and cap "pause these six" at one. They report **`ended: "company"`** on the `ToolResult` instead — a fact the chat loop reads after the message to file the stretch away once ([`procedures/registry/wrapSegment.ts`](../src/server/procedures/registry/wrapSegment.ts)), however many companies ended. It never brings up the chooser: moving on is Hank's explicit next call — hand off to what the user named, or `show_whats_next`. Use a result field rather than the flag whenever *whether* something ended is an OUTCOME: a set-aside that errors ended nothing. Role-level `mark_job_applied` / `close_job` / `defer_job` end one row and report nothing.

**Every widget answer has a tool.** Typing instead of clicking goes to Hank, so a click's effect must be reachable by a tool too — `company_walkthrough`'s `revive` is the typed form of the revive widget's "yes". Each answer in [widgets/registry/](../src/server/widgets/registry/) names its tool.

**TypeScript won't catch a stray result field.** A tool's `handle` return type is inferred from its body, so an object literal with an extra property (say, a `next` that belongs in `ctx.queue`) compiles and silently does nothing. Show and hand off through the two hooks, not through the result.

## `ToolContext` IS a `RunContext`

A tool dispatch is just one more place deterministic work runs for a user, so `ToolContext` is [`RunContext`](../src/server/platform/runContext.ts) (`userId` / `sessionId?` / `trace?` / `signal?` / `runId?` / `timeZone?`) plus a **required** `sessionId` — a tool only ever runs inside a chat dispatch. **This doc owns the trace plumbing; sub-agents.md points here.**

[`runAgentTurn`](../src/server/platform/agent/runAgentTurn.ts) assembles it once per dispatch, setting `trace.parentToolUseId` to that tool's own tool_use_id so anything the handler spawns nests under its chip. `trace.onTrace` lands each push twice: as a `parentToolUseId`-tagged `LoopEvent` streamed live to the client, and into an in-memory tree persisted to `ChatMessage.traces` at the end of the loop iteration. `signal` is the run's stop/abort signal (see Replay + abort above).

**A handler forwards `ctx` verbatim — there is nothing to convert.**

```ts
const result = await runMyProcedure({ ...ctx, companyId });
```

Every field is optional on `RunContext` and the sub-agent runner null-checks, so a handler running outside the chat (scripts, cron) needs no branch. **Never hand-build `{ onTrace: …, parentToolUseId: … }` in a handler** — that's re-introducing the runner-side shape this replaced, and it's how `scrape_jobs_for_company` silently lost its whole trace subtree (its args type had no trace field, so the sub-agents it drove were invisible in the inspector even though a chip existed to nest them under).

**How traces render.** `runSubAgent` emits `trace_text` per model text block and `trace_tool_start` / `trace_tool_complete` around each **read-tool** call. Multi-stage sub-agents drop a `trace_text` separator between stages. The streaming event union carries an optional `parentToolUseId?`; when set, the client routes the event into the named parent's `children` array (recursively) instead of top level — same `applyEvent` reducer, just nested (see [ui.md → Recursive tool segments](ui.md)).

**Only real tools get tool spans.** A PROCEDURE traces as a `trace_span_start`/`trace_span_complete` pair, deliberately a different event kind — the run-tree inspector keeps the nesting level, and the chat's `convertTrace` FLATTENS spans so a procedure never renders as though Hank had called a tool. A sub-agent's **output schema** is never traced as `trace_tool_start`/`trace_tool_complete` — it is not a tool call (see [sub-agents.md](sub-agents.md)), its payload is already the parent tool's return value, and rendering it put an internal schema name on screen as though Hank had called a tool. Transform sub-agents therefore emit a plain `trace_text` caption on start and a `trace_text` on failure, and stay silent on success; `compactSummarySubAgent` (compaction) does the same and no longer announces a fabricated `write_session_summary` tool that never existed. If you add a sub-agent, do not synthesize a child tool step for its forced call.

**Traces are informational, not replayed.** The model never sees `ChatMessage.traces` — `loadSessionMessages` reads from `content`, not `traces`. Don't smuggle logic-bearing signal through a trace; if the agent needs to remember something, put it in the assistant message content or `MemoryNote`. The tree is recursive `{ steps: TraceStep[] }` keyed by root toolUseId, serialized to the `traces` JSONB column (skipped when empty) and re-attached as `Segment[]` children on load. Builder in [traceAccumulator.ts](../src/server/platform/runs/traceAccumulator.ts).

## Tools never emit widgets

A widget is a question, and asking the user is a procedure's job — so no tool emits one, and `ctx.say` is typed so a tool can't. A tool that wants the user to choose something hands off (`ctx.queue`) to the procedure that asks: `show_whats_next` for the chooser, `company_walkthrough` for a company's roles. How a widget streams, persists, and gets answered is in [runtime.md → Widget event protocol](runtime.md#widget-event-protocol); the client rules for building one:

- **Commit via marker, not a custom endpoint** — the widget builds a `<!--widget-response:{kind,…}-->` marker via [`buildWidgetSubmissionMessage`](../src/client/components/Chat/widgets/types.ts) and calls `send(marker)`; it arrives as an ordinary user message, which [`answerWidget`](../src/server/widgets/answerWidget.ts) answers deterministically (one file per kind under [widgets/registry/](../src/server/widgets/registry/)) before any LLM routing.
- **Every answer has a tool.** Typing instead of clicking dismisses the widget and goes to Hank, so whatever a click does, a tool must be able to do too.
- **Own action button, not the Composer's Send** — the widget renders its own primary button; Send is never routed into a widget.
- **Mid-stream clicks are held, they don't drop** — widget buttons are not gated on `streaming`; a click during a streaming turn is captured into `chatStore.deferredSend` and auto-fires once the run ends (same path handles the `ALREADY_STREAMING` refusal). Don't reintroduce a `streaming`-conditional early-return in a widget action handler.
- **A retired kind degrades, it doesn't break.** Old history can carry a kind that's since been removed from [widgetKinds.ts](../src/shared/widgetKinds.ts): the client shows a short "older question" note ([RetiredWidget.tsx](../src/client/components/Chat/widgets/RetiredWidget.tsx)) and Hank's replay a line saying so. So removing a kind is deleting it — no replay stub to keep.

## Cross-references

- **Event-to-status denormalization** (`EVENT_TO_STATUS` / `OPPORTUNITY_EVENT_TO_STATUS`, and the APPLIED-is-its-own-write-path via `mark_job_applied`) → [docs/lifecycle.md](lifecycle.md).
- **Opportunity + contact tool catalog** (`create_contact`, `create_opportunities`, `create_jobs`, `update_job_interaction`, `read_application_drafts`, etc. — all simple `ToolDef`s assembled by [`hankTools`](../src/server/agent/hank/toolset.ts), ownership-scoped by `ctx.userId` with find-then-mutate) → [docs/flows.md → Inbound opportunity](flows.md).
- **Hidden tools:** the `HIDDEN_TOOLS` suppression mechanism (two in-sync sets in [streamingCore.ts](../src/server/platform/agent/streamingCore.ts) + [views/chatTranscript.ts](../src/server/views/chatTranscript.ts)) is still wired but the sets are empty — every tool surface is currently visible. Keep it for a future admin-telemetry tool; don't delete the sets.
