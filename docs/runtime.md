# Chat runtime

Source of truth for how a user message runs: what happens before the LLM, when the deterministic layer takes over, and where each piece of behavior lives. Read this before changing turn routing, a prompt, or the sub-agent inventory.

**There is no persisted flow state and no state machine.** A message runs as a short chain of **steps**, each one a procedure that ends by naming what runs next or by leaving the user something to answer. Profile intake is a per-turn derived prompt switch, and there is no orchestrator above any of it — a Haiku router that classified intent once existed and was removed, because the layer below always had strictly more context. Don't reintroduce one: if you need routing, give Hank a handoff tool.

Two words are load-bearing and mean different things: a **procedure** is a reusable multi-step chain ([procedures/registry/](../src/server/procedures/registry/)); "flow" is now only informal English for a user-facing sequence — it names no type, column, or directory.

## The vocabulary: Entry and StepOutcome

Everything about routing is two types in [contracts/entry.ts](../src/server/contracts/entry.ts):

- **`Entry`** names a procedure to run and its arguments. Each kind is named for the procedure it enters — which, where Hank can queue it, is also his tool's name: `company_walkthrough`, `work_on_job`, `opportunity`, `find_companies`, `commit_discovery`, `find_jobs`, `commit_job_search`, `show_whats_next`, and `hank` (Hank takes the next turn, optionally opening on a synthetic `nudge` and `profileGaps`).
- **`StepOutcome`** is how every step ends: `{ next?: Entry, ended?: Segment, stopped?: true }`. A `next` means "run this now"; no `next` means "the user has something to answer" and the message is over. `ended` is a **fact** about a write the step made (a company, a discovery round, or a role search finished — `Segment`) — it never routes anything. `stopped` means the user hit Stop.

An Entry is **never persisted** ([background work](#background-work) isn't one that was: it has no `next` and can't route anything). A procedure that needs the user ends the message; their answer arrives as a new message and re-enters through an Entry, and every procedure re-derives its position from the database rather than from a step number. That's what keeps a queue from outliving its message: a queue that survives into the next one is a persisted state machine by another name.

Four things produce an Entry, and nothing else does:

1. **A click** — a widget answer or a panel's "Looks good" ([widgets/answerWidget.ts](../src/server/widgets/answerWidget.ts)).
2. **Hank, through a handoff tool** — `ctx.queue(entry)`.
3. **A step that finished** — its `next`.
4. **The chat loop itself**, for an empty send (`show_whats_next`).

## High-level shape

Every user message enters through [`runUserMessage`](../src/server/agent/runtime/runUserMessage.ts), which owns **the run** — steps 1-3 below, true of any message regardless of what it says — and then hands the message to [`runChat`](../src/server/procedures/registry/chat/runChat.ts), the chat procedure, for the rest. That split is load-bearing: everything from step 4 down is a decision about companies, roles, and profiles, and `agent/runtime/` is not allowed to know what those are.

1. **API-key gate.** [`resolveLlmClient(userId, {model: HANK_MODEL})`](../src/server/platform/llm/resolveClient.ts) throws `NoDeepseekKeyError` → typed SSE `error` event → the chat client pops the blocking modal. This is the **authoritative** first-turn gate (the first-load check in [page.tsx](../src/app/page.tsx) is best-effort — it can't see the server env). The same step refuses a message from an account that has spent its server-key budget (`SERVER_KEY_BUDGET_SPENT`, before anything is written), and once the run is registered it watches the spend ceiling: crossing it aborts the run exactly as Stop does, so what already streamed is kept ([cost.md → Per-account budget](cost.md#per-account-budget-on-the-server-key)).
2. **Concurrency guard.** [`claimSessionForNewRun(sessionId)`](../src/server/platform/agent/activeRuns.ts) refuses a **genuinely live** run with `{type:"error", code:"ALREADY_STREAMING"}` before persisting anything. A run that was already aborted is **reclaimed** rather than allowed to lock the session.
3. **Register the run** so `/api/chat/stop` can find its `AbortController`, mint the `runId` stamped on every row the run produces (powers [/admin/runs](admin.md#run-tree-inspector-adminruns)), and set `deadlineAt` on the RunContext (`RUN_MAX_MS`, 30 min). [`watchRun`](../src/server/platform/agent/runWatch.ts) watches it from here: a run that keeps making progress keeps going, one that gives no sign of life for `RUN_STALL_MS` (5 min) is aborted, and one that ignores even that is abandoned so the session is free again. Either way the chat gets an error row saying so.
4. **Own the user's message** — [`openUserTurn`](../src/server/procedures/registry/chat/openUserTurn.ts), before anything that can fail.
5. **Promote due interviews** — [`flipDueInterviewsToDebrief()`](../src/server/entities/jobs/flipDueInterviews.ts), before anything reads statuses.
6. **The first step.** A click the message carries → its answer ([`answerWidget`](../src/server/widgets/answerWidget.ts)) — deterministic, no LLM. Anything typed (or panel marks sent with an empty composer) → `{kind: "hank"}`. An empty send → `{kind: "show_whats_next"}`.
7. **Run steps** through the one router, [`runEntry`](../src/server/procedures/registry/chat/runEntry.ts), until a step names no `next`. Capped at `MAX_STEPS` (8) so a hand-off cycle can't loop, and a step isn't *started* with under a minute left before `deadlineAt` — the user gets "say the word and I'll keep going" instead of a step the deadline rips mid-write (a running step reads `deadlineAt` itself and bails resumably).
8. **After the last step**, file away what the message finished: if any step reported `ended`, run [`runWrapSegment`](../src/server/procedures/registry/wrapSegment.ts) (consolidate memory → compact the transcript) **once**, however many companies ended; otherwise, if the history Hank's next turn will replay has grown past `SNIP_AT_CHARS`, snip its old long blocks to short summaries ([snip.ts](../src/server/agent/session/snip.ts)), and run the wrap with subject `long_stretch` only if it's still past `LONG_STRETCH_CHARS` after that. Both are measured on the replay (`replayedTranscriptChars`), never on the stored rows, which also hold thinking, widget payloads and attachment bytes he isn't sent. It runs last because it's slow (two LLM passes) and the user has nothing to wait for — a named next company shouldn't wait behind the last one's filing. Then, unless the run was stopped, it starts [`runWriteSnipSummaries`](../src/server/procedures/registry/writeSnipSummaries.ts) without waiting for it: the summary each long block in the replay is still missing, for when that block is snipped ([memory.md → Snipped blocks](memory.md)). The size-triggered snip is the one thing that waits for it, so a block is never snipped while its summary is on the way.

**Why the wrap-up keys off `ended`, not off "the chooser came up".** Half a dozen paths bring up the chooser with nothing having ended (a declined revive, finished profile intake, a stale pick), so they're two different things on purpose: `ended` is a fact a write reports; `next: show_whats_next` is routing. Merging them compacts on every one of those paths.

## The `hank` step

[`runHankTurns`](../src/server/procedures/registry/chat/hankTurns.ts) loops Hank turns up to `MAX_AGENT_LOOPS` (20) so a multi-tool sequence finishes in one message (`create_jobs`, read the ids off the result, then `log_job_events`). The loop ends when Hank stops calling tools **or** a turn queued an Entry — which becomes the step's `next`. Between turns it tracks how long it is since Hank last said anything; past `REPORT_PROGRESS_AFTER_MS` (3 min) his next turn carries a note telling him to say in a sentence where things stand, then carry on. One derived read picks his prompt body: `profileIntake = !(await isProfileObviouslyReadyToSearch(userId))`, the search bar's length rule over two memory slots via Postgres, no LLM. Finishing setup brings up the chooser only through `commit_profile`, a handoff that queues `show_whats_next` when its verdict passes — the slots filling up is not a signal (Hank's own `write_memory` does that mid-conversation).

A step that opens on a `nudge` answers it on its first turn only — the nudge goes at the end of that turn's history as the user turn Hank answers, and is never stored. It always lands: when the history already ends on a user turn (a click's label, the results of the hand-off that led here) it joins that turn, because the label alone doesn't say what the step is for.

**A session whose first row isn't the user's keeps that row.** A cold start is answered from a nudge, so the session opens on Hank's greeting (or on the chooser) with no user row above it. [`loadSessionMessages`](../src/server/agent/session/loadTranscript.ts) replays those rows behind a stand-in user turn — the nudge itself while the session has no user row yet (the loop passes it again as `unstoredOpening` on the step's later turns), a fixed "(The user opened the chat without typing anything.)" from then on. Dropping them as headless orphans is right only after compaction has cut the head off; without it, Hank's own greeting vanished from his context on the next message and he introduced himself twice. The "you are mid-conversation" banner keys off the same replay: it is on once some assistant turn in the history carries text, so a first reply that begins with a tool call can still greet.

Under it sit two runtime helpers that know none of this: [`runHankTurn`](../src/server/agent/runtime/runHankTurn.ts) runs ONE Hank turn (resolve the key → load the transcript → stream → persist → meter) and [`runAgentTurn`](../src/server/platform/agent/runAgentTurn.ts) streams the completion and dispatches its tools. They stay domain-free by inversion: the prompt arrives as a **builder**, and what comes back is every dispatched tool's raw result plus `queued` — the one Entry a handoff tool queued, carried but never read.

## The invariant: nothing runs that wasn't named

Deterministic work runs only when something explicitly names it: a click, a handoff tool Hank called **this turn**, or a step's `next`. A quiet free-text turn — he answered, asked, ran reads or record-only writes — runs **nothing** after his reply. There is no behind-his-back re-derivation.

**Tools are dumb.** A tool does its one thing and reports back; it never decides what runs after it. It shows things through `ctx.say` — a panel move or a status line, never a widget (asking the user is a procedure's job) — and a **handoff** tool hands Hank's request to a procedure through `ctx.queue`. From there the procedure decides every hop. Three rules on the queue, enforced by `runAgentTurn`:

- **Only `handoff: true` tools may queue.** Every tool is statically one or the other.
- **One hand-off per turn.** A second `queue` call in the same turn throws `HandoffConflictError`, which reaches Hank as a `STATE_CONFLICT` tool error. The first hand-off still ends his turn, so he reads that error when he next speaks; the prompt tells him to hand off to one thing and say the other comes after.
- **A handoff that fails hands nothing off.** A queue from a tool that then returns an error is dropped, so Hank reads the error and keeps going. (Detecting a handoff by tool *name* instead would end his turn on a failed one and drop the user onto the chooser.)

| Handoff tool | Queues |
| --- | --- |
| [`company_walkthrough`](../src/server/tools/registry/companyWalkthrough.ts) | `company_walkthrough` — whichever rung it lands on (scrape / prescan / scan / shortlist / role picker). The only shortlist entry. `revive: true` is the typed form of the revive widget's "yes". |
| [`work_on_job`](../src/server/tools/registry/workOnJob.ts) | `work_on_job`, for a role the user **named** — the prose counterpart to a `next_job_picker` pick. Both go through [`promoteJobForWork`](../src/server/entities/jobs/setJobAside.ts). |
| [`find_companies`](../src/server/tools/registry/findCompanies.ts) | `find_companies`, which searches and opens the discovery panel. |
| [`commit_discovery`](../src/server/tools/registry/commitDiscovery.ts) | `commit_discovery` — adds every still-checked company, records the unchecked ones. |
| [`find_jobs`](../src/server/tools/registry/findJobs.ts) | `find_jobs`, which checks the profile says enough and starts the search [in the background](#background-work). The message ends there; the search leaves a note with a link to its board. |
| [`commit_job_search`](../src/server/tools/registry/commitJobSearch.ts) | `commit_job_search` — settles the role search's board and adds the companies behind the picks; then the `just_added_picker` card of those picks. |
| [`commit_profile`](../src/server/tools/registry/commitProfile.ts) | `show_whats_next` when the profile check passes — or the search Hank named in `next` (`find_jobs` for a user who came asking for roles, `find_companies` for one who came asking for company ideas). Nothing when it fails. |
| [`scrape_jobs_for_company`](../src/server/tools/registry/scrapeJobsForCompany.ts) | `company_walkthrough` after the scrape, which scans + shortlists the new survivors. |
| [`show_whats_next`](../src/server/tools/registry/showWhatsNext.ts) | `show_whats_next` — it emits no widget itself, so the chooser has one renderer. |
| [`commit_shortlist`](../src/server/tools/registry/commitShortlist.ts) | `company_walkthrough` with `continuation: true`, after applying the board's stances — the continuation never re-scrapes; settling a round must not start a new one. |

**Mutations are deliberately NOT handoffs, and move nothing.** `mark_job_applied` / `close_job` / `defer_job` and the company set-asides (`close_company` / `pause_company` / `block_company` / `caught_up_company`) do their one write and stop; the set-asides report `ended: "company"` and drop the panel to the dashboard. A handoff ENDS Hank's turn — right for entering a sequence, wrong for a mutation: it would cut his reply off and cap "pause these six" at one company. Moving on is Hank's separate call: hand off to what the user named ("done with Stripe, let's do Mistral" → `close_company` then `company_walkthrough`), or `show_whats_next` if they named nothing. A set-aside never puts the chooser up on its own: a chooser on top of "let's do Mistral" overrides the direction the user just gave.

**Every widget answer has a tool.** The client hides a widget once the user types, and Hank answers the text — so anything a click can do, a tool must be able to do too, or typing "yes, bring it back" dead-ends. Each answer file in [widgets/registry/](../src/server/widgets/registry/) names its typed equivalent.

**Work may outlive the message it was named in.** A role search is still named by a click or by `find_jobs`; it just isn't over when the message is. That doesn't loosen the rule, because of what background work isn't allowed to do: see [Background work](#background-work).

**Relay, don't hide.** The flip side: deterministic work that *does* run must not change state behind Hank's back. Two mechanisms. (1) **Compaction-summary re-injection** — `runCompactSession` truncates the transcript and writes `ChatSession.summary`; `loadSessionMessages` re-injects that summary at the head of context whenever a cutoff dropped messages, and `search_chat_history` finds the dropped messages themselves ([memory.md → Session + admin](memory.md#session--admin)). (2) **`pipeline_activity` blocks** — a Hank-**only** note channel for otherwise-silent bookkeeping (the wrap-up's consolidation + compaction, `runCommitProfile`'s compaction). Persisted as a lone block on an assistant row; the **client drops it**, while replay renders it as a system note prefixed "Between turns (automatic bookkeeping — the user did NOT see this…)".

## What's next (between things)

[`runWhatsNext`](../src/server/procedures/registry/whatsNext/index.ts) is the rung walker deciding what happens between pieces of work. Only rung 0 — the profile gate at the **search** bar — fires an LLM ([`profileEnrichmentCheckSubAgent`](../src/server/subagents/registry/profileEnrichmentCheck.ts), gated by a deterministic pre-check, so a user whose profile obviously says what they're looking for pays one Postgres round-trip and zero LLM). Full rung semantics + option tiers: [flows.md → What's next](flows.md#whats-next--the-between-things-picker).

The `show_whats_next` entry, [`runShowWhatsNext`](../src/server/procedures/registry/whatsNext/index.ts), is the chooser's **one renderer**, reached from Hank's tool, a finished walkthrough, a declined revive, and an empty send. Rung 0 open → it hands to Hank with the gaps (`next: {kind: "hank", nudge, profileGaps}`), so he opens on the specifics; otherwise it emits the `next_company_picker` and waits. `computeWhatsNextOptions` is the options-only half.

## Hank's prompt + tools

There is one Hank and **one tool set** — no per-flow filter. Lives in [src/server/agent/hank/](../src/server/agent/hank/):

- [`system.ts`](../src/server/agent/hank/system.ts) — `buildHankSystem({profileIntake, profileGaps?, timeZone?, watchlist?, dueItems?, recentClientErrors?, profileContext?, panelPath?, continuing?})`. Composes a shared preamble + the **profile-intake or main body** (picked by `profileIntake`, not by a stored mode) + the switchable-watchlist block. The "What you know about the user" block from [`loadHankProfileContext`](../src/server/agent/hank/profileContext.ts) renders into **every** turn and carries the de-bias rules (judge fit on the actual thesis; never declare a location mismatch from the visible-role sample alone) — keep those in sync with the scan/shortlist sub-agent prompts. Returns `{full, afterHistory, staticText, staticHash, volatile}` so [/admin/runs](admin.md) can dedupe the ~70KB skeleton. **What changes nearly every message is not in the system prompt**: the `# Today` clock, what's come due ([`dueContext.ts`](../src/server/agent/hank/dueContext.ts)), the open boards ([`shortlistBoardContext.ts`](../src/server/agent/hank/shortlistBoardContext.ts)), the On the user's screen block and `<recent-client-errors>` go into `afterHistory`, which [`runHankTurn`](../src/server/agent/runtime/runHankTurn.ts) sends as a `role:"system"` note after the replayed conversation. DeepSeek caches a request by its prefix, so a section ahead of the conversation that changes per message re-bills the whole conversation on every message. The big sections that change only now and then (the profile, the discovery list, the watchlist) stay in the system prompt, where they cost a re-bill only on the message that changes them. A section after the conversation is re-billed on every call, so it has to stay small: the board block lists the picks, the borderline roles and the undecided ones, and gives a pile of passes as a count plus the rows the user has touched — `show_shortlist_board` / `show_job_search` read the rest back. There is no "current focus" block — focus is ephemeral. Hank works from the conversation, the clickable chips, and an **On the user's screen** block rendered from the right panel's URL path (sent with each message), which is what lets "draft this one" resolve without a guess.
- [`toolset.ts`](../src/server/agent/hank/toolset.ts) — `hankTools()`, one import per tool from the flat registry under [tools/registry/](../src/server/tools/registry/). Which tools may queue is the `handoff` flag on each def — there is no name list. Five tools (`fetch_url`, `test_scrape`, `probe_ats`, `test_recipe`, `read_reusable_application`) are sub-agent-only and deliberately absent here while still living in the registry.
- [`call.ts`](../src/server/agent/hank/call.ts) — the call's parameters, all three next to the prompt they apply to: `HANK_MODEL` (the one pin), `HANK_MAX_TOKENS`, and `HANK_REASONING`. Same trio a `SubAgentDef` declares.

[`runAgentTurn`](../src/server/platform/agent/runAgentTurn.ts) is the shared streaming loop: it streams a completion, dispatches `tool_use` blocks **sequentially**, shows what each tool said (`ctx.say`) once its chip completes, and returns `{content, toolResults, emittedStatusLines, queued, dispatched, stopped, errored, usage, stopReason}` for the caller to persist. **Extended thinking is on**, declared as `HANK_REASONING` in `call.ts` and applied here — the main agent is the only *unforced* agent, and thinking is incompatible only with a forced `tool_choice`, which is why every sub-agent takes an injected `analysis` scratchpad instead ([sub-agents.md](sub-agents.md)). Thinking deltas aren't streamed, so reasoning stays internal, and `normalizeThinkingForReplay` keeps persisted history API-valid.

## The state-change writes

Company / job state changes are plain `entities/` writes, split by what they do:
[`companies/setCompanyAside.ts`](../src/server/entities/companies/setCompanyAside.ts),
[`companies/resumeCompany.ts`](../src/server/entities/companies/resumeCompany.ts),
[`jobs/setJobAside.ts`](../src/server/entities/jobs/setJobAside.ts),
[`jobs/markJobApplied.ts`](../src/server/entities/jobs/markJobApplied.ts).
Each performs one coherent transaction and **returns facts** — no prose, no `UiEvent`. Hank's wrapper tools call these; deterministic code calls them directly.

They are a **mutation layer, not a step-chaining procedure**: a coherent set of WRITES belongs in `entities/`, which is why the segment wrap lives in `procedures/registry/wrapSegment.ts` and there is no `wrap` parameter. Two things the caller owns, not the write: the **panel** (`buildShowEvents` — focus is ephemeral, so a switch emits show events from the tool or the procedure) and the **wording** (see below).

| Function | What it does |
| --- | --- |
| `switchToCompany` | Bump a non-terminal company to APPLYING so rung 1 won't pull the user back to the prior one. Refuses CLOSED (terminal) and BLOCKED (needs a revive) with a reason **code**; the caller words the refusal. |
| `closeCompany({reason, note?})` | Bulk-close non-terminal jobs (`NEW`/`SCANNED`/`SHORTLISTED`) with per-row events → mark company CLOSED. `DEFERRED` and APPLIED+ untouched. |
| `blockCompany({reason, note?})` | Mark BLOCKED — a **technical** set-aside ("couldn't read the board"), NOT a fit close; revivable. Touches no jobs, since an unreadable board says nothing about a role. |
| `pauseCompany({reason, note?})` | Mark PAUSED with a structured reason. No revisit timer — paused companies never auto-resurface. |
| `caughtUpCompany({derive?})` | Mark CAUGHT_UP. `derive: true` (the deterministic wrap) computes the tail status from the job pipeline instead, so a round that ended with applications out lands `IN_FLIGHT`/`IN_PROCESS` rather than "caught up"; explicit chat callers keep the user's word. |
| `reviveCompany` | Reactivate a set-aside company + null `lastScrapedJobsAt` (forces a fresh scrape). Deliberately does **not** mass-flip closed roles back to NEW — a revive means "look again for what's new"; prior judgments stand. Run by the company walkthrough when its Entry carries `revive` (the widget's "yes", or Hank's `revive: true`). |
| `closeJob({reason, note?})` / `deferJob({reason, note?})` | Single JobInteraction → CLOSED / DEFERRED + its event. |
| `promoteJobForWork` | Revive a DEFERRED / promote a NEW or SCANNED role to SHORTLISTED so `work_on_job` can run. Idempotent; leaves APPLIED / CLOSED / interview+ rows alone (`work_on_job`'s status check hands those back to the company walkthrough). |
| `markJobApplied` | Log APPLIED, stamp `applyChannel` (RECRUITER when the row carries an `opportunityId`), recompute company engagement, and return the next SHORTLISTED role at that company. Drafts are **not** touched. Shared by the `mark_job_applied` tool and the drafting widget's submit button. |

**Narration is the caller's.** These return facts; how it reads is decided one layer up, because the two audiences differ — a tool's `content` is written for Hank, the walkthrough's `pipeline_status` for the user. The user-facing formatters are pure functions in [`companyWalkthrough/narration.ts`](../src/server/procedures/registry/companyWalkthrough/narration.ts), said via `sayStateChange` (status line first, then panel events — posting a panel event first splits the assistant bubble). A machine-driven state change must always narrate; that's what keeps a silent mutation from slipping back in.

**Company-event side effects.** These also emit a [`CompanyEvent`](../src/server/entities/companies/logCompanyEvent.ts) (the per-(user, company) timeline behind "Recent activity"): `closeCompany` → a `JOBS_CLOSED` summary + a `CLOSED` status row; the others → their status row (CAUGHT_UP only when the derived status actually lands there). Best-effort — never blocks the mutation. Batch seams elsewhere collapse the same way (one `SCRAPE_FOUND` per scrape, one `JOBS_CLOSED` per delist batch, one `SHORTLIST_RAN` per commit — the scan writes NO close event, since its skips are proposed stances, not closes), while per-role milestones dual-write a company row carrying `jobId`+`jobTitle`. Full vocabulary: [lifecycle.md → Company events](lifecycle.md).

## Widget event protocol

Widgets stream as `{type:"pipeline_widget", toolUseId, kind, payload}` — built by [`widgetEvent`](../src/server/contracts/events.ts), so a producer says one event and is done. [`recordTranscript`](../src/server/agent/session/recordTranscript.ts) writes the matching block to its assistant row before passing it on, the chat route's `say` marshals it to SSE, and client-side [`chatStore`](../src/client/chatStore.ts) `applyEvent` appends a `WidgetSegment` to that row's bubble. [`PipelineWidgetSlot`](../src/client/components/Chat/widgets/index.tsx) renders the newest such segment above the composer and dispatches on `kind` — the same lookup live and after a refresh, so there is **one** widget channel, not a transient one racing a persisted one. The kind union is single-sourced in [widgetKinds.ts](../src/shared/widgetKinds.ts); each widget is a folder under [widgets/registry/](../src/client/components/Chat/widgets/registry/) holding `def.ts` + `Widget.tsx`. A kind that's been removed can still sit in old history; the slot shows a short "older question" note for it ([RetiredWidget.tsx](../src/client/components/Chat/widgets/RetiredWidget.tsx)) instead of failing, and Hank's replay says the same.

| `kind` | Submission shape |
| --- | --- |
| `company_disambiguation` | `{resolved: Array<{companyId, chosenUrl, canonicalName, shortDescription}>}` — emitted mid-add when the URL hunter returned `ambiguous`; the answer commits the chosen boards, then puts up `just_added_picker`. |
| `just_added_picker` | `{choice:"role", jobId}` \| `{choice:"company", companyId}` \| `{choice:"find_more"}` \| `{choice:"similar_companies", companyIds}` \| `{choice:"done", settled}` — emitted once an add finishes: the role search's picks, or the companies a discovery round added. A role → work it ([`startOnRole`](../src/server/widgets/startWork.ts)); a company → walk it ([`startOnCompany`](../src/server/widgets/startWork.ts)), reporting `ended: "discovery"`; "Find more" → `next: hank` with a nudge to ask what this round should look for; "Find similar companies" (a role search's card) → `next: find_companies` with a direction naming the companies behind the picks; "Done adding" (offered only when nothing was added) → `next: show_whats_next`, reporting `ended: "discovery"` when `settled > 0`. |
| `confirm_revive_company` | `{companyId, answer: "yes" \| "no"}` — asked by the company walkthrough when entered on a CLOSED or BLOCKED company; yes → `company_walkthrough` with `revive`, no → `show_whats_next`. |
| `confirm_application_submit` | `{jobId}` |
| `next_company_picker` | `{choice:"company", companyId}` \| `{choice:"opportunity", opportunityId}` \| `{choice:"job", jobId}` (a role with something to do on it: an interview to prepare for or debrief, an offer, a follow-up) \| `{choice:"reminder", reminderId}` (a due reminder: what it's about goes on screen, then `next: hank` with a nudge naming it) \| `{choice:"add_companies"}` \| `{choice:"find_roles"}` |
| `next_job_picker` | `{companyId, choice:"pick", jobId}` \| `{companyId, choice:"caught_up"}` (DEFERRED rows auto-revive on pick) |

Answers are handled in one place, [`answerWidget`](../src/server/widgets/answerWidget.ts), one file per kind under [widgets/registry/](../src/server/widgets/registry/) — the panel commit too. Submissions become an ordinary user chat message via [`buildWidgetSubmissionMessage`](../src/client/components/Chat/widgets/types.ts) — the marker `<!--widget-response:{kind, …}-->` plus a visible label — so there's no custom endpoint. Only one widget shows at a time, and answering one retires it: `PipelineWidgetSlot` scans back from the newest message and stops at the first user row, which is the typing-dismisses-widget rule.

**Transient sibling: `refresh_viewed_state`.** A payload-free ping telling the client to refetch the dashboard + viewed entity mid-turn. Not persisted (pure stream control). Deterministic steps that write visible state without a tool — persisting a drafted cover letter, each company in a batch add — emit it right after the write. Rationale: [tools.md](tools.md#deterministic-pipeline-steps-refresh-via-refresh_viewed_state).

## Who owns a chat row

**Anything the user saw has a `ChatMessage` row behind it, and exactly one writer puts it there.** The client reconciles from the DB on every terminal `done`, so an event that streamed without being persisted is an event that erases itself a beat after it appears — and an event persisted twice is a run that repeats itself the moment it ends. Both happened, in the same codebase, because five emitters each half-owned the problem.

[`recordTranscript`](../src/server/agent/session/recordTranscript.ts) wraps the whole of `runChat` inside `runUserMessage` and writes every content event on the stream — `text`, `pipeline_status`, `pipeline_widget` — into an assistant row as it passes, upserting per event. Per event and not per group, because `/api/session` is what a reconnecting or polling client reads: a row that only lands when a long batch finishes is a batch nobody can watch.

One emitter still writes its own rows: a **Hank turn**. Its assistant row carries `thinking` / `tool_use` blocks that never reach the stream at all, so it cannot be built from stream events. It says so on the wire — `{type:"message_start", messageId}` claims a row, `{type:"message_end"}` releases it, and `recordTranscript` keeps out in between. `runAgentTurn` re-announces freely as its tool loop alternates between the assistant row and the follow-up status row its tools' lines go into (announcing an open row is a no-op); [`runHankTurn`](../src/server/agent/runtime/runHankTurn.ts) releases once, after every row is written. The status row is written AFTER the tool_result row, which is what keeps every tool_use next to its tool_result on replay.

`message_start` is also the client's grouping signal, and `recordTranscript` emits one for each row it opens. The id is **pre-minted**, so the bubble the client paints live is the row the reconcile loads back and nothing repaints. Without it the client had one bubble per send while the DB had many rows, and every run ended by visibly re-cutting itself.

So for anything new that talks to chat: **say the event and stop.** Don't write a row, don't mint an id, don't announce a boundary. Reach for `message_start` / `message_end` only if you're persisting blocks the stream can't carry — which today means Hank's turn and nothing else. Each `text` said this way is a whole line, never a piece of one — said straight after another, `recordTranscript` starts it as a paragraph of its own, so a batch's lines can't run together.

The user's own message follows the same rule from the other end: [`openUserTurn`](../src/server/procedures/registry/chat/openUserTurn.ts) is the first thing `runChat` does, ahead of every fallible step. Written any later, a failure in between deleted what the user typed off their screen — they'd be left looking at an error row for a message that no longer existed.

## Background work

**Background work never takes the floor.** It saves its results where they belong and leaves one note in the chat. It does not move the panel, put up a widget, start another step, or make Hank speak. Whatever it was for, the user picks up when they want to.

That one rule is what lets it live beside the two above. *Nothing runs that wasn't named*: a click or a handoff tool named it, and all that changed is that it outlives the message. *An `Entry` is never persisted*: a background run's row says what to do and how it's going, and has nowhere to say what comes next, so it's not a queue that survived its message. If something you want to move to the background has to ask the user a question or lead into another step, it isn't background work; split off the part that is.

Only the role search runs this way today.

**The pieces:**

| Where | What |
| --- | --- |
| [`BackgroundRun`](../prisma/schema.prisma) | One row per run: its kind and input, its label and latest progress line, its status, its lease, and the note it left. |
| [`platform/runs/backgroundRun.ts`](../src/server/platform/runs/backgroundRun.ts) | How a run lives and dies. Knows no kind by name. |
| [`procedures/lib/backgroundRuns.ts`](../src/server/procedures/lib/backgroundRuns.ts) | The kinds there are, and `startBackgroundRun` / `stopBackgroundRun` / `resumeLapsedBackgroundRuns` bound to them. |
| [`procedures/lib/backgroundSay.ts`](../src/server/procedures/lib/backgroundSay.ts) | The `say` a procedure gets in the background: a status line becomes the run's progress, text goes in the note, a panel move is dropped, a widget throws. |
| [`agent/session/deliverBackgroundNotes.ts`](../src/server/agent/session/deliverBackgroundNotes.ts) | Writes finished runs' notes into the transcript. |

**A run of its own.** It has its own `runId`, trace, `AbortController` and 10-minute limit, and takes only who and where (`userId`, `sessionId`, `timeZone`) from the chat run that started it. So Stop on the chat doesn't reach it, its spending is filed under its own id, and `/admin/runs` lists it as its own run with no user message. It watches the [spend ceiling](cost.md#per-account-budget-on-the-server-key) as a chat run does. A user has at most one run of a kind going, which a unique key decides (`runningKey`), not a check; asking for a second gets told about the first.

**One note, and only between chat runs.** A note that landed inside a chat run could sit below the user's message, leaving Hank nothing to answer, or split a tool call from its result. So a run that finishes while the chat is busy leaves its note on its row, and it's written by whichever comes first:
- the run itself, when it ends and finds the chat idle (`deliverBackgroundNotesIfIdle` → [`writeBetweenRuns`](../src/server/platform/agent/activeRuns.ts));
- [`runUserMessage`](../src/server/agent/runtime/runUserMessage.ts), before its first row, and again before every terminal `done`, which is when the client reloads the chat;
- the schedule below, for one nothing has written since.

A chat run that starts while a note is being written waits for it (`betweenRunWritesDone`), so the note is wholly above the user's message. Claiming a note and writing it are one transaction, so it lands once however many of these ask.

**However it ends, it says so.** Finished: the prose the procedure said, and a link chip. Stopped, out of free usage, or broken: the kind's `describeEnd`. A failure also carries a `run_error` block, the same expandable row a failed chat run leaves.

**It survives a deploy.** The process running it renews a 60-second lease on the row every 20 seconds. Every minute each server looks for lapsed ones ([`backgroundRunSchedule.ts`](../src/server/procedures/lib/backgroundRunSchedule.ts), registered in [instrumentation.ts](../src/instrumentation.ts), production only) and takes them over with one conditional update, so one server wins. It's a lease and not a sweep at startup because a deploy has the old server and the new one up together. Every write a run makes to its row is conditional on its own `runId`, so a server that lost a run finds out at its next heartbeat, stops, and writes nothing more. A kind's body is therefore entered again with the same input and has to work out from the database how far it got. After three attempts a run ends as failed: work that keeps dying with its server may be what's killing it.

**Hank knows it's going, and not what it found.** While something runs, a note after the conversation says what it is and what it was last doing ([`backgroundRunsContext.ts`](../src/server/agent/hank/backgroundRunsContext.ts)), with the rule that there are no results until the note is in the chat. That note is how he hears it finished, the same way the user does.

**In-memory state is shared across the server's bundles.** `next build` compiles [instrumentation.ts](../src/instrumentation.ts) apart from the routes, so a module imported from both exists twice in one process, each with its own variables. Anything the two sides must agree on (which chats are busy, which runs are here, an account's running spend) is held through [`processSingleton`](../src/server/platform/processSingleton.ts).

## Messages sent while Hank works

The composer stays live during a run, and what the user sends then doesn't wait for the run to end: it's put in front of Hank **at his next step**, the way Claude Code folds a queued message into the conversation between tool calls.

- **Held by the run.** `POST /api/chat/queue` hands the message to the session's live run in [`activeRuns`](../src/server/platform/agent/activeRuns.ts) (`queueMessageForActiveRun`), which mints the row id it WILL have and returns it. No live run, or one already stopping → `{queued:false}`, and the client sends it as an ordinary message once nothing is running. `DELETE` takes one back if it's still waiting.
- **Delivered at the top of every Hank turn.** [`runHankTurns`](../src/server/procedures/registry/chat/hankTurns.ts) opens each turn with [`deliverQueuedMessages`](../src/server/procedures/registry/chat/deliverQueuedMessages.ts): each waiting message becomes a user row through `openUserTurn` (so unrelayed panel marks ride along, exactly as if they'd waited and sent it), followed by a `queued_message_delivered` event that moves the bubble out of the composer and into the chat at that point. `recordTranscript` treats the event as a row boundary, so whatever's said next lands below the message. The newest message's panel path becomes the one Hank's prompt resolves "this one" against.
- **Where it can't go.** A deterministic procedure in mid-flight never takes one — the message is to Hank — so it waits for Hank's next turn. Two rules keep it from waiting forever: a Hank turn that ends his reply with a message waiting runs one more turn, and a chain in `runChat` that would end with one waiting runs a `hank` step instead. A message sent during the closing wrap-up (or past `MAX_STEPS` / the deadline) is still undelivered when the run ends, and goes out as an ordinary message.
- **What Hank reads.** The row lands after his tool results and coalesces into that user message. `loadSessionMessages` prefixes `QUEUED_MESSAGE_NOTE` to a user row whose run already had rows — a run opens with the user's own message, so that's exactly a message delivered mid-run — telling him it arrived mid-task: change course if it changes things, otherwise acknowledge it and carry on.
- **Stop delivers nothing more.** `deliverQueuedMessages` takes nothing once the run's signal is aborted, and the client hands every undelivered message back to the composer.
- **Delivery is settled by the transcript, not the stream.** A client that missed the event (dropped stream, a drain it never read) recognises a delivered message by its pre-minted row id turning up in a refetch; a refetch that shows no run left marks the rest undelivered and sends them as one message. Assuming instead — "the stream ended cleanly, so anything not announced was dropped" — double-sends a message that was delivered after a stream dropped.

Widget clicks are the exception and keep their own path (`deferredSend`): a click is answered at the head of a run by `answerWidget`, so it has to open one rather than join one.

## Provenance: the system-note channel

`pipeline_widget` / `pipeline_status` blocks are persisted to `ChatMessage.content` on **assistant-role** rows for the UI; on replay [`loadSessionMessages`](../src/server/agent/session/) renders each to a plain-text "shown to the user" note via `renderWidgetText` (the same renderer the QA harness uses, so grounding stays in lockstep). Because those are assistant rows, keeping the note in the assistant channel let the model mistake it for its own prose and confabulate a fake on-screen menu.

So [`buildProvenanceMessage`](../src/server/agent/session/uiProvenance.ts) emits it as a real `role:"system"` message — DeepSeek, the sole runtime provider, accepts mid-array system messages (verified against the live API). **Don't revert to an assistant-authored stage direction** (the old `<ui_shown>` envelope / "[Shown to the user …]" framing); that placement is exactly what got imitated. There is no runtime sanitizer any more — moving provenance off the assistant channel removed the echo pressure `stripFabricatedUiRender` was duct-taping. The fuzzy "imitates a widget" class stays offline-reported via `detectFabricatedUiRender`, whose one HARD tripwire flags an emitted `<system-reminder>` marker (still forbidden by `# The screen is not yours to draw` in [hank/system.ts](../src/server/agent/hank/system.ts), so the tripwire guards spontaneous emission, not an echo).

A fourth block type rides the same channel: **`run_error`**, written by `runUserMessage` when a run throws. The user sees an expandable error row ([ui.md → chat message shape](ui.md#chat-message-shape)); Hank sees a provenance note saying the attempt failed, nothing after it ran, and to offer a retry in his own words. Without the row, the SSE `error` event's terminal `done` triggers the client reconcile that replaces the error away — it flashed and vanished.

Because a re-roled note can move a wait-for-user terminal off the assistant channel, `loadSessionMessages` also returns `endsAwaitingUser`, computed from the raw rows — that's how `runHankTurn` knows to stop rather than make an invalid trailing-assistant call. Full story: [AGENTS.md → The screen is not yours to draw](../AGENTS.md).

**A status line a tool said is not such a terminal.** `show_company`'s "Pulled up …" line is stored on a row of its own after the tool results, so on Hank's next turn it is the last row in the transcript — but that turn still has those results to answer. A status-only row directly after a tool-result row is therefore read as part of the turn: it doesn't end his loop, and while it is the very last row its note is left out of the replay so the request ends on the tool results (it is back, in place, once anything follows). Only a `handoff` tool ends Hank's turn.

## Procedures

A **procedure** ([procedures/registry/](../src/server/procedures/registry/), one folder or file per procedure) is a reusable multi-step chain — deterministic steps plus `subagents/` calls — run as a step of the chat loop, or entered by a Hank tool. The convention is one procedure fn with thin entry points on both sides, so orchestration never lives inside a tool handler.

| Procedure | What it chains | Tool entry | Runner entry |
| --- | --- | --- | --- |
| `chat/` | The loop itself: `runChat` (the message) → `runEntry` (the one router) → each step; `runHankTurns` is the `hank` step | — | `runUserMessage` |
| `companyWalkthrough/` | The company ladder: revive → enrich (`ensureEnriched`) → board refresh (`refreshBoard`) → prescan + scan → shortlist board → role picker → caught up | `company_walkthrough`, `scrape_jobs_for_company`, `commit_shortlist` (queue it) | picker picks, revive answers, commits, submitted applications |
| `workOnJob/` | One role: profile gate at the **apply** bar (unmet → show the role, hand to Hank to ask for their background) → `runDraftApplication` → co-write hand-off or wait-for-submit | `work_on_job` (queues it) | role picks from `next_job_picker`, `just_added_picker` and `next_company_picker` (all through `startOnRole`) |
| `scan/` | per NEW job (`scanOneJob`): `enrichJob` → `scanJob` (→ SCANNED/CLOSED), bounded fan-out in `runScan` over one board's scope; `runEnrichJobBody` is the enrich-only second entry the reconsider path uses | — | company walkthrough, role search |
| `preScan/` | metadata-only pass on the obvious no's among one board's NEW jobs, chunked | — | company walkthrough, `scrape_jobs_for_company`, role search |
| `shortlist/` | rank-the-pool (`runShortlist`, given a `BoardScope` — a company's board or the role search's): `loadShortlistJobsInput` → `shortlistJobs` → `seedBoardStances` → board on screen — a fresh seed, or a merge of late-arriving pool rows into an open board; re-show only when the pool is empty. The negotiation is chat + panel edits, ended by `commit_shortlist` / `commit_job_search` ([flows.md](flows.md)) | — | company walkthrough (`direction` steers a fresh ranking), role search |
| `reconsiderJob.ts` | revive an off-board role with a stance (enrich the body first if never read) | `update_shortlist_proposal` | board edit route |
| `draftApplication/` | `ensureApplicationForm` → `applicationDecider` → `applicationDrafting` → `critiqueAndRevise`; also flips the row SHORTLISTED → APPLYING as the pass starts. `runReviewApplication` is the second entry — the critique loop alone, for writing that changed after a pass | the drafting tools; `review_application` | `work_on_job` |
| `enrichCompanies/` | worker pool over the per-company chain (`enrichOne`: hunt `companyBasicInfo` → `readHuntedBoard` → `commitHuntedUrl` → `runVerifyCompanyLogo`). Identity only — the board is read once to prove it reads, but no roles are pulled in, nothing is prescanned, and no working status is written. `runChecklistAdd` = create stubs → this batch | `enrich_companies` | the discovery commit, company-walkthrough step 0a |
| `scrapeJobsForCompany.ts` | gate → scrape + upsert + closure detection → prescan the delta → status | `scrape_jobs_for_company` | company-walkthrough stale-board refresh |
| `findCompanies/` | load profile + résumé + watchlist → `findCompanies` sub-agent → candidates on the discovery panel | `find_companies`, `commit_profile` with `next: find_companies` (queue it) | — |
| `findJobs.ts` | profile gate (search bar) → `JobSearch` row → start `jobSearch/` in the background, or say which search is already going | `find_jobs`, `commit_profile` with `next: find_jobs` (queue it) | — |
| `jobSearch/` | The search itself, run [in the background](#background-work): rounds of `jobSearchTerms` → `searchJobPostings` → resolve + confirm postings (`runSearchRound`) → `runScan` on the search's scope, until enough survive → look up the companies behind the survivors (`runEnrichCompanies`) → `runShortlist` on the search's scope ([flows.md → Role search](flows.md#role-search--find_jobs)) | — | `findJobs.ts`, and the every-minute schedule when its server went away |
| `commitJobSearch.ts` | `runCommitShortlist` on the search's scope (settle the board, add the companies behind the picks, enrich any the search hadn't looked up) → dashboard → the `just_added_picker` card of the picks (`show_whats_next` when nothing was picked), reporting `ended: "job_search"` | `commit_job_search` (queues it) | the search board's settle button |
| `commitDiscovery.ts` | add the checked companies (`runChecklistAdd`), record the passes, put up the `just_added_picker` card of what was added | `commit_discovery` (queues it) | the panel's "Looks good" |
| `whatsNext.ts` | rung-0 profile gate (`runProfileEnrichmentGate`, search bar) → the pure section loads; `runShowWhatsNext` renders it | `show_whats_next` (queues it) | finished walkthroughs, empty sends |
| `attachResumeToProfile.ts` | load attachment → `readPdf` (a PDF; a .docx is already text) → `parseResume` → `saveResume`. `mergeResumeIntoBackground` is the second entry, from the file instead of an attachment | `attach_resume_to_profile` | the Documents page's résumé upload |
| `readAttachment.ts` | load attachment → its text (`readPdf` for a PDF; images have no reader) | `read_attachment` | — |
| `consolidateSessionMemory.ts` + `compactSession.ts` | `memoryConsolidation` → memory writes; then `compactSummary` → persist summary + advance the cutoff | — | `runWrapSegment`, `runCommitProfile` |
| `wrapSegment.ts` | the two above, in order | — | `runChat`, after the last step, on `ended` or a long stretch |
| `writeSnipSummaries.ts` | the replay's long blocks with no summary → `snipSummary` each (4 at a time) → stored on their rows | — | `runChat`, at the end of every message (not awaited, except right before a size-triggered snip) |
| `commitProfile.ts` | consolidate → verdict gate → compact | `commit_profile` | — |
| `commitShortlist.ts` | `commitShortlist` on one board's scope → relay where the user overruled Hank (a Hank-only note the next wrap consolidates); on the role search's, also enrich the companies it added | `commit_shortlist` | the company board's settle button, `runCommitJobSearch` |

**Naming.** A procedure's folder/file and its entry export are one name — `preScan/` → `runPreScan`, `wrapSegment.ts` → `runWrapSegment` — so a folder has exactly one `run<FolderName>`. A second entry into the same procedure is named for what it does (`runChecklistAdd`).

**A procedure is a plain async function, built by one wrapper.** Every entry is [`procedure(name, run)`](../src/server/procedures/lib/procedure.ts): it declares its args as [`RunContext`](../src/server/platform/runContext.ts)` & { … }`, passes `args` straight through (`{ ...args, companyId }` — no ctx rebuilding, no converter, and a tool handler's `ctx` IS one), and the wrapper brackets it in a [trace span](../src/server/platform/runs/span.ts) so the run-tree inspector shows the procedure layer between the tool and its sub-agents. **A span is not a tool call** — the chat's trace renderer flattens spans away, so a procedure never renders as though Hank had called a tool. Spans no-op where there's no parent chip to hang in (work the chat loop drives itself). **A procedure that talks to the user takes `say`**, and a step returns a `StepOutcome` ([`Say`](../src/server/contracts/events.ts) — awaited, so narration lands in order with the procedure's own writes) and returns its outcome; there are no generator procedures and no drain-to-completion adapters. Nothing dispatches procedures by name — call sites import them by symbol.

## Sub-agent inventory

Every sub-agent is a [`SubAgentDef`](../src/server/subagents/lib/types.ts) run by the one entry point [`runSubAgent(def, input, ctx)`](../src/server/subagents/lib/runSubAgent.ts): declaring `readTools` (+ raising `maxTurns`, default 1) gives a read-tool loop, declaring `outputSchema` gives a structured payload, declaring neither gives a prose one-shot. See [sub-agents.md](sub-agents.md) for the transform-vs-judgement classification — a prompt-design call, not two mechanisms.

**DeepSeek runs every one of these except the PDF reader**, which needs Claude because DeepSeek rejects a base64 document block. The model lives at the call site and nothing may substitute it.

| Sub-agent | Model | Called by | Role |
| --- | --- | --- | --- |
| `profileEnrichmentCheckSubAgent` | `deepseek-flash` | `runProfileEnrichmentGate`, from `runWhatsNext` rung 0 + `runCommitProfile` (search bar) and `runWorkOnJob` (apply bar) | Verdict gate: does the profile clear the bar the caller named? |
| `preScanJobBatchSubAgent` | `deepseek-flash` | `runPreScan` | Metadata-only NEW-job bucketing, per chunk |
| `enrichJobSubAgent` | `deepseek-flash` | `runScan` | Body → terse summary + scalars; cached on `Job` |
| `scanJobSubAgent` | `deepseek-flash` | `runScan` | Summary + thesis → SCANNED / CLOSED (per-user) |
| `shortlistJobsSubAgent` | `deepseek-flash` | `shortlist/` | Proposes a board stance (pick/borderline/pass) + reason per pool role |
| `applicationDeciderSubAgent` | `deepseek-flash` | `draftApplication/` (once per job) | Per-item verdict `draft`/`skip`/`ask_user`; cached on `draftDecision` |
| `applicationDraftingSubAgent` | `deepseek-flash` | `draftApplication/` | Draft cover letter / short answer for one `draft`-verdict item |
| `applicationCriticSubAgent` | `deepseek-v4-pro` | `draftApplication/critiqueAndRevise` | Post-draft recruiter-lens review. See [flows.md](flows.md#post-draft-review-critique-and-revise-loop) |
| `companyBasicInfoSubAgent` | `deepseek-flash` | `enrichCompanies/` | Find canonical careers URL + name + description |
| `findCompaniesSubAgent` | `deepseek-flash` | `find_companies` | Grow-the-watchlist candidates from thesis + resume + watchlist signal + optional `direction` |
| `jobSearchTermsSubAgent` | `deepseek-flash` | `runJobSearch` | Profile + direction → job titles and location phrases to search, past the titles this run already tried |
| `searchJobPostingsSubAgent` | `deepseek-flash` | `runSearchRound` | Relays prebuilt `site:` queries to the hosted web search; the postings are read from the search results, never from its reply |
| `memoryConsolidationSubAgent` | `deepseek-v4-pro` | `runConsolidateSessionMemory` | Push transcript facts into memory paths (returns writes; the caller applies them) |
| `compactSummarySubAgent` | `deepseek-flash` | `runCompactSession` | Condense the about-to-be-truncated slice into the running summary |
| `snipSummarySubAgent` | `deepseek-flash` | `runWriteSnipSummaries` | The short summary a long block replays as once it's snipped |
| `logoVerifierSubAgent` | `deepseek-flash` | `runVerifyCompanyLogo` | **Vision** — is this logo actually this company's? |
| `readPdfSubAgent` | `claude-sonnet-5-5` | `runReadAttachment`, `mergeResumeIntoBackground` | **Vision** — transcribe one PDF to markdown. The only thing that reads a PDF |
| `parseResumeSubAgent` | `deepseek-v4-pro` | `mergeResumeIntoBackground` | Fold a résumé's text into the `resume.md` background (the whole merged note) |

## Profile intake + `runCommitProfile`

Intake is not a runner and not a stored mode — it's the prompt body `runHankTurns` selects when `isProfileObviouslyReadyToSearch` comes back false. It asks for three things only — the role (with its level), where they can work, a pay floor — and Hank writes each to memory as it surfaces, then calls `commit_profile` (no args — it gates the exit) as soon as the three are in, recapping in one line in the same reply → [`runCommitProfile`](../src/server/procedures/registry/commitProfile.ts):

1. [`runConsolidateSessionMemory`](../src/server/procedures/registry/consolidateSessionMemory.ts) over the recent transcript, pushing in-chat facts into `profile.md`.
2. [`runProfileEnrichmentGate`](../src/server/procedures/registry/profileEnrichmentGate/index.ts) at the **search** bar as the verdict gate — its length rule short-circuits when `profile.md` obviously says enough, else [`profileEnrichmentCheckSubAgent`](../src/server/subagents/registry/profileEnrichmentCheck.ts) judges it.
3. **Pass** → [`runCompactSession`](../src/server/procedures/registry/compactSession.ts) (step 1 already consolidated). Nothing is cleared — there's no column to clear; the tool queues `show_whats_next`, which ends Hank's turn and brings up the chooser.
4. **Fail** → return the `missing` list + `suggestedProbes`. The result also instructs Hank to tell the user first — in one natural sentence, framed as **his own** judgment about getting good matches — that he's almost there and what he still needs, *then* re-elicit. Never "the system/a checkpoint is holding you back": hide the mechanism, not the intent.

Consolidation is deliberately **not** inside `runCompactSession` — it has to run even when the session is too short to compact, and `runCommitProfile` needs post-write memory for the verdict gate that sits between the two.

**The background is the apply bar's, not intake's.** [`runWorkOnJob`](../src/server/procedures/registry/workOnJob/index.ts) runs the same gate at the **apply** bar (the search bar plus a real `resume.md`) before it drafts. Unmet, it shows the role, drafts nothing, and returns `next: {kind: "hank", nudge, profileGaps}` — Hank asks for a résumé or their last few roles, files it, and calls `work_on_job` on the same role again. Nothing is persisted: the next `work_on_job` re-derives the verdict.
