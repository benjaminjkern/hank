# ATS scrapers

Hank reads company job boards directly. **Three readers, tried in order, and all three are deterministic** — no LLM runs in the scrape path and no LLM ever emits a job posting:

1. **A wired provider** — eighteen ATSes with a hand-written parser (the `AtsProvider` union in [types.ts](../src/server/platform/scrape/types.ts) is the authoritative list). Always wins when it matches.
2. **A stored recipe** — a declarative read-plan for a board no provider recognizes, executed by [recipe/runRecipe.ts](../src/server/platform/scrape/recipe/runRecipe.ts). See [Learned boards](#learned-boards) below.
3. **The deterministic probe** — [generic/genericProbe.ts](../src/server/platform/scrape/generic/genericProbe.ts) works an unknown board out from first principles, for free, and emits the recipe as a by-product.

Provider implementations live **one file per provider** under [src/server/platform/scrape/ats/providers/](../src/server/platform/scrape/ats/providers/); [ats/index.ts](../src/server/platform/scrape/ats/index.ts) assembles them into an ordered registry and derives the public API, and [ats/shared.ts](../src/server/platform/scrape/ats/shared.ts) holds the `AtsProviderModule` contract + the helpers every provider shares (`rawAttrs`, `fetchText`, `boardFetchFailed`, `jobCap`, `MIN_REAL_JOBS`); the domain-blind text helpers they also lean on (`htmlToText`, `decodeEntities`, `titleCaseSlug`) live in [src/shared/utils/](../src/shared/utils/).

> **Per-provider endpoint URLs, quirks, and foot-guns live as comments inside each provider file** (e.g. [providers/greenhouse.ts](../src/server/platform/scrape/ats/providers/greenhouse.ts), [providers/workday.ts](../src/server/platform/scrape/ats/providers/workday.ts)), plus [types.ts](../src/server/platform/scrape/types.ts) / [headless.ts](../src/server/platform/scrape/browser/headless.ts) where the logic lives there. That hard-won knowledge is intentionally kept WITH the code, not duplicated here — open the provider's file (or grep the parser: `parseGreenhouse`, `fetchAllWorkday`, `ripplingLocation`, …) for the gotcha. This doc is just the architecture + how to add one.

## How it works end to end

Each provider file exports an `AtsProviderModule` (`provider` / `tenantBoards` / `detect` / optional `matchesQuestions` + `fetchQuestions`). `ats/index.ts` holds the ordered `REGISTRY` array and turns it into `detectAts` + `fetchApplicationQuestions` by iterating it.

1. **Detect** — [`detectAts(url)`](../src/server/platform/scrape/ats/index.ts) walks the registry and returns the first provider's `detect(url)` that yields an `AtsHandler` (scheme-less input is normalized through [`normalizeUrlInput`](../src/shared/utils/url.ts) first). **Every handler carries `boardUrl`, the board's one canonical address** — a posting URL, an embed script, a locale-prefixed page and the board root all detect to the same value, so "is this the same board" is string equality and a caller can store what it was handed back rather than what it was given.
   - **A board nobody could guess is read off the company's own careers page.** [`resolveBoardFromCareersPage`](../src/server/platform/scrape/resolveBoardFromCareersPage.ts) — which the hunter's `test_scrape` tool calls whenever a URL isn't a recognized board — fetches the page and asks [`findEmbeddedBoards`](../src/server/platform/scrape/ats/index.ts) for every board it links to or embeds: any URL-shaped literal (anchor, embed script, JSON blob, in three escapings) that a provider with `tenantBoards: true` detects. Each is verified most-linked first. A page naming more than three distinct boards is a directory of employers, not a careers page, and resolves nothing. Single-tenant sites (`tenantBoards: false` — amazon.jobs, Apple, Google, Meta, Shopify) are skipped: one board for everyone identifies no one. (iCIMS is `false` too, for the opposite reason — its board is the company's own origin, so there is no vendor host to recognize in a link.) After that come the branded-iCIMS origin guesses, then the generic probe, so the hunter reaches learned boards with no prompt changes of its own.
   - A handful of boards sit behind a hostname that gives no hint of the vendor (`jobs.netflix.com` is an Eightfold tenant). Those are a named table in the provider's file — see `BRANDED_EIGHTFOLD_HOSTS`.
   - The board-slug hunter also probes candidate boards via `probeAtsBoards`.
2. **Fetch + parse** — [`scrapeViaAts(handler, opts)`](../src/server/platform/scrape/ats/index.ts) runs the handler. A handler is either simple-GET (`{ provider, jsonUrl, parse }` — one GET returns all jobs with full content) or bespoke (`{ provider, fetchedUrl, fetchAll }` — paging, POST, GraphQL, per-job detail, or headless render). Both emit a `ScrapedCompany` of `ScrapedJob`s.
3. **Application questions** — [`fetchApplicationQuestions(url)`](../src/server/platform/scrape/ats/index.ts) walks the registry and delegates to the first provider whose `matchesQuestions(url, hints)` returns true; no match → `{status:"unsupported"}`.

### A failed read says what kind of failure it was

`ScrapeResult.kind` ([types.ts](../src/server/platform/scrape/types.ts)) is what a caller decides on, and the four values are not interchangeable:

| `kind` | Means | Consequence |
| --- | --- | --- |
| `no_reader` | No provider, no recipe, and the probe found nothing | Recon is worth buying; failing that, the company is set aside |
| `reader_broken` | A stored recipe stopped working | Recon, and the reader's health takes the hit |
| `upstream` | The board answered and the answer was no (404, a login page, malformed data) | Set aside; never recon |
| `transient` | Rate limited, timed out, connection dropped, 5xx | **Nothing.** Not a fact about the board |

**A transient failure never blocks a company, never buys recon, and never counts against a reader's health.** The company keeps its status and the next visit tries again — [`refreshBoard`](../src/server/procedures/registry/companyWalkthrough/refreshBoard.ts), [`runSyncCompanyBoard`](../src/server/procedures/registry/syncCompanyBoard.ts), recon's full run and the hunt in [`enrichOne`](../src/server/procedures/registry/enrichCompanies/enrichOne.ts) all branch on it. A 429 says nothing about whether the board can be read.

The classification has one source: [`fetchText`](../src/server/platform/scrape/ats/shared.ts) returns `transient` on its `FetchFailure`, and a provider turns a failed list request into a result with `boardFetchFailed(label, failure)`, which carries it through. A provider that builds its own `{ ok: false, error }` for a fetch failure loses the distinction — use the helper.

`fetchText` also does the two things that make a transient failure rare in the first place:

- **Retry with backoff** — twice, honouring `Retry-After`, capped at 5s a wait because the wait is spent inside someone's scrape budget.
- **A per-site gate** — at most six requests in flight per site, keyed on the last two host labels (every Workday tenant shares `myworkdayjobs.com`'s limiter, so the hostname is the wrong key), and a 429 or 503 pauses the whole site rather than just the request that drew it.

### Verification samples; only a scrape reads the board

`FetchAllOpts.sample` asks a provider for the first page and a handful of postings (`SAMPLE_JOB_CAP`), and every provider sizes its work through `jobCap(fullCap, opts)` so the two modes can't drift. [`testScrape`](../src/server/platform/scrape/index.ts) always samples: its question is "does this URL produce real jobs", which six postings answer as well as six hundred, and the hunter asks it about two dozen candidate boards at once. A sampled result reports `truncatedAt`, so "this board has 6 roles" is never the reading.

A board that answers with nothing posted is **a result, not a failure** — `testScrape` returns `ok` with `jobCount: 0`, and the resolver reports it as a `quietBoard`. Whether an empty board is the right board is the caller's judgement (see [Finding nothing](#finding-nothing-is-three-different-findings)).

### `truncatedAt` is the completeness contract, and it is load-bearing

`diagnostics.truncatedAt` ([types.ts](../src/server/platform/scrape/types.ts)) means **"`jobs` is not the whole board"** — either the provider's cap bit or a detail fetch dropped a row. The two causes are deliberately conflated: a dropped row is missing from the list exactly like a capped one.

It is not just a display hint. [`detectAndApplyClosures`](../src/server/entities/jobs/upsertScrapedJobs.ts) **skips the entire pass** when it's set, because a posting the scrape never fetched is indistinguishable from one that came down — and delisting is terminal, applied globally, for every user watching the job. A provider that caps without emitting `truncatedAt` will silently delist live roles. So when you add or change a cap: emit `truncatedAt` by comparing the board's real total against **`jobs.length`**, not against the cap constant, or a failed detail fetch on a sub-cap board slips through.

Cap policy: **300 jobs for every plain-fetch provider**, sized against the 90s `TIMEOUT_MS` in [scrapeJobsForCompany.ts](../src/server/procedures/registry/scrapeJobsForCompany.ts) for the worst class (an N+1 detail fan-out plus the per-job upsert round trips). The three headless providers stay far lower (25–30) — each detail there is a full Chromium render on a shared browser, so the limit is memory and wall-clock, not request count. Boards genuinely larger than 300 (enterprise Workday/iCIMS/Amazon run into the thousands) will therefore always report `truncatedAt` and never auto-close anything; that's the intended trade, since the alternative is wrongly closing them.

Two providers can't report truncation at all and say so in their headers: **gem** (no paging args, introspection disabled, errors masked — a server-side cap would be undetectable) and **workable** (single GET returning the whole board; the paginated v3 endpoint omits descriptions, so switching would be a regression).

### Stop reaches every fetch — don't hand-roll a controller

A user Stop has to tear down an in-flight board read, and the requests are spread over every provider file, several `fetchAll` frames below the entry point. So the abort signal is **ambient**, not a parameter: the entry (`scrapeUrl`, or a tool handler for `fetch_url` / `probe_ats` / `test_scrape`) opens a scope with [`withScrapeSignal`](../src/server/platform/scrape/scrapeSignal.ts), and each fetch asks for its signal with `scrapeFetchSignal(timeoutMs)` — its own timeout combined with whatever the scope carries. A new provider using `fetchText` gets this for free; a provider that calls `fetch` directly must use `scrapeFetchSignal` rather than building an `AbortController`, or it will silently ignore Stop.

Two consequences worth knowing:

- **`scrapeUrl` THROWS on abort** instead of returning `{ok:false}`. A failed scrape that isn't `transient` means "this board is unreadable" and callers set the company `BLOCKED` / `CANNOT_SCRAPE`, so degrading a Stop into that shape would let pressing Stop permanently set companies aside. The throw lands in the abort handling the tool dispatch and [`runUserMessage`](../src/server/agent/runtime/runUserMessage.ts) already have.
- **A timeout is not a Stop.** `scrapeFetchSignal` uses `AbortSignal.timeout`, which raises a `TimeoutError`; `isUserAbortError` deliberately doesn't match it, so a slow board reads as a `transient` scrape failure rather than a user abort.

### Reading one posting without its company: the role search

The role search ([flows.md → Role search](flows.md#role-search--find_jobs)) finds postings by web search and has to confirm each is still up without reading every board in full. Three pieces, all in the scrape layer and none of them knowing why they're asked:

- **[`resolvePostingUrl(url)`](../src/server/platform/scrape/ats/index.ts)** → `{provider, boardUrl, postingId}` or null. A provider that can address one posting exports **`postingId(url)`**: the board's own id for it, in one form — the same for a link found anywhere (tracking params, any letter case) and for the `sourceUrl` its own reader gives that posting. Null means the URL names a board but no posting. All six board types a search covers (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Workable) have one; `pnpm ats:jobshape` pins the cases.
- **[`readPostings(refs)`](../src/server/platform/scrape/index.ts)** reads exactly the postings named. A provider whose board read is slow (paged, a request per posting) and whose posting endpoint says whether it's still up exports **`fetchPosting(url)`** and is asked once per posting (Workday, SmartRecruiters); for the rest the board is read ONCE and searched for every posting that landed on it. Each answer is a `PostingRead`: `live` (with the `ScrapedJob` the full reader would have produced), `gone` (the board answered and it isn't there), or `unreachable` (a rate limit, a failed read, or a read truncated short of the whole board) — the same split as a board read, for the same reason: only an answer from the board says a posting is gone.
- **[`canonicalBoardUrl(url)`](../src/server/platform/scrape/index.ts)** — the one form a board's address is stored in: a wired provider's `AtsHandler.boardUrl`, or the URL as given when no provider reads it. Two links to one board come out the same, which is what lets a search hit find the company already on file (`Company.sourceUrl` is stored in this form — `commitHuntedUrl` and `updateCompany` write it, and a migration rewrote the rows that weren't). The domain side, [`findOrCreateCompaniesByBoard`](../src/server/entities/companies/findOrCreateCompaniesByBoard.ts), creates a `Company` for a board no row has.

The same read re-checks the roles an earlier search held before a later one ranks them again ([`recheckHeldRoles`](../src/server/procedures/registry/findJobs/recheckHeldRoles.ts)): their companies aren't on the watchlist, so no board read would otherwise notice them come down. Only a `gone` answer delists one.

**A posting is saved only as a reader produced it.** The search never writes the URL it found: the `Job` comes from the reader's `ScrapedJob`, so its `sourceUrl` is the one a later full read of that company's board produces, and the two reads land on one row instead of two.

## Structured fields: four columns + the `attributes` bag

Each `ScrapedJob` carries the **canonical role attributes** — the cleaned, user-displayed scalars, defined once in [roleAttrs.ts](../src/server/entities/jobs/roleAttrs.ts) and spread into `ScrapedJob` as `Partial<RoleAttrs>`, so a new one becomes fillable by every provider without touching this type — **plus** a **raw `attributes` Json bag** dumped wholesale by `rawAttrs()` (every provider field minus description blobs and a small `RAW_ATTR_SKIP` noise set). The bag feeds PRE_SCAN + the scan/enrich agents and is deliberately uncurated so a field can't be lost just because nobody wired a column for it. Don't confuse it with `Job.enrichedAttributes` (LLM-extracted scalars from the prose body — see [enrichJob.ts](../src/server/subagents/registry/enrichJob.ts)). A null column is usually the company not publishing that field, not a parser bug — verify against the live API before assuming a regression.

## Application-questions support

Only the providers that wire `matchesQuestions` + `fetchQuestions` (greenhouse / lever / ashby / workday / teamtailor / gem / workable / jazzhr) expose scrapeable apply-form questions. The rest omit both, and the router returns `{status:"unsupported"}` **by design** — leave them omitted whenever a provider's apply flow is genuinely login/auth/SPA-gated. **A learned board never supports questions**: nothing in the registry matches its URL, so the router returns `unsupported` with no extra wiring. When questions are unsupported the walkthrough hands off gracefully (`formUnavailable` in [walkthrough/jobArm.ts](../src/server/procedures/registry/workOnJob/index.ts)): Hank asks the user to describe any cover-letter / short-answer fields and drafts them.

### `Company.greenhouseSlug` — reconstructing the apply-form URL

The URL/ATS hunter stamps `Company.greenhouseSlug` whenever it lands a Greenhouse board, and the apply-form fetcher reuses it. This matters for **custom-domain** Greenhouse integrations (Databricks, Stripe, CoreWeave, …): Greenhouse returns each job's `absolute_url` as `<company>.com/careers?gh_jid=<id>`, which does **not** host-match `*.greenhouse.io`, so the apply-form scraper can't tell it's a Greenhouse board from the per-job `sourceUrl` alone. The stored slug lets it rebuild the canonical `boards.greenhouse.io/<slug>/jobs/<id>` embed URL and fetch questions. Null when the company is on a different ATS or hasn't been hunted yet.

## Headless path

**A browser is a recipe-authoring tool, not a scraping tier.** The reference deployment can't run Chromium, so [`browserCapability()`](../src/server/platform/scrape/browser/browserCapability.ts) is asked BEFORE anything tries — it returns `"none"` unless `HEADLESS_BROWSER=local` is set, and the three SPA providers ([providers/shopify.ts](../src/server/platform/scrape/ats/providers/shopify.ts), google, meta) check it before their lazy `await import(…)`, so Playwright never loads where it can't run and the error names the board rather than our machinery. Each still catches `HeadlessUnavailableError` as a belt (a local install can be missing).

The high-value use is **research**: `pnpm ats:research-board <url>` renders a board locally, watches which JSON the page fetches for itself, derives a recipe from that endpoint, and then **re-runs it with the browser closed** to prove it works browserless. What that produces is something prod can execute with no Chromium at all — which is how a "needs a browser" board stops being a permanent hole. DOM-scraping through a browser is the last resort, and it strands the board on machines that have one.

## Drift detection

Three harnesses, all free (no LLM, no DB):

- **`pnpm ats:verify-matrix`** — the wired-provider canary. Run it whenever you suspect a scraper regression, after any change under `scrape/ats/`, or periodically. Walks one sample board per ATS and checks list count, detail `rawContent` length, at least one concrete non-`"Remote"` location (guards silently-nulled structured fields), and form-questions status. Exits non-zero on any failure. ~3–4 min; headless rows print SKIPPED unless `HEADLESS_BROWSER=local`. Name rows to run only those (`pnpm ats:verify-matrix workday-site lever`) — a red row is worth one re-run before it's believed, since every row is a live board.
- **`pnpm ats:jobshape`** — offline, zero network. The accept/reject cases for every pure decision in the layer: `looksLikeJobArray` plus the feed and blob extractors, the sitemap path scope, the aggregator guard, the own-host rule and the postings it lets a recipe keep, the canonical board each URL shape detects to, and the boards a careers page names. Run after ANY change under `scrape/generic/`, `scrape/recipe/` or a provider's `detect` — this is where a mistake is silent.
- **`pnpm ats:probe-corpus [url]`** — real unknown boards through the deterministic probe, with a declared baseline per row. Prints how much of the long tail is readable without an LLM, which is the number that says whether recon is carrying its weight. Network-dependent, so check a red row by hand before treating it as a regression; pass a URL for a verbose one-off.

For one-off debugging: [`scripts/ats/test-scrape.ts`](../scripts/ats/test-scrape.ts) (list) and [`scripts/ats/test-questions.ts`](../scripts/ats/test-questions.ts) (form).

### Companies already set aside

Widening what the readers cover only helps a company scraped afterwards. The ones already `BLOCKED` are reached by [`scripts/ats/retry-blocked-boards.ts`](../scripts/ats/retry-blocked-boards.ts): dry-run by default and free without `--recon` (re-test a wired board, probe an unknown one); `--recon --apply` adds the paid steps (recon, and a re-hunt for a company with no URL on file). A re-hunt is handed what earlier looks found — the page they reached and what they reported — because a name alone can belong to a different company. It skips a company that has roles on file or more than one watcher: a hunt that lands on a board another company row already holds merges the two by deleting the hunted row, which takes those with it. Companies are worked in name order, so `--after "<name>"` picks up a run that was cut short. Run it after any change that widens detection. Nothing runs it on a schedule — there is no scheduler.

## Adding a new ATS

1. **First ask whether you need one at all.** The generic probe + recipe runner already read a lot of the long tail; check `/admin/board-readers` for the board's family. A provider file is worth writing when several companies sit behind one `familyKey`, or when the board needs something a recipe can't express (faceted POST paging, GraphQL, a signed request).
2. **Pick the deterministic approach**, in order: public JSON API → embedded JSON in SSR HTML → HTML parse → **headless render** (research path first — `pnpm ats:research-board <url>` captures the SPA's own XHR and emits a recipe that works WITHOUT a browser; DOM-scrape only as last resort).
3. **Create the provider file** `ats/providers/{name}.ts` exporting an `AtsProviderModule`: the `{ATS}_RE` regex(es), the parser/fetcher functions, and the module object (`provider`, `tenantBoards`, `detect(url)`). `detect` returns the canonical `boardUrl` for every URL shape that names the board — postings and embeds included, since that is what lets a careers page's own links resolve it. A fetcher sizes its work with `jobCap(cap, opts)` and reports a failed list request with `boardFetchFailed`. Add `{name}` to the `AtsProvider` union in [types.ts](../src/server/platform/scrape/types.ts) and add the module to the `REGISTRY` array in [ats/index.ts](../src/server/platform/scrape/ats/index.ts) (append in the detection order you want). A board whose pages link to a recognizable host needs nothing more — `findEmbeddedBoards` picks it up through `detect`. Only an ATS with no recognizable host anywhere (branded iCIMS) adds a resolution branch to [resolveBoardFromCareersPage.ts](../src/server/platform/scrape/resolveBoardFromCareersPage.ts). Each `ScrapedJob` sets the four cleaned columns where available and `attributes: rawAttrs(rawJob)` — don't hand-pick keys. **Record any provider-specific quirk as a comment right there.**
4. **Questions.** No parseable form → omit `matchesQuestions`/`fetchQuestions` (the router returns `{status:"unsupported"}`). If questions ARE scrapeable, add a `matchesQuestions(url, hints)` predicate + a `fetchQuestions` fn to the module; add long-text types to `isProseQuestion` and structured types to `STOCK_FIELD_TYPES` in [types.ts](../src/server/platform/scrape/types.ts) (never add `file`/`attachment` — those fall through to the decider).
5. **Verify end-to-end:** add a sample board row to [verify-matrix.ts](../scripts/ats/verify-matrix.ts) and the URL shapes `detect` accepts to `DETECT_CASES` in [jobshape-cases.ts](../scripts/ats/jobshape-cases.ts), run both, then update the supported-ATS lists in the tool descriptions that enumerate providers — [testScrape.ts](../src/server/tools/registry/testScrape.ts) (the full recognized-board list) and [probeAts.ts](../src/server/tools/registry/probeAts.ts) (the slug-guessable subset).

## Learned boards

A board no wired provider recognizes is read from a **recipe**: a declarative plan — where the postings array lives, which key holds each field, how to page, how to get a body — stored as JSON on a `BoardReader` row and executed by [recipe/runRecipe.ts](../src/server/platform/scrape/recipe/runRecipe.ts). The format is [recipe/types.ts](../src/server/platform/scrape/recipe/types.ts).

**A recipe is DATA, never code, and no LLM ever emits a posting.** The model describes a locator; the runner fetches. That's what makes a hallucinated job structurally impossible rather than merely unlikely, and it's why the "no generic-HTML LLM fallback" rule this layer started with is still intact — the refusal was about an LLM producing postings, and it still does not.

Two things author recipes:

- **The deterministic probe** ([generic/](../src/server/platform/scrape/generic/)) — free, no LLM. Tries well-known endpoints, RSS/XML feeds, embedded state blobs (`__NEXT_DATA__`, `__NUXT__`, flight rows, `data-page`), API-ish URLs in inline scripts, and finally robots.txt → sitemap → JSON-LD. The array it picks has to survive [`looksLikeJobArray`](../src/server/platform/scrape/generic/jobShape.ts), which is deliberately the most conservative thing in the layer: a false positive is SILENT (a nav menu scrapes fine and is fiction), so it demands a distinct title column, a distinct identity column, and a corroborating job-ish column. `pnpm ats:jobshape` exercises it offline.
- **Recon** ([procedures/registry/reconBoard/](../src/server/procedures/registry/reconBoard/)) — the [`board_recipe`](../src/server/subagents/registry/boardRecipe.ts) sub-agent, on a probe miss. It never sees the page's HTML: [`buildPageEvidence`](../src/server/platform/scrape/generic/pageEvidence.ts) sends a structural digest instead (blob OUTLINES, script URLs, a DOM skeleton, the page's links grouped by address shape, a sitemap summary), and it verifies its own work with the `test_recipe` read tool. Runs at most once per board, shared across every company on it, 14-day cooldown on failure.
  - **`test_recipe` is bound to the board under recon** — [`testRecipeToolFor({ boardUrl, companyName })`](../src/server/tools/registry/testRecipe.ts), built per run in the def's `readTools`. The model supplies a recipe and nothing else, so a test and the stored-recipe run that follows validate against the same board and the same company; a model that could name the board could pass a test the real run then fails.
  - **A failed run says which stage failed** — `RecipeRunResult.stage` is `malformed` / `fetch` / `locate` / `fields` / `validation`, and `detail` carries what the runner saw there: the outline of the payload `itemsPath` missed, how many rows lacked which field with a sketch of one, which blobs the page does have. That is the difference between the model correcting a locator and guessing a new one. `detail` goes to the model only; the persisted `error` stays one line.
  - A `transient` full run writes no verdict and starts no cooldown.
  - **Links by address shape are how a utility-class page gets read.** The DOM skeleton keys on class names, and on Tailwind-style markup a posting link and a nav link carry the same ones. Grouping every link by its address with the last path segment wildcarded (`/jobs/* × 46`) shows the list regardless, and a recipe selects those rows by where they point: the selector grammar in [recipe/fields.ts](../src/server/platform/scrape/recipe/fields.ts) takes `[href^=/jobs/]` (starts with) and `[href*=/jobs/]` (contains) beside presence and whole-value tests, all by literal comparison.
  - **A blob outline keeps key names past its depth limit** (`JobListing:123: {… 12 keys}`), and an outline too big for its budget is cut, not dropped — the largest blob on a page is usually the one holding the board.

**A learned board never delists.** `Job.closedAt` is global and terminal, so an inferred locator that quietly started returning a partial list would take live roles down for every user watching them. `detectAndApplyClosures` still MEASURES the missing set on these scrapes and reports it (`missingNotDelisted`, plus the overlap ratio the reader's health check reads) — it just withholds the write, and Hank offers the call to the user instead. `Job.lastSeenAt` carries the per-posting "absent since".

Guards on every run, in [recipe/runRecipe.ts](../src/server/platform/scrape/recipe/runRecipe.ts), [recipe/validate.ts](../src/server/platform/scrape/recipe/validate.ts) and [upsertScrapedJobs.ts](../src/server/entities/jobs/upsertScrapedJobs.ts):

- **The run is validated wholesale** — more than 20% bad rows, all-identical titles, or duplicate URLs reject the RUN, not the row. A body that only repeats the title counts as no body unless the recipe declares `listOnly`.
- **One posting, one address — checked across the whole list.** A row identical to an earlier one is the same card drawn twice (a featured strip above the full list) and collapses; DIFFERENT rows that resolve to one URL reject the run. `sourceUrl` is read off the list row, so this is settled before any posting page is fetched and a sampled test sees exactly what the full scrape will.
- **A posting URL has to lead to a posting.** A posting page that redirects to the board is dropped as a miss (`posting URL led back to the board`), and when a recipe BUILDS its URLs from a template with no detail step to load them, the runner loads the first few itself and rejects the recipe if they answer 404/410 or land back on the board. A page that answers anything else (a bot wall, a timeout) proves nothing and isn't held against the recipe. The probe holds its OWN guessed templates to more than that: every sampled URL has to load before the recipe exists at all (`templateResolves` in [genericProbe.ts](../src/server/platform/scrape/generic/genericProbe.ts)), because nothing with judgement is looking at what it guessed.
- **A learned run whose postings are already owned by another company is thrown away** and the reader quarantined.

**Whose posting is it — the path rule applies to shared hosts only.** A posting must sit on the board's domain and under the board's own path, because on a portfolio or accelerator board one path is one company and the next path over is someone else's. A host that is the company's alone has no neighbours, so [`hostNamesCompany`](../src/server/platform/scrape/recipe/boardIdentity.ts) waives both checks there: every substantial word of the company's name is in the host, or a short name word (an acronym) is a whole host label. It is deliberately strict — it waives a check, so a sub-brand on its parent's site and a host that only abbreviates the name both stay held to the path.

## Finding nothing is three different findings

The hunt ([`company_basic_info`](../src/server/subagents/registry/companyBasicInfo.ts)) reports one of five outcomes, and the three that aren't `found` or `ambiguous` are kept apart because each has a different right answer ([`enrichOne`](../src/server/procedures/registry/enrichCompanies/enrichOne.ts) is where they land):

| Outcome | Means | Lands as |
| --- | --- | --- |
| `no_openings` | The board exists and has nothing posted right now | A wired board that reads is committed like any other `found`; the walkthrough's first scrape then marks the company caught up, and a later visit re-checks it |
| `no_board` | There is nothing to read: they hire by email or referral, have no careers page, or post only under a parent (`parentCompany`) | `BLOCKED` / `NO_PUBLIC_BOARD`, or `NO_OWN_BOARD` when a parent is named, so Hank can offer to track the parent. Never recon — there is no page to work out |
| `cannot_scrape` | There is a careers page and we couldn't read it | Recon on the page the hunt got furthest with; failing that `BLOCKED` / `CANNOT_SCRAPE`. A wired `bestCandidateUrl` is re-tested first and committed if it reads |

A lookup that fails on our side or times out (`hunter_failed`), or a board that couldn't be reached (`transient`), is none of these: nothing is written and the company keeps its place.

## Deferred boards

A board no provider recognizes is no longer automatically a dead end — it falls through to the probe, then to recon. What survives all three gets a `BoardReader` row with a null recipe, and **[/admin/board-readers](admin.md) is where that lands**: grouped by board-software family, ordered by how many companies sit behind each, with the reason recon gave. That table is the signal to invest in a provider file — it replaces the removed `capability:` AdminNote channel and is strictly better, because the row carries the actual recipe.
