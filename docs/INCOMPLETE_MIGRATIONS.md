# Incomplete migrations & compat shims

**The single index of every unfinished refactor, back-compat path, and name-that-lies in this repo.** If you leave one behind, it goes here — see [AGENTS.md → Finish the refactor](../AGENTS.md). No entry = no shim.

Each entry states: **what** the old shape is, **why** it's still here, **what still depends on it** (with real row counts where the answer is "data"), and the **exact remaining steps** to finish. An entry is deleted when the migration lands — not edited to say "done".

> **Row counts are from the reference deployment on 2026-07-27.** Re-run the query in an entry before acting on it; "0 rows" is the thing that makes most of these cheap, and it can change.

**Status at last audit (2026-07-27, reason enums re-counted 2026-08-03):** 4 live data migrations unfinished · 7 chat-history compat readers (mostly legitimate) · 6 names that no longer match their meaning · 8 fully dead exports + 25 needlessly-public ones (but **zero** dead DB columns and **zero** orphan source files).

**Good news first:** all 79 files in `prisma/migrations/` are applied to prod — no pending DDL, no drift between the migrations directory and `_prisma_migrations`. Every item below is a _data_ or _code_ leftover, not an unapplied schema change.

---

## A. Live data migrations — started, never finished

These are refactors where the code moved but the rows didn't. Each is a "lazy backfill" that only fixes a row when something happens to touch it — so rows nothing touches stay wrong forever. **This is the category that matters most**: it's invisible until a query returns the old shape.

### A4. `JobEventType.DRAFT_USED` — 485 rows, no longer emitted

- Draft usage tracking is gone entirely — the `*UsedAt` columns that replaced this event were themselves dropped in `20260729120000_drop_draft_used_at`. The events remain and nothing reads them.
- **Remaining:** decide delete-vs-keep-as-history. If keep, this moves to section C (accepted history) and stops being a migration. If delete: remove the 485 rows → drop the enum value → remove from [schema.prisma:471](../prisma/schema.prisma#L471).

### A5. Companies set aside before the readers could read them — 10 companies not re-hunted (counted 2026-12-21)

- The scrape layer reads more than it did when these rows were written — a board named on a careers page, Workday's second host, Netflix through Eightfold, an Ashby board with its API switched off, a server-rendered list of links — and a hunt now tells "no board at all" (`NO_PUBLIC_BOARD` / `NO_OWN_BOARD`) apart from "couldn't read it" (`CANNOT_SCRAPE`). None of that reaches a company that is already `BLOCKED`: nothing re-examines one on its own, so each keeps the reason it was given by the older code until a user revives it by hand.
- **Done so far:** the `NO_PUBLIC_BOARD` migration is applied, and [`retry-blocked-boards.ts`](../scripts/ats/retry-blocked-boards.ts) has been run over all 148 companies that were `BLOCKED` with `CANNOT_SCRAPE` / `AUTH_WALLED` — the free pass, then `--recon --apply`. 41 were revived onto a board that reads and 33 were re-marked as having no board. The 74 still at `CANNOT_SCRAPE` (79 watchlist rows, 53 with no URL on file) were looked at again and still can't be read — their board needs a browser, or runs on software nothing reads yet — so for all but the 10 below that reason is now a current one.
- **What still depends on it:** 10 companies the script skips on purpose, because each has roles on file or a second watcher. A re-hunt that lands on a board another company row already holds merges the two in [`attachToExistingCompany`](../src/server/procedures/registry/enrichCompanies/statusWrites.ts) by deleting the hunted row — its roles and every other watcher's entry go with it — and resets the hunting user's entry on the surviving company to `NEW`, whatever status it had.
- **Remaining:** make that merge move rows instead of deleting them and leave an existing entry's status alone; drop the guard in the script's `rehunt`; run `pnpm tsx scripts/ats/retry-blocked-boards.ts --recon --apply` once more. Delete this entry when that run has nothing left to re-hunt.

---

## B. Chat-history compat readers — mostly legitimate, but audit them

Persisted `ChatMessage.content` JSON can't be rewritten without a data migration, and replay runs on every turn. These are the defensible shims. **Each still needs a decision: migrate the history, or accept permanently and note it here.**

- **Bare-`string[]` widget markers** — [widgets/parse.ts:167](../src/server/widgets/parse.ts#L167) accepts an older marker shape.
- **Optional-for-back-compat widget payload fields** — [widgets/types.ts:60](../src/client/components/Chat/widgets/types.ts#L60), [nextCompanyPicker/Widget.tsx:59](../src/client/components/Chat/widgets/registry/nextCompanyPicker/Widget.tsx#L59). Fields that are _actually_ required now but stay optional so old rows parse. Cost: every consumer handles an `undefined` that can't occur in new data.
- **`legacy:<sessionId>` run tree** — [admin/runs/[runId]/page.tsx:49](../src/app/admin/runs/%5BrunId%5D/page.tsx#L49) + `LegacyTag`/`LegacyBanner` UI, for the **51** `ChatMessage` rows with `runId = null` (vs 6,912 captured). _51 rows are keeping a second code path and two UI components alive in an admin-only surface._
- **`appendMessages` "legacy callers pass none"** — [appendMessages.ts:88](../src/server/agent/session/appendMessages.ts#L88). All params optional. If every caller now passes them, tighten the signature.

---

## C. Names that no longer match their meaning — accepted, no migration planned

Documented on purpose. Listed here so nobody "discovers" them and half-fixes one.

- **`ChatSession.stoppedByUser`** — now covers three cut-off causes (user Stop, socket drop, mid-stream fault), not just Stop. Kept to avoid a migration; the pill and resume note are deliberately cause-neutral. _Rename is a column migration + client mirror; low value._
- **`ANTHROPIC_KEY_ENCRYPTION_KEY`** — encrypts DeepSeek keys too. [keyCrypto.ts:10](../src/server/platform/llm/keyCrypto.ts#L10) is provider-neutral. Kept because it's a prod secret and renaming buys nothing.
- **`pipeline_status` / `pipeline_widget` / `pipeline_activity`** — persisted block-type strings in `ChatMessage.content` (`run_error` is a later sibling, correctly named). There is no pipeline layer; renaming needs a data migration and breaks replay. Called out in AGENTS.md already.
- **`TokenUsage.operation` aliases** — [track.ts](../src/server/platform/runs/usage.ts) keeps `scrape_html`, `company_hunter`, `prescan_deep`, `users_distill` in the union solely so old rows type-check. No code path emits them. _Droppable once the rows roll off `pnpm usage`'s default window; `users_distill` says so in-line._
- **`VerificationToken`** — empty model kept as an Auth.js adapter convention (magic-link sign-in intentionally absent).
- **Two dedupKey spellings for one failure** — a failed slug lookup keys the audit either by the resolver (`resolve:company_not_found`, 26 call sites) or by the calling tool (`update_job:not_found:company`, 10 call sites). Both predate [slugLookupError.ts](../src/server/tools/lib/slugLookupError.ts), which now renders both from one place via its optional `source` — so the split is one `opts` argument, not 36 hand-written strings. **Not collapsed because picking a winner changes live audit keys**, and the per-tool form is both more informative and the one matching AGENTS.md's documented `<source>:<failure mode>:<input shape>` shape. _To finish: pass `source` at the other 26 sites, delete the `resolve:` fallback, make `source` required._

---

## D. Doc link check

Not a migration — a check to run before merge, kept here because a moved file silently breaks every markdown link to it and nothing else in the repo catches that.

```sh
grep -rhoE "\]\((\.\./)?(src|scripts|prisma|docs)/[A-Za-z0-9_./-]+\)" docs/ AGENTS.md \
  | sed 's/^](//; s/)$//; s|^\.\./||' | sort -u \
  | while read -r p; do [ -e "$p" ] || echo "MISSING: $p"; done
```

---
## E. Dead code

Measured by enumerating the 1,252 exported symbols across 549 `.ts`/`.tsx` files (excluding `src/server/generated/`) and counting references outside the defining file. Two clean results: **zero unreferenced source files** (the only never-imported file is `scripts/regression/key-crypto.ts`, a CLI entry point) and **zero exported values used only inside their own file**.

The last sweep deleted 12 dead symbols and one dead component, dropped the `export` from 22 internal-only values, and removed the `scrapeUrl` vestigial parameter. What remains is a short list of judgement calls.

### E1. Fully dead values — referenced nowhere, kept deliberately (5)

Each survived the sweep because deleting it costs something a reader would want back. Decide per-item; don't bulk-delete.

| Symbol | File | Why it wasn't deleted |
| --- | --- | --- |
| `ShortAnswerSchema` | [entities/jobs/jobInteractionInputs.ts](../src/server/entities/jobs/jobInteractionInputs.ts) | The `{question, answer}` shape exists three times: this zod schema, the `ShortAnswer` **type** in [shared/applicationDrafts.ts](../src/shared/applicationDrafts.ts) (9 consumers), and an inline copy in the job-interaction PATCH route. Wiring the route to this schema removes the duplicate; deleting it means AGENTS.md needs a new example, since it cites this one by name. |
| `humanJobDeferReason` | [entities/jobs/humanJobReasonLabels.ts](../src/server/entities/jobs/humanJobReasonLabels.ts) | Orphaned when `narrateJobDefer` went. Deleting it also strands `JOB_DEFER_REASON_LABELS`, the `Record<JobDeferReason, string>` that makes adding a defer reason without a label a compile error. The accessor is dead; the exhaustiveness guard isn't. |
| `looksLikeCuid` | [shared/utils/slugify.ts](../src/shared/utils/slugify.ts) | Its own comment says it's "a cheap hint, never the sole arbiter" and that resolvers try slug-first-then-id — which they do, without it. |
| `opportunityNotePath` | [memory/store.ts](../src/server/entities/memory/store.ts) | `companyNotePath` / `jobNotePath` have 13 and 10 callers; this one never got any, because no opportunity sub-agent exists. `getFocusedOpportunity` builds the same string inline from an already-loaded slug, so they aren't swappable without a wasted query. |
| `urlOrigin` | [utils/url.ts](../src/shared/utils/url.ts) | Sibling `urlHost` has 4 callers and AGENTS.md's `utils/` inventory names them as a pair. `utils/` is explicitly allowed to be a drawer — but the rule says "a single caller is fine," and this has none. |

> **Scanner caveat for whoever re-runs this:** the headless module is reached by `await import("@/server/platform/scrape/browser/headless")` and used as `headless.withHeadlessContext(...)`. A scan that only looks at static `import` statements will wrongly call the whole module dead. Grep for the bare identifier, not the import — and note a bare-identifier grep counts **comment** mentions too, which is how `withHeadlessPage` read as "used internally" when its only other mention was a doc comment.

### E2. Barrel re-exports nobody imports through the barrel (9)

`StreamEventOf` ([contracts](../src/server/contracts/index.ts)) · `ChatArgs` ([procedures/registry/chat](../src/server/procedures/registry/chat/index.ts)) · `RunScanResult` ([scan](../src/server/procedures/registry/scan/index.ts)) · `ShortlistArgs` ([shortlist](../src/server/procedures/registry/shortlist/index.ts)) · `runEnrichCompanies`, `EnrichCompaniesResult`, `EnrichOutcome`, `EnrichProgressEvent` ([enrichCompanies](../src/server/procedures/registry/enrichCompanies/index.ts)).

Left alone on purpose: each of those barrels documents itself as the procedure's **public surface** ("import from here, not a deep path"), so a curated-but-not-yet-imported name is the intended shape, not a tombstone. Trimming them to only what has a caller today would make the surface arbitrary — an entry's args type sitting beside the entry is coherent.

The failure mode to watch for is the opposite one, and it was real: `serializeTranscript` read as an unused re-export because three consumers **bypassed** the barrel via a deep path. The barrel was missing `StoredMessage`, so they had to. Before removing a re-export, check whether the name is being imported from the source module instead — that's a redirect, not a deletion.

### E3. Exported types never imported anywhere (131)

Cosmetic — no runtime cost, and often a deliberate courtesy export next to a function. Flagged only so a future sweep knows the number and doesn't re-derive it. Not worth a dedicated pass; clean them up opportunistically when touching the file. (The count rose from 90 as `views/` split types out of the old `entities/*/types.ts` files.)

### Re-running this scan

No dead-code tooling is installed (`knip` / `ts-prune` / `depcheck` are all absent). Two passes, and you want both: a TypeScript-AST pass over every `export` to build the import graph, then a **word-grep of each name across code files only** to catch dynamic `await import()` and string registries. Exclude markdown from the grep — this section names most of these symbols, so including docs makes the scan mask its own findings. `tsc --noEmit --noUnusedLocals --noUnusedParameters` covers unused locals/imports/params and is currently clean. Worth installing `knip` if this becomes routine.

---

## F. Harness affordances still inside a sub-agent def (0 — audits not yet re-run)

`runSubAgent` takes `toolDoubles` ([SubAgentRunOptions](../src/server/subagents/lib/types.ts)) so a fixture can back a declared read tool with fixture data while the def, prompt, tool schema, and turn budget stay byte-identical to production. All three `disableReadTools`-style input flags are gone (the last holdout was converted to a `read_memory` / `list_memories` double before its sub-agent — the shortlist reject-summary — was deleted with the shortlist-board overhaul).

`preScanJobBatchSubAgent` keeps the field, renamed `closedBook` to say what it means: **production sets it** ([`runPreScan`](../src/server/procedures/registry/preScan/index.ts), whenever a caller injects context, so the model can't reach past a front-loaded pool into live memory). It's a real prod branch, not a harness affordance.

**Remaining:** none — the shortlist-reject-summary harness went with its sub-agent.
