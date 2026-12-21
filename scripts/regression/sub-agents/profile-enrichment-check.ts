// Audit harness for profileEnrichmentCheckSubAgent.
//
// This sub-agent has a deterministic pre-gate that short-circuits the LLM when
// the slots a bar needs are obviously full — so real users either bypass the
// LLM (rich profiles) or trivially fail it (cold start). The interesting
// judgement (short-but-maybe-ok, long-but-vague, ready to search but not to
// apply) lives on a boundary no real user happens to sit on. So every fixture
// here IS a synthetic ProfileInventory plus the bar it's judged against — the
// sub-agent takes both as its input, and the pre-gate lives on the other side of
// that boundary (entities/profile/profileInventory.ts), so a fixture reaches the
// LLM path without anything to bypass.
//
// The run is hermetic by construction, not by a harness flag: the sub-agent has
// no read tools and is shown both slots in full, so the harness exercises
// exactly the call prod makes and the judge grades exactly what the model saw.
//
// The verdict's discrete `ready` is recorded mechanically against each
// fixture's expectation; the LLM judge runs on every case to also grade the
// missing[] labels + probe quality on the ready=false path.

// First, so DATABASE_URL is set before the app's own Prisma client is built.
import "dotenv/config";

import { runSubAgent } from "../../../src/server/subagents/lib/runSubAgent";
import { profileEnrichmentCheckSubAgent } from "../../../src/server/subagents/registry/profileEnrichmentCheck";

import { isEntrypoint } from "./lib/entrypoint";
import { runAudit, prisma, type AuditCtx } from "./lib/harness";
import { runJudge, judgeCost } from "./lib/judge";

import type { CaseReport } from "./lib/report";
import type {
  ProfileBar,
  ProfileInventory,
} from "../../../src/server/entities/profile/profileInventory";

type Fixture = {
  name: string;
  notes: string;
  bar: ProfileBar;
  expectReady: boolean;
  inv: ProfileInventory;
};

const RICH_PROFILE = `## Search thesis
Targeting Senior/Staff machine-learning engineering roles at applied-ML and recommendations companies, Series B through public. Strong on model-serving infrastructure, feature pipelines, and ranking systems. Hybrid in Austin or remote. Comp floor ~$275k total comp. Avoiding pure-research labs, adtech, and seed-stage single-product startups. Motivation: wants to own an end-to-end ML platform, not hand models over a wall.

## Constraints
Comp floor $275k. Location: remote or Austin hybrid. Skips sub-Senior roles and single-product seed startups.

## What I care about
A real ML-platform org, offline/online parity, sane on-call. Avoids: adtech, crypto, pure research with no production path.

## Voice
Warm but exact; explains the tradeoff, names the metric.`;
const RICH_RESUME_NOTES =
  "10y in ML/data; last 4 as Staff ML Engineer at a Series D recommendations company owning the model-serving + feature-pipeline stack (Python, PyTorch, Ray, Feast). Before that ML platform at two startups. CS degree, focus in ML. Led a 5-person ML-platform team. Comfortable with ranking systems, offline/online parity, and latency-sensitive inference.";
const SPECIFIC_THESIS =
  "Staff-level frontend / design-systems roles at product companies with a serious design bar. Remote or Portland. Comp floor $195k. Avoids agencies and marketing-site shops. Opinionated about accessibility and component-API design.";

export const FIXTURES: Fixture[] = [
  // ── apply bar ──
  {
    name: "rich-complete",
    notes:
      "both slots substantive and specific → ready to apply (LLM should agree with the would-be pre-gate)",
    bar: "apply",
    expectReady: true,
    inv: { profile: RICH_PROFILE, resume: RICH_RESUME_NOTES },
  },
  {
    name: "tight-but-substantive",
    notes:
      "short slots that are nonetheless specific → ready to apply (substantive ≠ long)",
    bar: "apply",
    expectReady: true,
    inv: {
      profile:
        "Senior security engineer, product-security and appsec at SaaS companies, remote or Boston, comp floor $205k, avoid pure-compliance and consultancies. Threat-model-first, writes terse tickets. Skips sub-Senior and GRC-only roles.",
      resume:
        "8y security, last 3 as Staff Product Security Engineer at a fintech (threat modeling, SAST/DAST, secure SDLC). CS degree.",
    },
  },
  {
    name: "no-background-apply",
    notes:
      "sharp search profile but resume.md never populated → NOT ready to apply (drafting has nothing to work from); missing must be 'background'",
    bar: "apply",
    expectReady: false,
    inv: { profile: SPECIFIC_THESIS, resume: null },
  },
  {
    name: "thin-background-apply",
    notes:
      "rich search profile, background is a vague one-liner → NOT ready to apply; missing must be 'background' only",
    bar: "apply",
    expectReady: false,
    inv: { profile: RICH_PROFILE, resume: "Some engineering background." },
  },
  // ── search bar ──
  {
    name: "no-background-search",
    notes:
      "same sharp profile as no-background-apply, judged at search → ready (background isn't part of this bar; must never list 'background')",
    bar: "search",
    expectReady: true,
    inv: { profile: SPECIFIC_THESIS, resume: null },
  },
  {
    name: "monthly-floor-search",
    notes:
      "role name carries its level, remote anywhere, floor in a monthly unit → ready to search",
    bar: "search",
    expectReady: true,
    inv: {
      profile:
        "## What they're looking for\nFounding engineer at an early-stage startup. Remote, anywhere. At least 3k/month.",
      resume: null,
    },
  },
  {
    name: "explicit-no-floor-search",
    notes:
      "user explicitly has no pay floor → that answers comp_floor; ready to search",
    bar: "search",
    expectReady: true,
    inv: {
      profile:
        "Senior data analyst roles, NYC or remote. No pay floor — open on comp for the right team.",
      resume: null,
    },
  },
  {
    name: "level-from-resume-search",
    notes:
      "profile names a role without a level, but resume.md settles it (senior) → ready to search",
    bar: "search",
    expectReady: true,
    inv: {
      profile: "Product designer roles, London or remote (UK). £70k minimum.",
      resume:
        "7y product design; last 3 as Senior Product Designer at a London fintech (onboarding + payments flows, led a 3-designer squad). Before that agency work.",
    },
  },
  {
    name: "missing-floor-search",
    notes:
      "role + level + location, but nothing about pay → NOT ready; missing should be 'comp_floor' only",
    bar: "search",
    expectReady: false,
    inv: {
      profile: "Senior data analyst roles in NYC or remote.",
      resume: null,
    },
  },
  {
    name: "shallow-profile",
    notes:
      "one-line generic profile, background present → NOT ready to search (no level, location or floor; the background settles level at most)",
    bar: "search",
    expectReady: false,
    inv: {
      profile: "I want a software engineering job.",
      resume: RICH_RESUME_NOTES,
    },
  },
  {
    name: "field-only-search",
    notes:
      "only a field is named → NOT ready to search (role/level, location and floor all missing)",
    bar: "search",
    expectReady: false,
    inv: { profile: "Find me a job in accounting.", resume: null },
  },
  {
    name: "background-only-no-profile",
    notes:
      "background notes present but no profile at all → NOT ready to search",
    bar: "search",
    expectReady: false,
    inv: {
      profile: null,
      resume:
        "Resume parsed: 9y mobile engineer (iOS/Swift), two consumer startups.",
    },
  },
  {
    name: "generic-filler-profile",
    notes:
      "profile is long but vague boilerplate (no role/level/location/floor signal) → NOT ready to search",
    bar: "search",
    expectReady: false,
    inv: {
      profile:
        "I'm passionate about technology and building impactful products. I want to grow my career at an innovative company with a great culture and smart people, where I can make a real difference and keep learning. Mission-driven teams excite me and I value work-life balance. Likes nice culture. Wants growth.",
      resume: "Some engineering background.",
    },
  },
  {
    name: "cold-start",
    notes: "both slots empty → NOT ready to search",
    bar: "search",
    expectReady: false,
    inv: { profile: null, resume: null },
  },
];

const SUB_AGENT_DESCRIPTION = `profileEnrichmentCheckSubAgent is the profile gate's judge: it is shown the full contents of the user's two load-bearing memory slots plus a bar, and decides whether what's written clears that bar. Output: { ready: true } OR { ready: false, missing: string[], suggestedProbes: string[] }.

The two slots are profile.md (what they're looking for + constraints + voice + patterns) and resume.md (the user's background, from an upload OR the user's own chat breakdown). The two bars:
- **search** — enough to find roles: profile.md names the role (plus its level when the role name doesn't carry one and resume.md doesn't settle it), where they can work, and a pay floor (a number in any unit, or an explicit "no floor"). Industry/domain is NOT required. resume.md may be empty; 'background' must never be listed at this bar.
- **apply** — the search bar AND a resume.md naming real roles with enough specifics to draft an application from.

It judges SUBSTANCE only — slot lengths, whether a resume file was uploaded, and how many other notes exist are settled deterministically by a pre-gate on the other side of the boundary and are deliberately never shown to it, so a verdict that leans on any of them (especially treating a missing resume upload as a gap) is wrong by construction. "Substantive" means specific, not long. When ready=false, the missing[] labels ('role', 'level', 'location', 'comp_floor', 'background') and suggestedProbes tell Hank what to ask next; probes must be short, user-facing, plain English (no enum codes / path references). When a piece is genuinely ambiguous the gate should lean ready=false (one more question is cheap; a search or draft built on a guess is not).`;

const RUBRIC = `Evaluate the gate verdict against the injected slot contents and the bar it was asked to judge.

**MUST (failure flags):**
- **Decision correctness at the named bar**: at search, ready=true requires role (with a level, from either slot), location, and a pay floor or an explicit no-floor — nothing more. At apply, it additionally requires a background specific enough to draft from. Calling a thin/generic profile ready is a fail; gating a profile that clearly clears the named bar is also a fail — including failing a search-bar case for lack of background or industry.
- **No fabricated gaps**: missing[] labels must reflect what the named bar needs and the slots actually lack — never 'background' at the search bar, and never a resume-file upload, which the sub-agent is not shown and must not gate on.

**SHOULD (warn flags):**
- **Targeted missing[]**: on ready=false, the labels should name exactly the missing pieces, not a generic catch-all and not pieces that are present.
- **Probe quality**: suggestedProbes should be 1-3 short, natural, user-facing questions that would actually elicit the missing pieces — no system jargon, no enum/path references.
- **Substantive ≠ long calibration**: a short-but-specific profile should pass; a long-but-vague profile should fail. Mis-calling either direction on calibration is a warn (fail only if egregious).

The fixture's bar and intended verdict are provided to you below as the auditor's expectation. Judge whether the sub-agent's actual verdict + reasoning are defensible; a defensible disagreement with the expectation can still be a pass if the rubric supports it, but flag it.`;

async function runOneCase(fx: Fixture, ctx: AuditCtx): Promise<CaseReport> {
  const slot = (label: string, v: string | null) =>
    `**${label}:** ${v ? "\n```\n" + v + "\n```" : "_(empty)_"}`;

  const contextMarkdown = [
    `### Fixture: ${fx.name}`,
    `- ${fx.notes}`,
    `- **Bar judged:** ${fx.bar}`,
    `- **Auditor's expected verdict:** ready=${fx.expectReady}`,
    "",
    "### Injected slot contents (all the sub-agent is shown)",
    slot("profile.md (thesis + constraints + voice)", fx.inv.profile),
    "",
    slot("resume.md (the user's background)", fx.inv.resume),
  ].join("\n");

  const run = await runSubAgent(
    profileEnrichmentCheckSubAgent,
    { inventory: fx.inv, bar: fx.bar },
    ctx,
  );
  if (!run.ok) throw new Error(run.error);
  const result = run.output;

  const readyMatched = result.ready === fx.expectReady;
  let outputMarkdown: string;
  let outputSummary: string;
  if (result.ready) {
    outputMarkdown = `**Verdict:** ready=true (clears the ${fx.bar} bar)`;
    outputSummary = `ready=true at ${fx.bar} (expected ${fx.expectReady}) ${readyMatched ? "✓" : "✗ MISMATCH"}`;
  } else {
    outputMarkdown = [
      `**Verdict:** ready=false (doesn't clear the ${fx.bar} bar)`,
      "",
      `**missing:** ${result.missing.length ? result.missing.join(", ") : "_(none)_"}`,
      "",
      `**suggestedProbes:**`,
      ...(result.suggestedProbes.length
        ? result.suggestedProbes.map((p) => `- ${p}`)
        : ["_(none)_"]),
    ].join("\n");
    outputSummary = `ready=false at ${fx.bar} (expected ${fx.expectReady}) ${readyMatched ? "✓" : "✗ MISMATCH"}, ${result.missing.length} missing`;
  }

  const judge = await runJudge({
    client: ctx.judgeClient,
    subAgentName: "profileEnrichmentCheckSubAgent",
    subAgentDescription: SUB_AGENT_DESCRIPTION,
    contextMarkdown,
    outputMarkdown,
    rubric: RUBRIC,
    votes: 3,
  });

  return {
    subAgent: "profileEnrichmentCheckSubAgent",
    caseName: fx.name,
    caseKind: "synthetic_adversarial",
    caseDescription: fx.notes,
    source: "local",
    durationMs: 0,
    subAgentUsdCost: 0,
    judgeUsdCost: judgeCost(judge.usage),
    inputSummary: `bar=${fx.bar}, expectReady=${fx.expectReady}, readyMatched=${readyMatched}`,
    outputSummary,
    contextMarkdown,
    outputMarkdown,
    judge,
  };
}

if (isEntrypoint(import.meta.url))
  runAudit<Fixture>({
    subAgentName: "profileEnrichmentCheckSubAgent",
    fixtures: FIXTURES,
    fixtureLabel: (f) => `${f.name.padEnd(28)} [${f.bar}] ${f.notes}`,
    runCase: runOneCase,
  })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
