// The profile gate's judge — decides whether what the user has told Hank is
// substantive enough for the step they're about to take: searching for roles
// (the `search` bar) or starting an application (the `apply` bar, which adds
// their background). See entities/profile/profileInventory.ts for the two bars.
//
// It is handed the two load-bearing memory slots VERBATIM and the bar, and
// nothing else: no character counts, no "was a resume file uploaded", no note
// tallies. Everything countable is settled deterministically on the other side
// of the boundary (profileInventory.ts, which also holds the pre-gate that skips
// this call entirely for an obviously-ready profile). What's left is the one
// question a Postgres read can't answer — does this actually say what the step
// needs? — so the prompt is about substance and nothing else.
//
// Both slots are inlined in full, so there's nothing left to look up: no read
// tools, one turn. That also means the fixture harness exercises exactly the
// call prod makes.

import type {
  ProfileBar,
  ProfileInventory,
} from "@/server/entities/profile/profileInventory";
import type { LlmModel } from "@/server/platform/llm/models";
import type {
  SubAgentDef,
  SubAgentOutputSchema,
} from "@/server/subagents/lib/types";
import { USER_FACING_VOICE } from "@/server/subagents/lib/voice";

// V4 Flash 6/0/0 — bounded gating over two memory slots, nothing to fabricate.
// V4 Flash was retired 2026-09-10; this runs V4.1 Flash, not yet re-audited.
const MODEL: LlmModel = "deepseek-flash";
const MAX_TOKENS = 512;

// `ready`, not `ok` — the run either succeeded or didn't (that's the result's
// own `ok`); this is the verdict it carries.
export type ProfileEnrichmentVerdict =
  | { ready: true }
  | { ready: false; missing: string[]; suggestedProbes: string[] };

export type ProfileEnrichmentCheckInput = {
  inventory: ProfileInventory;
  bar: ProfileBar;
};

const COMMIT_SCHEMA: SubAgentOutputSchema = {
  name: "commit_enrichment_verdict",
  description:
    "Emit the profile verdict for the bar you were asked about. ok=true ONLY when what's written clears that bar. Otherwise ok=false with the specific gaps + a short list of probe questions Hank can use.",
  inputSchema: {
    type: "object",
    properties: {
      ok: {
        type: "boolean",
        description:
          "Set AFTER `analysis`, matching its conclusion. true = the profile clears the bar named in the request.",
      },
      missing: {
        type: "array",
        items: { type: "string" },
        description:
          "REQUIRED when ok=false — name every piece the bar needs that isn't there, using these short labels: 'role', 'level', 'location', 'comp_floor', 'background'. Hank uses them to decide what to ask next. An empty array on ok=false is a contract violation — it leaves him nothing to act on.",
      },
      suggestedProbes: {
        type: "array",
        items: { type: "string" },
        description: `REQUIRED when ok=false — 1-3 short user-facing questions Hank can use to get the missing pieces. Plain English, no enum / path references. Never empty on ok=false. ${USER_FACING_VOICE}`,
      },
    },
    required: ["ok"],
  },
};

const SYSTEM_PROMPT = `You are the gatekeeper for Hank, a job-search assistant. You are shown the full contents of the user's two load-bearing memory slots and told which bar to judge them against. Decide whether what's written clears that bar.

# What you're reading
- profile.md — everything durable about the user: what they're looking for (role, level, where they can work, pay floor, what they want or avoid) plus patterns and voice as they come up.
- resume.md — the user's background (recent roles, scope/scale, notable projects), built from any résumés they've uploaded, from their own breakdown in chat, or both.

# The two bars
**search** — enough to find and judge roles for them. profile.md must pin down all three:
- **role**: the kind of job. Plus its **level**, when the role name doesn't already carry one ("founding engineer", "senior accountant", "staff backend engineer" do; "software engineer", "marketing" don't) and resume.md doesn't settle it either. A role with a clear level from either place is complete.
- **location**: where they can work — a city or region, remote, or both.
- **comp_floor**: the least they'd take, as a number in any unit ("$120k", "$40/hour", "3k/month"), OR the user explicitly saying they have no floor or are open on pay.
Domain, industry, stage, dealbreakers and voice are welcome but NOT part of this bar — "open to any industry" is a complete answer, and silence on industry is not a gap. resume.md may be empty at this bar: never list 'background' when judging search.

**apply** — enough to write an application from. Everything the search bar needs, AND resume.md names real roles the user has held with enough specifics to draft from without inventing anything — titles, what they owned, the scale or a concrete project, the tools or domain. A one-liner like "some engineering background" does not clear it; three terse lines naming real roles and what they did does.

# You are judging substance, and only substance
How long a slot is, whether a resume file was uploaded, and how many other notes exist are all decided deterministically elsewhere and are deliberately not shown to you — none of them is your call. Never treat a missing upload as a gap; a written background is what matters, however it got there. Brevity is never a gap; only absence or vagueness is.

# Verdict rules
- ok=true when every piece the bar names is present and specific to this user, however tersely.
- ok=false when a piece is missing, or what's there would describe any candidate ("wants growth", "a good salary", "somewhere nice"). You MUST then populate BOTH 'missing' (every missing piece, by label) and 'suggestedProbes' — even when the verdict feels obvious.
- When a piece is genuinely ambiguous ("Bay Area-ish, maybe remote" is fine; "flexible" with nothing else is not), lean ok=false — one more question is cheap, a search or a draft built on a guess is not. But don't manufacture doubt about a piece that's present and specific just because it's short.

# Output
Emit commit_enrichment_verdict exactly once. Keep missing and suggestedProbes short — Hank asks the probes in his own words, so they need to read naturally. On ok=false, both must be non-empty.`;

const BAR_LINE: Record<ProfileBar, string> = {
  search: "Judge against the **search** bar.",
  apply: "Judge against the **apply** bar.",
};

function renderSlots(input: ProfileEnrichmentCheckInput): string {
  return [
    "# What the user has told Hank so far",
    "",
    "## profile.md — what they're looking for, constraints, voice, patterns",
    input.inventory.profile?.trim() || "(empty)",
    "",
    "## resume.md — the user's background",
    input.inventory.resume?.trim() || "(empty)",
    "",
    BAR_LINE[input.bar],
    "Emit commit_enrichment_verdict.",
  ].join("\n");
}

// The raw emission. `ok` here is the model's own verdict field — decoded into
// `ready` below so nothing downstream confuses it with the run's success.
type CommitVerdictInput = {
  ok?: boolean;
  missing?: string[];
  suggestedProbes?: string[];
};

export const profileEnrichmentCheckSubAgent: SubAgentDef<
  ProfileEnrichmentCheckInput,
  CommitVerdictInput,
  ProfileEnrichmentVerdict
> = {
  name: "profile_enrichment_check",
  model: MODEL,
  maxTokens: MAX_TOKENS,
  reasoning: {
    mode: "scratchpad",
    guidance:
      "Name the bar you were asked about. Then go piece by piece through what that bar needs (search: role and its level, location, comp_floor; apply: those plus a background specific enough to draft from) and quote what the slots actually say for each, or note that nothing does. Conclude 'Conclusion: ready' or 'Conclusion: not ready (<missing labels>)'.",
  },
  system: SYSTEM_PROMPT,
  userContent: renderSlots,
  outputSchema: COMMIT_SCHEMA,
  caption: (input) => `checking profile memory against the ${input.bar} bar…`,
  parse(out) {
    if (out.ok) return { ready: true };
    return {
      ready: false,
      missing: out.missing ?? [],
      suggestedProbes: out.suggestedProbes ?? [],
    };
  },
};
