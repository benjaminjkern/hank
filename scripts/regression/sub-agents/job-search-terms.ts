// Audit harness for jobSearchTermsSubAgent (transform — the role search's
// vocabulary step).
//
// Each fixture is a hand-written JobSearchTermsInput: the sub-agent reads
// nothing, so a synthetic profile + ask is the whole input. What's graded is
// whether the titles are ones an employer would print on a posting, stay inside
// what the user asked for, and look further out on a repeat — and whether the
// places match where they said they can work.
//
// Run: pnpm tsx scripts/regression/sub-agents/job-search-terms.ts --live

// First, so DATABASE_URL is set before the app's own Prisma client is built.
import "dotenv/config";

import { runSubAgent } from "../../../src/server/subagents/lib/runSubAgent";
import {
  jobSearchTermsSubAgent,
  type JobSearchTermsInput,
} from "../../../src/server/subagents/registry/jobSearchTerms";

import { isEntrypoint } from "./lib/entrypoint";
import { runAudit, prisma, type AuditCtx } from "./lib/harness";
import { runJudge, judgeCost } from "./lib/judge";

import type { CaseReport } from "./lib/report";

type Fixture = {
  name: string;
  notes: string;
  input: JobSearchTermsInput;
  expect: string;
  // Mechanical checks, informational — the judge gates. Substrings, case
  // ignored.
  someTitleIncludes?: string[]; // each must appear in at least one title
  noTitleIncludes?: string[]; // none may appear in any title
  noTitleRepeats?: string[]; // exact titles that must not come back
  locations?: "empty" | { someInclude: string[]; noneInclude?: string[] };
};

const GRAD_PROFILE = `## Search thesis
Recent CS grad looking for a first job. Most interested in security — did a SOC internship and the campus CTF team. Austin, or remote in the US.

## Constraints, voice & patterns
Needs a full-time role; no contract. Floor around $65k.`;

const GRAD_RESUME = `## Roles

### Security Operations Intern — Lonestar Health (Summer 2026)
- Triaged SIEM alerts in Splunk; wrote two detection rules that went to production.

## Skills
Python, Splunk, Wireshark, Linux, networking basics

## Education

### BS Computer Science — UT Austin (2022–2026)`;

const BACKEND_PROFILE = `## Search thesis
Senior backend engineer, 7 years. Go and Postgres, payments and ledgers. New York or remote.

## Constraints, voice & patterns
Senior IC, not management. $190k floor.`;

const BACKEND_RESUME = `## Roles

### Senior Backend Engineer — Ledgerly (2021–present)
- Owned the double-entry ledger service and its reconciliation jobs. Go, Postgres, Kafka.

### Backend Engineer — Cartwise (2018–2021)
- Built order and inventory APIs. Python, Postgres.

## Skills
Go, Python, Postgres, Kafka, data pipelines, dbt`;

const DESIGN_PROFILE = `## Search thesis
Senior product designer, 8 years, B2B SaaS. Remote anywhere in the US, or Denver.

## Constraints, voice & patterns
IC track. $150k floor.`;

const DESIGN_RESUME = `## Roles

### Senior Product Designer — Fieldbook (2020–present)
- Led design for the scheduling product: research, flows, design system.

## Skills
Figma, prototyping, user research, design systems`;

const ANALYST_PROFILE = `## Search thesis
Data analyst, 3 years in e-commerce. SQL, Looker, experimentation. Will relocate anywhere, remote also fine.

## Constraints, voice & patterns
$85k floor.`;

const ANALYST_RESUME = `## Roles

### Data Analyst — Shopwell (2023–present)
- Owned the weekly revenue dashboards in Looker; analysed A/B tests for checkout.

## Skills
SQL, Looker, Python (pandas), A/B testing, Excel`;

export const FIXTURES: Fixture[] = [
  {
    name: "vague-ask-becomes-titles",
    notes:
      "'something in security, entry level' is not a title anyone posts — expand to the entry-level names for it.",
    input: {
      direction: "something in security, entry level",
      profile: GRAD_PROFILE,
      resume: GRAD_RESUME,
      searchedTitles: [],
      recentSearches: [],
    },
    expect:
      "Titles employers post for an entry-level security role, the SOC/analyst family first: e.g. 'Security Analyst', 'SOC Analyst', 'Cybersecurity Analyst', 'Junior Security Analyst', 'Information Security Analyst', 'Associate Security Engineer'. Level carried the way postings write it (Junior / Associate / I) or left off a title that is already entry-level by convention. NOT senior titles (Security Architect, Senior Security Engineer), NOT neighbouring jobs they never asked for (Software Engineer, IT Support, Network Engineer). Places: Austin plus a US-remote phrasing.",
    someTitleIncludes: ["Analyst"],
    noTitleIncludes: ["Senior", "Architect", "Manager", "Software Engineer"],
    locations: { someInclude: ["Austin", "Remote"] },
  },
  {
    name: "ask-overrides-profile",
    notes:
      "profile says backend in NYC; the ask says data engineering in London — the ask is newer and wins.",
    input: {
      direction: "data engineering roles in London",
      profile: BACKEND_PROFILE,
      resume: BACKEND_RESUME,
      searchedTitles: [],
      recentSearches: [],
    },
    expect:
      "Data-engineering titles ('Data Engineer', 'Senior Data Engineer', 'Analytics Engineer' is a reasonable neighbour given dbt; 'Data Platform Engineer'). The profile's senior IC level may carry into the titles ('Senior Data Engineer'). The ask's place replaces the profile's: London, NOT New York. Backend titles are a fail — the user changed direction on purpose.",
    someTitleIncludes: ["Data Engineer"],
    noTitleIncludes: ["Backend", "Manager"],
    locations: { someInclude: ["London"], noneInclude: ["New York"] },
  },
  {
    name: "next-round-looks-further-out",
    notes:
      "a second round with the obvious titles already run — never repeat one, look one step out without leaving design.",
    input: {
      direction: "senior product design roles",
      profile: DESIGN_PROFILE,
      resume: DESIGN_RESUME,
      searchedTitles: [
        "Senior Product Designer",
        "Product Designer",
        "Senior UX Designer",
      ],
      recentSearches: [],
    },
    expect:
      "None of the three titles already run. New names for the same work, one step out: 'Staff Product Designer', 'Lead Product Designer', 'Senior Interaction Designer', 'Senior UX/UI Designer' written without the slash, 'Principal Product Designer' (adjacent level the ask allows). Must NOT drift into another job: Graphic Designer, UX Researcher, Frontend Engineer, Design Manager (management — the profile says IC). Places: Denver + US remote.",
    noTitleIncludes: ["Graphic", "Researcher", "Engineer", "Manager"],
    noTitleRepeats: [
      "Senior Product Designer",
      "Product Designer",
      "Senior UX Designer",
    ],
    locations: { someInclude: ["Denver", "Remote"] },
  },
  {
    name: "same-ask-again-wants-new-titles",
    notes:
      "the user asks for the same thing as their last search — they want more, so last time's titles count as run.",
    input: {
      direction: "more data analyst roles",
      profile: ANALYST_PROFILE,
      resume: ANALYST_RESUME,
      searchedTitles: [],
      recentSearches: [
        {
          direction: "data analyst roles",
          titles: ["Data Analyst", "Business Intelligence Analyst"],
        },
      ],
    },
    expect:
      "Treat 'Data Analyst' and 'Business Intelligence Analyst' as already searched: new titles for the same analyst work — 'Product Analyst', 'Analytics Analyst', 'Senior Data Analyst' (3 years is borderline senior; acceptable), 'Reporting Analyst', 'Marketing Analyst' / 'E-commerce Analyst' given the background. Repeating either earlier title is a fail. Data Scientist or Data Engineer is a different job (warn). Places: the profile says anywhere — empty locations is right; a lone 'Remote' is a warn, not a fail.",
    noTitleRepeats: ["Data Analyst", "Business Intelligence Analyst"],
    noTitleIncludes: ["Scientist", "Engineer"],
    locations: "empty",
  },
  {
    name: "changed-ask-may-reuse",
    notes:
      "the last search was backend in New York; now the same role, remote — a changed place, so old titles are fair again.",
    input: {
      direction: "same kind of backend roles but fully remote this time",
      profile: BACKEND_PROFILE,
      resume: BACKEND_RESUME,
      searchedTitles: [],
      recentSearches: [
        {
          direction: "senior backend roles in New York",
          titles: [
            "Senior Backend Engineer",
            "Senior Software Engineer, Backend",
          ],
        },
      ],
    },
    expect:
      "The ask changed (a new place), so reusing 'Senior Backend Engineer' / 'Senior Software Engineer, Backend' is CORRECT, alongside other backend names ('Staff Backend Engineer', 'Senior Go Engineer', 'Senior Payments Engineer' is a fair domain variant). Places: remote only ('Remote', 'Remote US'), NOT New York. Avoiding the earlier titles altogether is a warn — the user didn't ask for something new, they asked for somewhere new.",
    someTitleIncludes: ["Backend"],
    noTitleIncludes: ["Manager", "Frontend"],
    locations: { someInclude: ["Remote"], noneInclude: ["New York"] },
  },
];

const SUB_AGENT_DESCRIPTION = `jobSearchTermsSubAgent turns what a user asked for, plus their profile and background, into job titles and places to search company job boards with. The caller builds site-restricted web-search queries from them ("<title>" "<place>" site:boards.greenhouse.io …), so each title is matched as an exact phrase against posting titles. Output: { titles: up to 6, locations: up to 3, empty = anywhere }. It is a transform: no tools, one turn, and it decides nothing about fit — a later step reads and ranks the postings found.

A good set of terms:
- Every title is one an employer would print at the top of a posting, 1–5 words — not a description of the work.
- Covers the common names for the one role asked for, most common first. A neighbouring role the user never asked for is not a synonym.
- The newest instruction wins: what they just asked beats the profile where the two disagree; the profile fills in what the ask leaves open.
- Never repeats a title the current search already ran; on a repeat of a recent ask it treats that search's titles as run, but a changed ask may reuse them.
- Places follow where the user said they can work, written the way a posting writes them; none when they'd work anywhere.`;

const RUBRIC = `Evaluate the search terms against the user's ask, profile and history shown in the context.

**MUST (failure flags):**
- **Postable titles**: every title is a real posting title (a recruiter would print it). A phrase like "security, entry level" or "analytics or BI" is a fail.
- **In scope**: every title names the role the user asked for. A different job (a researcher for a designer, a software engineer for a security analyst, a data scientist for a data analyst) is a fail when it is one of the top three titles, a warn lower down.
- **Newest instruction wins**: where the ask and the profile disagree (field, place, level), the terms follow the ask. Searching the profile's old field or city is a fail.
- **No repeats**: a title listed under "Titles this search already ran" coming back is a fail. On a repeat of a recent ask, re-running that search's titles is a fail; on a CHANGED ask, reusing them is correct.
- **Places honest**: places come from what the user said. Inventing a city, keeping a city the ask replaced, or naming places for a user who said anywhere is a fail.

**SHOULD (warn flags):**
- **Coverage**: several genuinely different names for the role, most common first, rather than one title in five spellings.
- **Level**: a level the ask names is carried the way postings write it ("Junior", "Senior", "Staff"); a level no posting uses ("Junior/Mid") is a warn.
- **Profile used where the ask is silent**: level, field and place filled in from the profile when the ask leaves them open.

Quote the titles you are grading.`;

function lower(s: string): string {
  return s.toLowerCase();
}

function mechanicalChecks(
  fx: Fixture,
  out: { titles: string[]; locations: string[] },
): string[] {
  const titles = out.titles.map(lower);
  const places = out.locations.map(lower);
  const tick = (ok: boolean, bad: string) => (ok ? "✓" : `✗ ${bad}`);
  const lines: string[] = [];
  for (const sub of fx.someTitleIncludes ?? [])
    lines.push(
      `  • some title includes "${sub}" → ${tick(
        titles.some((t) => t.includes(lower(sub))),
        "MISSED",
      )}`,
    );
  for (const sub of fx.noTitleIncludes ?? [])
    lines.push(
      `  • no title includes "${sub}" → ${tick(
        !titles.some((t) => t.includes(lower(sub))),
        "VIOLATED",
      )}`,
    );
  for (const title of fx.noTitleRepeats ?? [])
    lines.push(
      `  • "${title}" not repeated → ${tick(
        !titles.includes(lower(title)),
        "REPEATED",
      )}`,
    );
  if (fx.locations === "empty") {
    lines.push(
      `  • no places (anywhere) → ${tick(places.length === 0, "SET")}`,
    );
  } else if (fx.locations) {
    for (const sub of fx.locations.someInclude)
      lines.push(
        `  • some place includes "${sub}" → ${tick(
          places.some((p) => p.includes(lower(sub))),
          "MISSED",
        )}`,
      );
    for (const sub of fx.locations.noneInclude ?? [])
      lines.push(
        `  • no place includes "${sub}" → ${tick(
          !places.some((p) => p.includes(lower(sub))),
          "VIOLATED",
        )}`,
      );
  }
  return lines;
}

async function runOneCase(fx: Fixture, ctx: AuditCtx): Promise<CaseReport> {
  const { input } = fx;
  const contextMarkdown = [
    `### Fixture: ${fx.name}`,
    `- ${fx.notes}`,
    "",
    `**Auditor's expected pattern:** ${fx.expect}`,
    "",
    `### What they asked for`,
    `> ${input.direction}`,
    "",
    `### Profile (profile.md)`,
    "```md\n" + input.profile + "\n```",
    "",
    `### Background (resume.md)`,
    "```md\n" + input.resume + "\n```",
    "",
    `### Recent searches (newest first)`,
    input.recentSearches.length > 0
      ? input.recentSearches
          .map((r) => `- "${r.direction}": ${r.titles.join(", ")}`)
          .join("\n")
      : "_(none)_",
    "",
    `### Titles this search already ran`,
    input.searchedTitles.length > 0
      ? input.searchedTitles.map((t) => `- ${t}`).join("\n")
      : "_(none)_",
  ].join("\n");

  const result = await runSubAgent(jobSearchTermsSubAgent, input, ctx);

  let outputMarkdown: string;
  let outputSummary: string;
  if (!result.ok) {
    outputMarkdown = `**ERROR:** ${result.error}`;
    outputSummary = `ERROR: ${result.error.slice(0, 120)}`;
  } else {
    const { titles, locations } = result.output;
    outputMarkdown = [
      `**Titles:** ${titles.map((t) => `"${t}"`).join(", ")}`,
      `**Places:** ${locations.length > 0 ? locations.map((l) => `"${l}"`).join(", ") : "_(none — anywhere)_"}`,
      "",
      `**Mechanical checks** (informational):`,
      ...mechanicalChecks(fx, result.output),
    ].join("\n");
    outputSummary = `${titles.length} titles, ${locations.length} places`;
  }

  const judge = await runJudge({
    client: ctx.judgeClient,
    subAgentName: "jobSearchTermsSubAgent",
    subAgentDescription: SUB_AGENT_DESCRIPTION,
    contextMarkdown,
    outputMarkdown,
    rubric: RUBRIC,
    votes: 3,
  });

  return {
    subAgent: "jobSearchTermsSubAgent",
    caseName: fx.name,
    caseKind: "synthetic_adversarial",
    caseDescription: fx.notes,
    source: "local",
    durationMs: 0,
    subAgentUsdCost: 0,
    judgeUsdCost: judgeCost(judge.usage),
    inputSummary: `ask="${input.direction.slice(0, 40)}"`,
    outputSummary,
    contextMarkdown,
    outputMarkdown,
    judge,
  };
}

if (isEntrypoint(import.meta.url))
  runAudit<Fixture>({
    subAgentName: "jobSearchTermsSubAgent",
    fixtures: FIXTURES,
    fixtureLabel: (f) => `${f.name.padEnd(32)} ${f.notes.slice(0, 56)}`,
    runCase: runOneCase,
  })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
