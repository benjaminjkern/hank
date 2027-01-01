# Admin surfaces

Pages under `/admin/*` and their backing APIs are for the operator/admin. They surface state otherwise only visible through Prisma Studio or the CLI — audit-recorded friction observations, deletion recommendations, and token-cost telemetry.

## Gate

All admin pages and APIs go through [`requireAdmin()`](../src/server/platform/auth/requireAdmin.ts), which:

1. Resolves the current user via [`getCurrentUser()`](../src/server/platform/auth/currentUser.ts) (reads the Auth.js session).
2. Calls `notFound()` (404, not 403) if `user.isAdmin` is false — the route's existence isn't advertised.
3. Returns the `User` row otherwise.

Use it directly in any new admin server component or route handler. For mutations on user-scoped models, also scope to the admin's own `userId` via `updateMany`/`deleteMany` with `{ where: { id, userId } }` (defense-in-depth against IDOR). **Company and Job are global tables** (no `userId`) — deletion APIs rely only on `requireAdmin()`.

## Pages

| Page | What it shows / does |
| ---- | -------------------- |
| [`/admin`](../src/app/admin/page.tsx) | Index — cards (Notes / Deletions / Usage / Runs / Board readers / Users / Feedback) with headline counts. Read-only. |
| [`/admin/notes`](../src/app/admin/notes/page.tsx) | Open + recently-dismissed `AdminNote` rows grouped by `category`, sorted severity → occurrenceCount → lastSeenAt. Dismiss (`POST /api/admin/notes/[id]/dismiss`) clears a note from the page AND resets the dedup chain. Rows are written only by the offline audit harnesses; runtime agents neither write nor read them. See [AdminNote: single write path + categories](#adminnote-single-write-path--categories). |
| [`/admin/deletions`](../src/app/admin/deletions/page.tsx) | Companies and Jobs with `deletionRecommendedAt != null`. Hard delete (cascades) or dismiss (clear flag) — four routes under [/api/admin/deletions/](../src/app/api/admin/deletions/). |
| [`/admin/usage`](../src/app/admin/usage/page.tsx) | Cost totals, bill-source split (server-key vs user-key, off `TokenUsage.billedToServer`), cache-hit rate, per-operation/model/user tables, 30-day Pacific-time daily-cost chart, top sessions. `?user=<id>` / `?session=<id>` filter every section. Read-only. See [docs/cost.md](cost.md#server-key-vs-user-key-spend). |
| [`/admin/users`](../src/app/admin/users/page.tsx) | Who may spend the server's key and how much of it, who is owed an email, and account deletion — see [Users](#users-adminusers) below. |
| [`/admin/feedback`](../src/app/admin/feedback/page.tsx) | What users wrote in the Feedback box (top bar) and at the end of a trial, newest first, each with a link to its author's session. Read-only. A new entry also pushes `notifyAdmin` (who sent it, never the text). |
| [`/admin/runs`](../src/app/admin/runs/page.tsx) | Run-tree inspector — see [Run-tree inspector](#run-tree-inspector-adminruns) below. Read-only. |
| [`/admin/push-subscribe`](../src/app/admin/push-subscribe/page.tsx) | Per-device Web Push registration (upserts a `PushSubscription` row); lists saved devices with delete + "send test" buttons. See [AGENTS.md → Web Push gotchas](../AGENTS.md#web-push-gotchas). |

The TopBar pill ([TopBar.tsx](../src/client/components/Layout/TopBar.tsx)) is the only entry point — it links to `/admin` when `user.isAdmin`. If you want "N open admin items" surfaced again, do it as a count on the TopBar pill, not a second chip.

## Users (`/admin/users`)

One row per account; every control is a server action in [users/actions.ts](../src/app/admin/users/actions.ts), each opening with `requireAdmin()`. The filters across the top (All / Waiting / Granted / Follow-up due) are counts of the same rows.

- **Waiting** — [`waitingForServerKeySince`](../src/server/platform/deployment.ts), computed per row: an account that asked to be let in and hasn't been granted since. What counts as asking follows the instance — signing up where a grant is the only way in (`inviteOnly`), pressing Request access where users may also bring their own key. An account whose access was taken away is not waiting.
- **Access** — the `canUseServerKey` grant. Ungranted rows carry a checkbox; selecting any swaps the filters for a bulk bar (Cap switch, dollar amount, **Grant access**). Both the row switch and the bulk bar go through [`grantServerKeyAccess`](../src/server/platform/llm/grantServerKeyAccess.ts): a **first** grant sets the account's budget (the bar's amount; `TRIAL_BUDGET_USD` from the row switch), a re-grant leaves the budget as it was. A granted account that hasn't agreed to the terms shows "terms not agreed" — it still can't chat ([llm-providers.md → Axis B](llm-providers.md#axis-b--which-key-pays-for-the-chosen-provider)).
- **Cap** — `User.serverKeyBudgetUsd`, null when the switch is off. Switching it on caps the account at what it has already spent plus `TRIAL_BUDGET_USD`, so capping someone mid-use starts their allowance from now instead of ending it on the spot. The amount is editable in place; raising it is how a spent trial is extended. Spend is the `costUsd` of the account's server-billed `TokenUsage` ([cost.md → Per-account budget](cost.md#per-account-budget-on-the-server-key)).
- **Email** — nothing is sent by the app. **Invite** and **Follow up** are `mailto:` links that open the admin's own mail client with a draft ([outreachEmails.ts](../src/app/admin/users/outreachEmails.ts)), and clicking one stamps `inviteEmailedAt` / `followUpEmailedAt`; **Undo** clears the stamp if the mail was never sent. The follow-up draft includes a call link only when `FEEDBACK_CALL_URL` is set.
- **Follow-up due** — [`followUpDue`](../src/app/admin/users/followUp.ts), computed per row: an invited account that hasn't been followed up, hasn't sent feedback, and hasn't spent its budget is due 48h after the invite if it never used the app since, or 24h after its last use if it did. One follow-up per account. The button fills in when it's due.
- **Delete** — [`deleteUserAccount`](../src/server/entities/profile/deleteUserAccount.ts) removes the account and every row recorded about its owner (transcripts, memory, résumé and attachments, applications and timelines, usage and run captures, feedback, sign-in sessions) in one transaction. The shared `Company` / `Job` rows stay — they describe employers, not the user. It refuses an admin account and an account with a reply in flight. It's the same function behind the **Delete account** section on a user's own Settings page, so an admin rarely needs this button — it's for someone who asks instead of doing it themselves.

## View any user's session (`/admin/session/[sessionId]`)

The admin can load any ChatSession into the main shell at [`/admin/session/[sessionId]`](../src/app/admin/session/%5BsessionId%5D/page.tsx) — same UI, rendering the target session owner's data read-only. Read-only is enforced at three layers (server read primitive, server write guard, client gating), and the dashboard's `isAdmin` flag flows from the **viewed** user, not the caller — so an admin sees the inspected session exactly as its owner does.

**The two-rule convention for new routes:**

- **Every new GET that scopes by `userId`** must use [`resolveViewedUser(req)`](../src/server/platform/admin/viewerScope.ts) (returns `{viewedUserId, impersonating}`; `?impersonate=<sessionId>`), not `getCurrentUser()`. Skip it and the endpoint silently returns the _admin's_ data when viewed from the session UI — the right panel renders the wrong thing with no error.
- **Every new write/streaming route** must call [`rejectImpersonatedWrite(req)`](../src/server/platform/admin/viewerScope.ts) at the top and return the result if non-null. The UI hides write affordances in view-session mode; this server guard is what prevents a future UI bug from writing under the wrong identity.

Routes that don't scope by `userId` at all need neither. There's no automated check — the convention is the only safety net.

## Run-tree inspector (`/admin/runs`)

A read-only god-view (like `/admin/usage` — no impersonation threading) that reconstructs the full tree of an agent **run**: exactly what was passed to the model, model + params, every tool call's input/output, interim assistant content, and nested sub-agent interiors + I/O.

**A "run"** = one `runUserMessage` call, identified by a `runId` minted at its top and stamped on every row it produces. A message whose work [outlasts one run](runtime.md#work-that-outlasts-one-run) is several runs in a row here, only the first of them holding the user's words. The index (`/admin/runs`, filters `?user=` / `?session=` / `?run=`) lists recent runs; the drill-in `/admin/runs/[runId]` renders the collapsible tree ([RunTreeView.tsx](../src/app/admin/runs/%5BrunId%5D/RunTreeView.tsx)), assembled server-side from the tables below.

**What powers it (hybrid capture — most is reconstructable, the gaps are lightly instrumented):**

- **`ChatMessage`** carries the transcript; new nullable `runId` + `turnIndex` group and order a run's rows. The `traces` column holds the sub-agent interior fan-out (reads / reasoning): [`runAgentTurn`](../src/server/platform/agent/runAgentTurn.ts) feeds a [trace accumulator](../src/server/platform/runs/traceAccumulator.ts) and persists its snapshot. It accumulates unconditionally rather than only when a live sink is attached — on the chat path there is none, and gating on one is how the column stayed empty (same shape `buildAssistantSegments` in [/api/session](../src/server/views/chatTranscript.ts) already renders).
- **`TokenUsage`** is the per-LLM-call spine; new nullable `runId` / `messageId` / `parentToolUseId` / `requestParams` / `systemPromptHash` record the exact model params + which assistant turn (or parent tool_use, for sub-agent calls) the call belongs to.
- **`SubAgentRun`** carries `runId` / `parentMessageId` / `parentToolUseId` (the tool call that spawned it, if any) and **`traceParentId`** — the exact trace node it ran under: the innermost procedure span, else the tool_use, else the run root. The tree hangs each row on that node.
- **`RunTrace`** — one row per run, the run ROOT's subtree: every procedure span the run opened outside a tool call (the chat loop's own walkthrough / wrap / scan), with start + end times. [`openRunTrace`](../src/server/platform/runs/runTrace.ts) gives the run its root trace (node id = the runId) in `runUserMessage` and saves it when the run ends, error or Stop included. Rendered at the top of the drill-in as "What the run drove itself".
- **`PromptSnapshot`** dedupes the ~70KB system-prompt skeleton (`buildHankSystem` now returns `{ full, staticText, staticHash, volatile }`); the exact prompt = skeleton + the small per-call volatile pieces stored in `requestParams`.

**Zero-plumbing sub-agent linkage via AsyncLocalStorage.** Threading these ids through every sub-agent call site would touch dozens of files. Instead a [capture context](../src/server/platform/runs/captureContext.ts) (`withCaptureContext`) is set at two boundaries — [`runUserMessage`](../src/server/agent/runtime/runUserMessage.ts) sets the `runId` around the whole run, and [`runAgentTurn`](../src/server/platform/agent/runAgentTurn.ts) layers the message + tool_use ids over it around each `tool.handle()` — and `recordUsage` / `recordSubAgentRun` read it. Everything in the run is a plain async call, which ALS reliably covers; the deterministic layer's sub-agents get the `runId` with no parent tool_use. The one link that isn't ambient is **`traceParentId`**: a span changes per call, so [`runSubAgent`](../src/server/subagents/lib/runSubAgent.ts) takes it from `ctx.trace.parentToolUseId` — the innermost span, else the tool, else the run root.

**Degraded / legacy data.** All new columns are nullable + additive (no backfill), so pre-instrumentation runs have no `runId`. When the index is filtered by `?session=`, that session's null-`runId` messages surface as one synthetic `legacy:<sessionId>` run; the tree renders the transcript but flags that params / prompt / per-tool sub-agent linkage weren't captured (sub-agents are correlated by session + time instead).

## AdminNote: single write path + categories

**Never `prisma.adminNote.create()` directly — every write goes through [`upsertAdminNote()`](../src/server/platform/admin/adminNotes.ts).** It match-or-inserts on `(userId, category, dedupKey, dismissed=false)`: a match bumps `occurrenceCount`, updates `lastSeenAt`, replaces the summary, and ratchets `severity` up. Inlining `create` breaks dedup and spams the page. Callers: **only** the offline [session-audit](../scripts/audits/sessions/README.md) + [sub-agent runtime audit](../scripts/audits/sub-agent-runs/README.md) harnesses — the runtime self-diligence writers (`record_observation` / `request_capability` tools, sub-agent signals, anomaly flaggers, `ClientEvent` fan-out) were all removed.

The seven `ADMIN_NOTE_CATEGORIES` ([adminNotes.ts](../src/server/platform/admin/adminNotes.ts)): **`user_confusion` / `agent_confusion` / `flow_friction` / `capability_request` / `tool_misbehavior` / `self_improvement`** and **`client_error`**. The enum is unchanged; the audit harnesses classify their findings into these categories. `client_error` now has no writer at all (it was fan-out-only, and the fan-out is gone) — kept in the enum as an audit-era value.

The dedupKey convention (`<source>:<failure mode>:<input shape>`), the dismiss-resets-chain semantics, and when to add an eighth category all live canonically in [AGENTS.md → Admin observation gotchas](../AGENTS.md#admin-observation-gotchas). A new category needs entries in `ADMIN_NOTE_CATEGORIES` and `AdminNotesView`'s label/order maps (the `category` column is `String`, so no migration).

## Client → server error reporting

SSE disconnects, the `ApiKeyBlockerModal`, chat-route errors, right-panel render crashes, Stop clicks, and widget render failures all happen in the user's **browser** — none reach the agent natively. They're recorded and surfaced back into Hank's turn-start context:

```
browser hook → reportClientEvent() → POST /api/client-events → recordClientEvent() → ClientEvent row
agent turn → loadRecentClientErrors(sessionId) → <recent-client-errors> block in buildHankSystem() (sent after the conversation, not in the system prompt)
```

- **Client helper** [`reportClientEvent`](../src/client/clientEvents.ts) — fire-and-forget POST (`keepalive`, never throws); payload `{ source, severity?, summary, context? }`.
- **Endpoint** [`/api/client-events`](../src/app/api/client-events/route.ts) — `rejectImpersonatedWrite` + `getCurrentUser`, zod-validated; no active session → ack and drop.
- **Landing** [`recordClientEvent`](../src/server/platform/clientEvents/record.ts) — writes the `ClientEvent` row and **swallows its own errors** so telemetry can't break a session. (The old AdminNote fan-out here was removed — ClientEvents no longer produce AdminNotes.)

Six sources: `sse_disconnect`, `chat_error`, `modal`, `render_error`, `widget_failure`, `stop`. **All** inject into Hank's turn-start `<recent-client-errors>` block ([`loadRecentClientErrors`](../src/server/platform/clientEvents/recent.ts) — queries `ClientEvent`s after the last assistant message, so it self-clears; never throws). That turn-start block is now the only consumer — there is no longer a "problem subset" fan-out to AdminNote.

## Cascade behavior on Company / Job deletes

The Delete button on `/admin/deletions` runs `prisma.company.delete()` / `prisma.job.delete()` and relies on schema-level FK cascade (full chain + SetNull rationale in [architecture.md → Cascading deletes](architecture.md#cascading-deletes--db-for-hard-delete-explicit-for-user-scoped)). Admin-only — the agent never deletes Company / Job rows itself (see the [three-tier delete ladder](lifecycle.md)). Handlers catch `P2003` and return `{ ok: false, error }` for the UI.

## Web Push admin notifications

[`notifyAdmin(title, body)`](../src/server/platform/notifications/pushAdmin.ts) is the single choke point for "ping the admin's devices" — reuse it rather than calling `webpush.sendNotification` directly. Operational shape, VAPID-key-binding hazard, iOS-PWA requirement, and `PUBLIC_PATHS` entries live in [AGENTS.md → Web Push gotchas](../AGENTS.md#web-push-gotchas).

## Shared cost / pricing module

Every model's price history lives in [`src/server/platform/runs/pricing.ts`](../src/server/platform/runs/pricing.ts), and `recordUsage` stamps each call's cost on its row as `TokenUsage.costUsd`. [`pnpm usage`](../scripts/cost/usage.ts) (CLI), [`/admin/usage`](../src/app/admin/usage/page.tsx), the run pages, and [`/admin`](../src/app/admin/page.tsx) (today's-spend headline) all sum that column, so they agree and a later price change can't reprice history. See [cost.md → Pricing](cost.md#pricing).

## Adding a new admin page

1. `src/app/admin/<name>/page.tsx` — server component, `await requireAdmin()` first, delegate styled-components to a `"use client"` view file.
2. Mutations → API routes under `src/app/api/admin/<name>/...`, each gated with `requireAdmin()`.
3. Add a card to [`src/app/admin/page.tsx`](../src/app/admin/page.tsx).

**Page / view split is non-negotiable:** `styled-components` needs React context (client-only), so a `styled.div` in a server component file trips Next 16's `useContext is a client-only API`. Keep `page.tsx` a server component (Prisma + `requireAdmin`, no styled-components) and put all styled-components + interactivity in a `"use client"` `SomeView.tsx`.

## User-scoped vs global mutations

Before picking a Prisma method under `/api/admin/...`: **user-scoped models** (`AdminNote`, `MemoryNote`, `JobInteraction`, `CompanyInteraction`, `Opportunity`, `Contact`, `Resume`, …) carry `userId` — constrain via `updateMany`/`deleteMany` with `{ where: { id, userId } }`. **Global models** (`Company`, `Job`) have no `userId` — `delete({ where: { id } })` with `requireAdmin()` as the only gate. Harmless in single-user v0, but building the right pattern now is cheaper than auditing later.
