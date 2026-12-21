# LLM providers (DeepSeek sole, Anthropic for PDFs only)

Hank runs the main chat agent and every sub-agent but one on **DeepSeek** (`deepseek-v4-pro` / `deepseek-flash`). DeepSeek exposes an _Anthropic-compatible_ Messages endpoint, so the same `@anthropic-ai/sdk` client talks to it with only `baseURL` + key + model swapped. **Anthropic (Claude) survives only to read PDFs**: `read_pdf` sends a base64 document block, which DeepSeek's endpoint rejects on every model.

**There is no provider selection at all.** No per-user toggle, no env override, no capability flag: each call site names one model, and that model's provider serves it. The PDF reader is on Anthropic because it names a Claude model — nothing routes it there.

> The old `User.preferredLlmProvider` toggle column was **dropped** (migration `20260720120000_rename_can_use_server_key`, alongside the `canUseServerKey` rename). The `LLM_PROVIDER_OVERRIDE` and `DEEPSEEK_MODEL_TIER_OVERRIDE` env levers were removed too — both silently substituted a model the call site hadn't asked for, and nothing used them. Don't reintroduce that shape.

## The one rule: go through `resolveLlmClient`

**Every Anthropic/DeepSeek client construction funnels through [`resolveLlmClient(userId, { model })`](../src/server/platform/llm/resolveClient.ts)** (the DeepSeek half — base URL, request normalization — lives beside it in [deepseek.ts](../src/server/platform/llm/deepseek.ts); the per-model Claude normalization in [anthropic.ts](../src/server/platform/llm/anthropic.ts)) — never `new Anthropic({…})` at a call site. It returns `{ client, model, billedToServer }`: the client is pre-configured (right key, right baseURL, DeepSeek request defaults applied), `model` is the id you passed in, handed back so it goes to BOTH `messages.create/stream` AND `recordUsage`, and `billedToServer` (`true` = server key, `false` = user's own key) also threads into `recordUsage` for the admin usage split (see [cost.md](cost.md#server-key-vs-user-key-spend)). The only legitimate `new Anthropic` outside the factory is **key validation** at save time in [settings/actions.ts](../src/app/settings/actions.ts).

```ts
const { client, model } = await resolveLlmClient(userId, { model: MODEL });
```

**The factory answers exactly one question: which key pays for the model you named.** It never picks or substitutes the model. Provider follows from the id via the [`MODELS`](../src/server/platform/llm/models.ts) table, which is a fact about the model, not a policy about the call.

## Two independent axes

Resolution is two orthogonal decisions.

### Axis A — which provider runs this call

Whichever one serves the model the call site named — a lookup in [`MODELS`](../src/server/platform/llm/models.ts), with no policy layer over it. `deepseek-*` → DeepSeek, `claude-*` → Anthropic. The PDF reader (`read_pdf`) names a Claude model because DeepSeek's endpoint rejects a base64 document block; that is the whole of the Anthropic carve-out. Images are not part of it: `deepseek-flash` reads an image block, so the logo verifier names that. **A call that sends an image must never name `deepseek-v4-pro`** — it doesn't reject the image, it replaces it with the text "[Unsupported Image]" and answers anyway. `read_pdf` is the only thing that reads a PDF. Everything downstream, Hank and the résumé merge included, gets its text.

`LlmModel` is a closed union of the table's keys, so a typo'd id is a compile error rather than a request that goes to the wrong endpoint with the wrong key.

### Axis B — which key pays for the chosen provider

`resolveAnthropicApiKey` / `resolveDeepseekApiKey` share identical precedence:

1. the user's **own** decrypted key for that provider, if set — **always wins when present; the `canUseServerKey` flag does NOT gate it**;
2. else the **server** key — only if `hasServerKeyAccess(user)` is true: the instance-wide `SERVER_KEY_BY_DEFAULT`, or the per-user grant **plus** agreement to the current terms (admins exempt) (**one gate covers BOTH** server keys, `DEEPSEEK_API_KEY` + `ANTHROPIC_API_KEY` — no separate per-provider flag), **and** only while the account is under its spend ceiling — `assertUnderServerKeyCeiling` throws `ServerKeyBudgetSpentError` past it ([cost.md → Per-account budget](cost.md#per-account-budget-on-the-server-key));
3. else throw `NoAnthropicKeyError` / `NoDeepseekKeyError` (code `NO_ANTHROPIC_KEY` / `NO_DEEPSEEK_KEY`).

There is **no DeepSeek→Anthropic provider fallback**: a user missing a DeepSeek key gets a hard `NO_DEEPSEEK_KEY`, not a silent Anthropic call. That code flows through `runUserMessage` → the chat route → `apiKeyBlocker` in [chatStore.ts](../src/client/chatStore.ts) → the blocker modal.

### Key-source matrix

| Call                               | Provider      | Key source (own → server-if-flag → throw)            |
| ---------------------------------- | ------------- | ---------------------------------------------------- |
| Core Hank chat + every other sub-agent | DeepSeek  | own `DEEPSEEK_API_KEY` → server `DEEPSEEK_API_KEY`   |
| PDF read (`read_pdf`)              | **Anthropic** | own `ANTHROPIC_API_KEY` → server `ANTHROPIC_API_KEY` |

### The dual-key consequence (onboarding)

**Chat needs a DeepSeek credential; reading a PDF needs an Anthropic one.** A missing Anthropic key degrades gracefully, so onboarding is never hard-blocked past chat:

- Chat runs on DeepSeek. The chat pre-flight ([runUserMessage.ts](../src/server/agent/runtime/runUserMessage.ts)) resolves the DeepSeek key and says `NO_DEEPSEEK_KEY` if it's absent — this is the **authoritative** first-turn gate. The first-load gate in [page.tsx](../src/app/page.tsx) keys on `hasDeepseekKey || hasServerKeyAccess(...)` (best-effort; it can't see whether `DEEPSEEK_API_KEY` is set in the env, so the runtime gate is the real one).
- A PDF résumé upload without Anthropic → structured `{ ok:false, error }` from the [résumé route](../src/app/api/documents/resume/route.ts); the user uploads a .docx or just types their background (résumé is optional). A .docx résumé needs only DeepSeek.
- A PDF attached in chat without Anthropic → [`read_attachment`](../src/server/tools/registry/readAttachment.ts) returns an `is_error` result and Hank says he couldn't read it; the chat key-blocker never fires for it.
- A PDF-read failure **never** reaches the chat key-blocker: its throws become the structured error or `is_error` result above.

### The key-blocker modal (six reasons, two providers)

[`ApiKeyBlockerModal`](../src/client/components/ApiKeyBlockerModal.tsx) is paste-fixable for **both** providers. The six `ApiKeyBlockerReason`s ([chatStore.ts](../src/client/chatStore.ts)):

| SSE code (source)                                  | Reason               | Modal saves      |
| -------------------------------------------------- | -------------------- | ---------------- |
| `NO_DEEPSEEK_KEY` (runUserMessage pre-flight)      | `missing_deepseek`   | DeepSeek key     |
| `INVALID_DEEPSEEK_KEY` (chat route, 401 mid-turn)  | `invalid_deepseek`   | DeepSeek key     |
| `DEEPSEEK_NO_CREDIT` (chat route, 402 / balance)   | `deepseek_no_credit` | DeepSeek key     |
| `NO_ANTHROPIC_KEY` (override pre-flight)            | `missing`            | Anthropic key    |
| `INVALID_ANTHROPIC_KEY` / `ANTHROPIC_NO_CREDIT`    | `invalid` / `no_credit` | Anthropic key |

The mid-turn classifier is `classifyLlmError` in [chat/route.ts](../src/app/api/chat/route.ts): a bare `Anthropic.APIError` reaching the chat catch is a **DeepSeek** error (the main agent is DeepSeek; PDF-read faults can't propagate here), so 401 → `INVALID_DEEPSEEK_KEY`, 402/balance → `DEEPSEEK_NO_CREDIT`. The three Anthropic reasons are unreachable from chat while `HANK_MODEL` names a DeepSeek model; they're kept for the PDF surfaces and for that const ever moving.

**Two more reasons ride the same signal and are not key faults**, so the modal doesn't offer a paste form for them:

| Set by | Reason | What the user sees |
| --- | --- | --- |
| First load ([AppShell.tsx](../src/app/AppShell.tsx)), when `serverKeyAccess` is `"terms_pending"` | `terms_pending` | [`TermsGate`](../src/client/components/Terms/TermsGate.tsx) in the modal's place — the terms, "Agree and start", and "Decline and sign out" |
| `SERVER_KEY_BUDGET_SPENT` (runUserMessage pre-flight), or `budgetSpent` on `/api/session` | `budget_spent` | No modal. [`BudgetSpentNotice`](../src/client/components/Chat/ChatPanel/BudgetSpentNotice.tsx) replaces the composer with a feedback form; everything else stays readable |

`/api/session` reports `budgetSpent` on every refetch, so the notice appears at the end of the turn that spent the budget rather than on the next send, and lifts by itself when an admin raises the budget.

## The model lives with the sub-agent

**Each call site declares one model, next to the prompt it applies to** — a `const MODEL: LlmModel` at the top of the sub-agent's file, [`HANK_MODEL`](../src/server/agent/hank/call.ts) for the main agent. That model runs, verbatim. It is also **private to the sub-agent** — a procedure that calls one names no model and resolves no client; the template does both. There is no operation→model map, no per-provider fork, and no env lever that swaps it.

```ts
// V4 Flash 6/0/0 against rebuilt self-contained fixtures (2026-06-19) — the
// verdict is bounded by the summary + thesis it's handed. V4 Flash was retired
// 2026-09-10; this runs V4.1 Flash, not yet re-audited.
const MODEL: LlmModel = "deepseek-flash";
```

| Model             | Use                                                                         |
| ----------------- | --------------------------------------------------------------------------- |
| `deepseek-v4-pro` | default for anything unaudited                                              |
| `deepseek-flash`  | V4.1 Flash, a generation newer than pro; ~⅓ the price; sub-agents that pass audit on it; the only DeepSeek model that reads an image |
| `claude-*`        | reading PDFs only                                                           |

**Governing principle:** flash holds when the task self-verifies (e.g. `company_basic_info`'s URL hunt checks itself via `test_scrape`) or is bounded extraction/gating; use **pro** for grounded generation/coherence with **no self-verification loop** (flash fabricates there, and as the chat agent it acts on a misreading of what the user asked for). Each pin carries its audit history as a comment above the const — read it and re-audit before moving one.

**DeepSeek retires a model name without breaking it.** A retired name keeps answering, served by its successor: `deepseek-v4-flash` ran V4.1 Flash from 2026-09-10 on, so every audit comment on it described a model prod no longer ran. The response's `model` field echoes whatever was requested, so nothing at runtime can tell. [The daily price check](cost.md#pricing) catches it instead: it reports a DeepSeek id in `MODELS` that is no longer listed, or is listed only as a legacy name. Repoint the pin, and say in its comment which model its scores were measured on.

The whole ladder in one command:

```sh
grep -rn -B4 "MODEL: LlmModel" src/server/subagents/registry src/server/agent/hank/call.ts
```

## DeepSeek endpoint quirks (handled in [deepseek.ts](../src/server/platform/llm/deepseek.ts))

- **Thinking is disabled BY DEFAULT; a call site opts in by declaring it.** v4-pro defaults to thinking mode, which rejects a forced `tool_choice` (HTTP 400). Almost everything here forces one, so the factory defaults `thinking: { type: "disabled" }` — but only when the call site hasn't set `thinking` itself (`thinking: body.thinking ?? { type: "disabled" }`). **Who opts in is a declared field, not an inline decision:** [`reasoning`](../src/server/platform/llm/reasoning.ts) — `HANK_REASONING` in [hank/call.ts](../src/server/agent/hank/call.ts) for the main agent, `reasoning` on each `SubAgentDef`. Exactly one thing opts in: the main agent (`budget: 2048`, streamed by `runAgentTurn` with no forced tool_choice — this also fixes the reasoning-leak where a force-disabled reasoning model dumped its reasoning into visible chat). Every sub-agent declares `{mode:"scratchpad"}` and gets a leading private `analysis` field instead — the substitute that works under a forced tool_choice — or, for the two pure extractions, `{mode:"none"}`. See [sub-agents.md → How a sub-agent reasons](sub-agents.md).
- **A forced `tool_choice` is intermittently IGNORED** — DeepSeek sometimes returns text or a read-tool call instead of the named tool, where Anthropic always honors it. This was the sole cause of every prod sub-agent `"exhausted N turns"` failure. **Mitigation lives in the sub-agent harness, NOT the request defaults:** [`runSubAgent`](../src/server/subagents/lib/runSubAgent.ts) retries the forced-final `tool_choice` `forceOutputAttempts` times (default 3) before giving up. See [sub-agents.md](sub-agents.md#the-tool-loop-judgement-contract).
- **`max_tokens` is doubled**, exactly once per request whether it is created or streamed (capped at v4-pro's 384k ceiling). The SDK's `stream` sends its request through `create` on the same patched object, so the wrapper marks a body it has already defaulted. Non-thinking v4-pro emits larger tool payloads and was truncating against Claude-sized caps. Billed per actual output token, so the higher cap only costs more when needed.
- **The client sets its request timeout explicitly** (10 minutes, the SDK's own default). With no timeout on the client, the SDK refuses a non-streaming request before sending it once `max_tokens` passes about 21k ("Streaming is required for operations that may take longer than 10 minutes"), and the doubling above puts any sub-agent that declares more than about 10k over that line. `parse_resume` declares 16k.
- **`cache_control` is silently ignored** (DeepSeek auto-caches by prefix). Our sub-agent cache markers no-op — harmless.
- **Mid-array `role:"system"` messages are accepted** (verified against the live API) — this is why UI-provenance replay notes ride a `role:"system"` message (see [uiProvenance.ts](../src/server/agent/session/uiProvenance.ts)).
- **Web search:** DeepSeek advertises `server_tool_use` + `web_search_tool_result`, so `find_companies`'s web search works. Its results bill as input tokens; DeepSeek charged per search as well only from 1 to 18 November 2026 (in [pricing.ts](../src/server/platform/runs/pricing.ts)).

## Claude request rules (handled in [anthropic.ts](../src/server/platform/llm/anthropic.ts))

Per model, in a `NORMALIZATIONS` table — a model with no row is sent as written.

- **Sonnet 5.5 400s on a forced `tool_choice`** (`tool` / `any`), so a forced output schema goes out as `auto`. A reply that skips the schema is what [`runSubAgent`](../src/server/subagents/lib/runSubAgent.ts)'s nudge loop already handles for DeepSeek.
- **Sonnet 5.5 400s on `thinking: {type: "disabled"}`** and thinks adaptively when `thinking` is omitted. A call site that sets no `thinking` gets `{type: "between_tools"}`, the model's off switch, so `reasoning: {mode: "none"}` still means no thinking. `reasoning: {mode: "thinking"}` can't run on it: `budget_tokens` is a 400 too.
- **A refusal** (`stop_reason: "refusal"`) fails the sub-agent with that reason rather than parsing an empty reply. Server-side `fallbacks` are deliberately off: they answer on a different model than the one the call site names.

## Cost

Every model's price history lives in [pricing.ts](../src/server/platform/runs/pricing.ts). Rough ladder, off-peak: v4-pro is 3× cheaper than Sonnet 5.5 on input and 5× on output; flash is 3–4× cheaper again than pro. **DeepSeek doubles its prices in its peak hours** (01:00–04:00 and 06:00–10:00 UTC on weekdays, US evenings), which halves those gaps. That's why a call's cost is stamped on its row when it's recorded (`TokenUsage.costUsd`) rather than priced on read. Because the factory returns the id that ran, `recordUsage` prices the right model. See [cost.md → Pricing](cost.md#pricing).

## Settings & audit affordances

- **User-facing:** [settings/SettingsView.tsx](../src/app/settings/SettingsView.tsx) + [actions.ts](../src/app/settings/actions.ts) — a **DeepSeek** key panel (primary, required for chat) and an **Anthropic** key panel (labeled as the PDF reader's). Both save/clear with a live validation call (low-balance detected via a `/balance|insufficient/i` match on DeepSeek, `/credit balance/i` on Anthropic). There is no longer a provider toggle.
- **Harness:** nothing to configure. [qa-audit](../scripts/regression/conversations/run.ts) and the [sub-agent audits](../scripts/regression/sub-agents/run-all.ts) run each sub-agent on the model it declares, so they always grade what prod runs; both need `DEEPSEEK_API_KEY` for the code under test plus `ANTHROPIC_API_KEY` for the Opus judge/persona (whose clients don't go through the factory). The old `--deepseek` flags are gone with the env override they set. To A/B a tuned prompt flash-vs-pro, edit that sub-agent's `MODEL` const — it's a one-line diff, and the audit then grades the pin you'd actually ship.
