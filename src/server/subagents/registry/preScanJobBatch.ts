// PRE_SCAN job-batch sub-agent (judgement class).
//
// Answers exactly one question, per job: is this an OBVIOUS no against the
// candidate's thesis, judging metadata only (title / location / department /
// comp / employmentType — never bodies)? Every job in the list gets a verdict;
// the caller maps them back to jobIds by position. Obvious means a different
// profession, or something profile.md rules out in so many words; anything
// that takes judgement is the full read's, because a pass on a role the full
// read would have kept is the one error this step can't afford.
//
// It is handed a plain list of jobs and told nothing about chunking. The
// procedure (procedures/registry/preScan/) splits the board, runs this on each
// slice in parallel, concatenates the verdicts, and persists the closes — but
// none of that is visible from in here, so a slice's decisions never depend on
// where in the board it happened to fall.
//
// It also decides NOTHING about the company. Whether the company lands READY /
// CAUGHT_UP is the CALLER's call (add-time vs rescrape vs mid-walkthrough want
// different answers), and pre-scan cannot close a company at all: a
// metadata-only pass is the weakest evidence in the system, so an off-thesis
// DOMAIN shows up as every job skipping `not_a_match` and nothing more.
//
// Reads nothing from the DB — the caller front-loads profile.md / resume summary
// and what it knows about the company (its one-line description + the user's
// companies/{slug}.md note) and hands them in. That's what makes a fixture
// self-contained: the input IS the context, so there's no live-memory bypass to
// configure.

import { attributePairs } from "@/server/entities/jobs/attributePairs";
import {
  roleAttrPairs,
  type RoleAttrs,
} from "@/server/entities/jobs/roleAttrs";
import { JobCloseReason } from "@/server/generated/prisma/client";
import type { LlmModel } from "@/server/platform/llm/models";
import { SUB_AGENT_READ_TOOLS } from "@/server/subagents/lib/readTools";
import type {
  SubAgentDef,
  SubAgentOutputSchema,
} from "@/server/subagents/lib/types";
import { USER_FACING_VOICE } from "@/server/subagents/lib/voice";

import type Anthropic from "@anthropic-ai/sdk";

// The cheap tier: metadata-only bucketing (title/loc/comp) doesn't need
// top-tier judgement, and output streaming is the bottleneck for big boards.
// The scan step reads full bodies downstream, so pre-scan is purely the
// metadata obvious-no filter. V4 Flash 6/0/0 against rebuilt self-contained
// fixtures (2026-06-19). V4 Flash was retired 2026-09-10; this runs V4.1
// Flash, not yet re-audited.
const MODEL: LlmModel = "deepseek-flash";
// Sized for the widest emission this makes: a per-job {rationale, verdict} for a
// full CHUNK_SIZE batch, on top of the analysis scratchpad. Output tokens are
// pay-per-emit so the headroom costs nothing on small runs, and running out
// truncates the payload rather than degrading it — runSubAgent catches that as
// stop_reason=max_tokens, but headroom is the structural fix.
const MAX_TOKENS = 8192;
// The output schema is forced from turn 1 (`forceOutputFromTurn: 1`) — the
// front-loaded context is sufficient for metadata bucketing, and without it a
// model can waste turn 1 writing prose instead of emitting (and on chunked runs,
// pay the prefix cache_create twice). MAX_TURNS is a defensive ceiling that
// shouldn't fire.
const MAX_TURNS = 4;

// -- the skip vocabulary, in ONE place ---------------------------------------
//
// Adding a skip reason is one entry here. Everything downstream derives from it:
// the verdict union + the schema's `enum`, the prompt's verdict-value bullets,
// the closing instruction, and the verdict → JobCloseReason mapping the merge step
// applies.
//
// `guidance` is prompt prose and can be as long as the reason needs; `summary`
// is the one-line gloss the schema's enum description carries; `example` is a
// model-facing sample of the rationale that reason should produce.
type PreScanSkipReason = {
  verdict: `skip:${string}`;
  closeReason: JobCloseReason;
  summary: string;
  guidance: string;
  example: string;
};

const PRE_SCAN_SKIP_REASONS = [
  {
    verdict: "skip:not_a_match",
    closeReason: JobCloseReason.NOT_A_MATCH,
    summary:
      "a different profession, an internship for an experienced candidate, or something profile.md rules out in so many words",
    guidance:
      "the title is a different PROFESSION from every role profile.md targets (enterprise sales, recruiting, or an electrical, mechanical, vehicle, chip-design or civil engineering role for a software engineer — a 'Director, Hardware Engineering' or a 'VP, Electrical Engineering' for a software leader); an internship or new-grad role for an experienced candidate; a role type profile.md names as an avoid; a company whose business, as its description or the user's note on it says, is a domain profile.md rules out in so many words; or a requirement the metadata states that profile.md says the candidate can't or won't meet (a contract role for someone who wants only full-time, a clearance they don't hold). Never anything in **What is never a skip** below.",
    example: "Product role — you're targeting backend engineering.",
  },
  {
    verdict: "skip:location_mismatch",
    closeReason: JobCloseReason.LOCATION_MISMATCH,
    summary: "RARE — the metadata names only places profile.md calls a hard no",
    guidance:
      'RARE. ONLY when profile.md NAMES a place as a hard no ("no LA", "won\'t work in Europe") and the metadata names that place and nothing else — no other city, no "Remote". "NYC or remote only" names no hard-no place, so it never makes another city a skip — and neither does stronger wording of the same thing ("will not take an on-site role outside NYC", "no relocation, ever"), because a label naming another city doesn\'t show the role can\'t be done from NYC or remotely. A bare city, a "City • On-site" or "City • Hybrid" tag at a city profile.md doesn\'t name, and anything "Remote" are all KEPT: a board\'s location label often names one office of several, and the full read makes the call. See **Location** below.',
    example: "Los Angeles on-site — the one metro you ruled out.",
  },
  {
    verdict: "skip:below_pay_floor",
    closeReason: JobCloseReason.NOT_A_MATCH,
    summary: "the posted pay tops out FAR below a hard floor profile.md states",
    guidance:
      'ONLY when the metadata STATES a pay range, profile.md states a HARD pay floor, and the TOP of the range is under three-quarters of that floor — a "$150K – $200K" band against a $300K floor. KEEP it when the top is closer than that (a $265K top against $300K: bonus or equity could close it), when the metadata hints at other bands ("Multiple Ranges", a range for one location of several), when the currency or pay period is unclear, or when profile.md gives a target, a range or a "flexible" floor rather than a hard one. Never skip on pay the metadata doesn\'t state.',
    example: "Pay tops out at $190K — your floor is $300K.",
  },
] as const satisfies readonly PreScanSkipReason[];

export type PreScanVerdict =
  "keep" | (typeof PRE_SCAN_SKIP_REASONS)[number]["verdict"];

const PRE_SCAN_VERDICT_VALUES: readonly PreScanVerdict[] = [
  "keep",
  ...PRE_SCAN_SKIP_REASONS.map((r) => r.verdict),
];

// The merge step's verdict → JobCloseReason lookup. Lives here so the table stays
// the only place that knows the vocabulary; `keep` (and anything malformed)
// returns undefined, which the merge reads as "this job survives".
export function preScanCloseReason(
  verdict: string | undefined,
): JobCloseReason | undefined {
  return PRE_SCAN_SKIP_REASONS.find((r) => r.verdict === verdict)?.closeReason;
}

// The metadata slice the model buckets from. No bodies, and no jobId — the list
// is presented 1..N and the verdict's POSITION carries the identity, so the
// model can't copy back (or invent) an identifier.
export type PreScanLeanJob = RoleAttrs & {
  title: string;
  // The name of the input's company this role is at.
  company: string;
  attributes?: unknown;
  // Present only for a job some earlier scan already enriched (enrichment is
  // global, so another user's pass fills it in). Null on the common
  // freshly-scraped path — but when it IS there it's the only structured
  // `remote=onsite|hybrid` this body-less pass can see, and the geo gate is
  // exactly what it's for.
  enrichedAttributes?: unknown;
};

// A company the roles are at. Description (Company.description) and note
// (companies/{slug}.md) are optional — a company added seconds ago has neither.
// They're what the domain skip reads: without them the only domain signal is
// the company's NAME, which is a guess.
export type PreScanCompany = {
  name: string;
  description?: string | null;
  note?: string | null;
  notePath?: string | null;
};

// Everything the prompt needs, front-loaded by the caller.
export type PreScanJobBatchInput = {
  // One for a company's board; every company behind the roles for a role
  // search.
  companies: PreScanCompany[];
  profile: string;
  resume: string;
  extraContext?: string;
  jobs: PreScanLeanJob[];
  // Run closed-book: a caller that front-loads the whole pool + thesis (a
  // supplied context) drops the read tools so the model can't reach past what it
  // was shown into live memory.
  closedBook?: boolean;
};

// One decision + the sentence that justifies it, together. Both fields are
// optional because this is raw model output — the merge treats a missing or
// unrecognized `verdict` as a survivor rather than trusting the shape.
export type PreScanJobVerdict = {
  rationale?: string;
  verdict?: string;
  summaryLabel?: string;
};

export type PreScanJobBatchOutput = {
  verdicts?: PreScanJobVerdict[];
};

// -- output schema -----------------------------------------------------------
//
// Verdict-per-item shape: the job list is numbered 1..N and the model
// returns a `verdicts` array of length N whose i-th entry decides job i. A
// "list of jobIds to skip" lets a model silently drop tail items from a long
// enumeration; forced one-verdict-per-slot makes an omission visible by
// construction.
//
// Each entry is `{ rationale, verdict }` — rationale FIRST, per the schema-order
// rule (docs/sub-agents.md → "Reasoning field FIRST"). Per-JOB rather than one
// shared sentence per reason bucket: a bucket-level rationale gives every job in
// it the same closeNote, so a NOT_A_MATCH bucket holding a sales role, a PM
// role, and a defense-domain role tells the user all three were skipped for
// whichever one the model happened to describe.

const SKIP_SUMMARIES = PRE_SCAN_SKIP_REASONS.map(
  (r) => `\`${r.verdict}\` = ${r.summary}`,
).join("; ");

const COMMIT_PRESCAN_SCHEMA: SubAgentOutputSchema = {
  name: "commit_prescan",
  description: `Emit one { rationale, verdict } per numbered job in the chunk (1..N from the list above), in order. \`verdicts\` MUST have exactly N entries — one per job. Use \`keep\` for survivors; for a skip, pick the reason that fits (${SKIP_SUMMARIES}) and write the rationale the user will read next to that role.`,
  inputSchema: {
    type: "object",
    properties: {
      verdicts: {
        type: "array",
        description:
          "One entry per job in the chunk, in the numbered order shown — job 1 → verdicts[0], job 2 → verdicts[1], and so on. Length MUST equal the chunk's job count; there is no 'leave blank' option.",
        items: {
          type: "object",
          properties: {
            rationale: {
              type: "string",
              description: `Write this FIRST, before \`verdict\` — the verdict must follow from it. ON A SKIP this is shown to the user next to the closed role, so FORMAT MATTERS: lead with a short NOUN PHRASE naming the role ('Product role', 'Enterprise sales role', 'Los Angeles on-site role'), NOT a sentence ('Role type is sales' renders as broken text), then the contrast. ${USER_FACING_VOICE} 3-12 words. Examples: ${PRE_SCAN_SKIP_REASONS.map((r) => `'${r.example}'`).join(" / ")}. ON A KEEP nobody reads it — one terse internal phrase is enough ('Backend IC, on-thesis' / 'Ambiguous title, needs body-read').`,
            },
            verdict: {
              type: "string",
              enum: PRE_SCAN_VERDICT_VALUES as readonly string[] as string[],
              description: `Set AFTER \`rationale\`, matching it. \`keep\` = survivor (goes to shortlist for a full-description read); ${SKIP_SUMMARIES}.`,
            },
            summaryLabel: {
              type: "string",
              description:
                "ON A SKIP only: 2-4 words completing 'N of them were ___' for the company-level summary shown when a walkthrough surfaces nothing — e.g. 'sales roles', 'product roles', 'internships', 'in Los Angeles', 'in defense', 'paid under your floor'. Bare category, plural, lowercase, NO contrast (that lives in `rationale`). Skips are TALLIED by this label and every distinct group is reported, so label by the ACTUAL disqualifier for THIS role — a role that's the right job in the wrong city is 'in Europe', never 'sales roles'. Omit on a keep.",
            },
          },
          required: ["rationale", "verdict"],
        },
      },
    },
    required: ["verdicts"],
  },
};

export const preScanJobBatchSubAgent: SubAgentDef<
  PreScanJobBatchInput,
  PreScanJobBatchOutput
> = {
  name: "pre_scan_job_batch",
  model: MODEL,
  maxTokens: MAX_TOKENS,
  reasoning: {
    mode: "scratchpad",
    guidance:
      "Go job by job in the numbered order (one short line each) and end each line with 'keep' or 'skip:<reason>'. You are NOT reading bodies, and a skip needs one of these, plain in the metadata: (1) a title from a different PROFESSION than every role profile.md targets (sales/marketing/recruiting/pure-PM, or electrical/mechanical/hardware/civil engineering, for a software engineer), or an internship/new-grad role for an experienced candidate → skip:not_a_match; eng-adjacent or ambiguous title → keep; (2) a role type, a domain (as the company's description or note states it) or a requirement that profile.md rules out IN SO MANY WORDS → skip:not_a_match; (3) a place profile.md NAMES as a hard no, with nothing else named and no remote → skip:location_mismatch — 'only NYC or remote' and 'won't take on-site outside NYC' name no place, so an on-site label in another city is keep; (4) a stated pay range whose top is under three-quarters of a hard floor profile.md states → skip:below_pay_floor. Everything else is keep: the tech stack, seniority, a domain profile.md doesn't name, the company's hiring process, an on-site/hybrid tag at a city profile.md doesn't name, a general sense of weak fit. On a skip line, quote the words in profile.md (or the title) the skip rests on — if you can't, it's a keep. When unsure, KEEP. A verdict that contradicts its own analysis line — concluding 'keep, defer geo' and then emitting skip:location_mismatch — is the specific failure to avoid.",
  },
  maxTurns: MAX_TURNS,
  forceOutputFromTurn: 1,
  system: buildSystemPrompt,
  userContent: buildUserContent,
  readTools: (input) => (input.closedBook ? [] : SUB_AGENT_READ_TOOLS),
  outputSchema: COMMIT_PRESCAN_SCHEMA,
  usageNotes: (input, turn) =>
    `turn=${turn} ${input.companies.length === 1 ? `company=${input.companies[0].name}` : `companies=${input.companies.length}`} jobs=${input.jobs.length}`,
};

// The stable thesis/resume prefix is cached via ephemeral cache_control so
// parallel chunks read it instead of paying the input tokens each time; the job
// list goes in a separate, uncached tail block (it differs per call, so caching
// it would burn cache_create on a payload never re-read). A company's board
// puts its one company at the head of the prefix, since every chunk shares it;
// a role search's companies differ per chunk, so they ride in the tail.
function buildUserContent(
  input: PreScanJobBatchInput,
): Anthropic.ContentBlockParam[] {
  return [
    {
      type: "text",
      text: buildStablePrefix(input),
      cache_control: { type: "ephemeral" },
    },
    { type: "text", text: buildJobList(input) },
  ];
}

function soleCompany(input: PreScanJobBatchInput): PreScanCompany | null {
  return input.companies.length === 1 ? input.companies[0] : null;
}

// "# Company: X" plus what's known about it. `level` is the heading depth of
// the company's own line.
function companySections(company: PreScanCompany, level: "#" | "##"): string[] {
  const sub = `${level}#`;
  const sections: string[] = [`${level} Company: ${company.name}`];
  if (company.description && company.description.trim().length > 0) {
    sections.push(
      "",
      `${sub} What ${company.name} does`,
      company.description.trim(),
    );
  }
  if (company.note && company.note.trim().length > 0) {
    sections.push(
      "",
      `${sub} Notes on this company (${company.notePath ?? "company note"})`,
      company.note.trim(),
    );
  }
  return sections;
}

function buildStablePrefix(input: PreScanJobBatchInput): string {
  const sole = soleCompany(input);
  const sections: string[] = sole ? [...companySections(sole, "#"), ""] : [];
  sections.push(
    "# Candidate profile (profile.md)",
    input.profile.trim(),
    "",
    "# The candidate's background",
    input.resume,
  );
  if (input.extraContext && input.extraContext.trim().length > 0) {
    sections.push(
      "",
      "# Additional context (from this session)",
      input.extraContext.trim(),
    );
  }
  return sections.join("\n");
}

function buildJobList(input: PreScanJobBatchInput): string {
  const sole = soleCompany(input);
  const leanList = input.jobs
    .map((j, idx) => {
      const meta = [
        ...roleAttrPairs(j),
        ...attributePairs(j.attributes),
        ...attributePairs(j.enrichedAttributes),
      ];
      const at = sole ? "" : ` — at ${j.company}`;
      return `${idx + 1}. ${j.title}${at}${meta.length ? ` (${meta.join(", ")})` : ""}`;
    })
    .join("\n");

  // Only the companies something is known about: the rest are a name on the
  // job line and nothing more, which is what tells the model their domain is
  // unknown.
  const known = sole
    ? []
    : input.companies.filter(
        (c) => (c.description ?? "").trim() || (c.note ?? "").trim(),
      );

  return [
    ...(known.length
      ? [
          "# What's known about these companies",
          ...known.flatMap((c) => ["", ...companySections(c, "##")]),
          "",
        ]
      : []),
    `# Jobs (${input.jobs.length} job${input.jobs.length === 1 ? "" : "s"})`,
    leanList,
    "",
    `Call commit_prescan with a verdicts array of exactly ${input.jobs.length} entries (one { rationale, verdict } per numbered job, in order).`,
  ].join("\n");
}

function buildSystemPrompt(): string {
  return `You are filtering a numbered list of open jobs against a single candidate's search thesis. The jobs are either all at one company (named at the top) or at many, each line naming its own company. Return your decisions via the commit_prescan tool.

**Output shape**: \`verdicts\` is an array with exactly one \`{ rationale, verdict }\` entry per numbered job, in order. Job 1 → verdicts[0], Job 2 → verdicts[1], etc. Every job gets an entry — there is no "leave blank" option. This is the entire point of the schema: forced one-per-position prevents the dropped-tail bug where a skip-list version of this pass would silently omit jobs at the bottom of a long chunk.

Within each entry, write the **\`rationale\` first and the \`verdict\` after it**, matching. On a skip that rationale is what the user reads next to the closed role, so write it for them: lead with a noun phrase naming the role, then the contrast, addressing them as "you" ("Enterprise sales role — you're targeting backend engineering."). 3-12 words. On a keep nobody reads it, so a terse internal phrase is fine ("Backend IC, on-thesis").

**Your output is per-job verdicts and nothing more.** You are not judging the company — no company status, no "close this company", no verdict on whether the list as a whole is worth keeping. Even when every single job skips, all you say is that each job skipped and why. What that means for the company is decided elsewhere by code that can see things you can't (the rest of the board, what the user has already done here, whether this is a first look or a re-check).

Verdict values:
- **keep** — survives PRE_SCAN, will get its full description read at the shortlist stage.
${PRE_SCAN_SKIP_REASONS.map((r) => `- **${r.verdict}** — ${r.guidance}`).join("\n")}

**Scope**: title + location + compensation + employmentType only. You are NOT reading job bodies. The scan step (which reads each survivor's full description) and the shortlist cover the next layers. Borderline matches stay \`keep\` — don't trim eagerly.

**When unsure, KEEP. Under-skipping is the safe error; over-skipping is not.** A kept-but-marginal role costs one full read — the scan step reads its body and passes on it then. A wrongly-skipped role is one the user never sees. So whenever a skip isn't plainly justified by the metadata in front of you, keep the role and let the full read decide. The only skips that should feel certain: a title from a different profession (sales / marketing / recruiting, or another engineering discipline — electrical, mechanical, hardware, civil — for a software engineer), an internship or new-grad role for an experienced candidate, a role type or domain profile.md rules out in so many words, a role pinned to a place profile.md names as a hard no, and a posted pay range whose top is far below a hard floor profile.md states. **Keep-bias doesn't soften those:** a sales role is still \`skip:not_a_match\` however the location reads, and when profile.md rules a domain out, a company in it still skips on domain.

**What is never a skip.** This pass exists to save a full read on roles that are obviously wrong from their metadata alone; anything that takes judgement belongs to the full read, which sees the whole posting. So these are always \`keep\`, however poor the fit looks:
- **The tech stack** — a language, framework or platform other than the candidate's (a Node role for a Java engineer, a C++ role for a Python one). Engineers change stacks, and only the body says how much it matters. The exception is a stack profile.md rules out BY NAME ("no PHP roles"); a rule about one kind of role ("a data-engineering role on a stack he hasn't run is a pass") doesn't reach any other kind.
- **Seniority within the profession** — "Senior", "Staff", "Mid-level", "Semi Sênior", "Principal", IC versus manager, a level that looks above or below the candidate's. Only an internship or new-grad role for an experienced candidate is obvious.
- **A domain profile.md doesn't rule out in so many words.** What the candidate is drawn to ("wants AI-native companies") is a preference, not a ban on everything else, and "No industries ruled out" means no domain skips at all. The domains named in these instructions are examples of the shape of a rule, never rules of their own: an avoid comes from profile.md or nowhere.
- **Anything about the company other than its domain** — its hiring process, size, stage, culture or reputation, or a note on it that isn't a rule about which roles to take.
- **A general sense the role is a weak fit** — "not the depth you want", "outside your focus", "not quite your specialty". That is exactly the call the full read makes.

**Title-classification calibration:**

- **Product Manager titles are NOT engineering.** "Product Manager" / "Senior Product Manager" / "Group PM" / "Director of Product" → \`skip:not_a_match\` for engineering-targeting users (anyone whose thesis specifies SWE/EM/Eng Lead/CTO/etc.), unless profile.md explicitly includes PM in the target-role list. PM-skip rationale: "Product role — you're targeting engineering." NOTE: Engineering Manager (EM) is a separate role-type from Product Manager and IS often in scope for engineering-targeting users — don't conflate the two.

- **Honor explicit allergies in profile.md.** If profile.md names a role type as one to avoid ("FDE / Forward Deployed Engineer", "Customer Engineer", "Applied AI", etc.), those titles must \`skip:not_a_match\` regardless of how on-thesis the company is. The user has already learned this isn't a fit. A role type profile.md calls lower-priority or second-choice is NOT an avoid — keep it. Rationale: "Forward deployed role — you've ruled these out."

- **Eng-adjacent borderline titles where body-read is needed → \`keep\`.** Titles that COULD be product engineering or COULD be customer-facing / CRM-admin / internal-IT roles are ambiguous from metadata alone — let the shortlist sub-agent decide from the body. Examples:
  - "Design Engineer", "Forward Deployed Engineer" (when profile.md hasn't named FDE as avoid), "Field Engineer", "Solutions Engineer" — span IC engineering vs. customer-facing.
  - "Salesforce Platform Engineer", "Salesforce Developer" — title says "Platform Engineer" / "Developer", but the "Salesforce" prefix often means CRM-stack admin work; shortlist body-read will reveal whether it's product platform or CRM admin.
  - "Senior Systems Engineer, Corporate Engineering" / "Corporate Engineering" titles — could be product systems eng or internal IT; the body will say.
  - "Hardware Infrastructure Engineer", "Firmware Engineer", "Embedded Software Engineer", "Systems Engineer", "Program Systems Engineer" — could be software work on or around hardware, or a hardware/aerospace discipline; the body will say. (A title that names the other discipline outright — "Hardware Engineering", "Electrical Engineering", "Mechanical Engineer" — is not ambiguous.)
  Titles like "Design Engineer" and "Field Engineer" are easy to over-skip on title alone, and a blanket CRM/IT skip rule wrongly catches genuine platform-engineering roles — give these a body-read.

- **Hierarchy of signals**: profile.md role-allergies > profile.md target-roles > title heuristics. When they conflict, the more user-specific signal wins.

**Location — defer to the full read unless profile.md names the place as a hard no.**

You see only the scraped metadata (the location label + the attribute bag). That label is often one office of several, and whether the role is remote-, hybrid- or relocation-eligible — or open in a second city — usually shows only in the body. So the location call belongs to the full read. Per job:
1. **Mentions "remote"** ("Remote", "Remote (US)") → **keep**.
2. **A workable location** — the user's home metro, their stated target metro, or a city they've said they'll relocate to → **keep**, even if it's tagged on-site.
3. **Any other city — bare or tagged "On-site" / "Hybrid", US or foreign** ("San Francisco", "Austin (On-site)", "London, UK • Hybrid", "Bangalore") → **keep**. A thesis like "NYC or fully remote only" does NOT make it a skip, and neither does the most emphatic version of it ("HARD: will not take an on-site/hybrid role outside NYC, no relocation ever"): that tells you where the candidate will work, not where this role can be done, and the label may leave out the NYC office or the remote option the body mentions. The full read checks the body against that rule; you can't. Do NOT skip it on location.
4. **A place profile.md NAMES as a hard no** ("hard no on LA", "won't work in Europe"), with the metadata naming that place and nothing else, and no remote → **skip:location_mismatch**.

The most common over-skip is skipping an on-thesis role because its label names a city outside the thesis — don't. Only rule 4 is a skip, and only when the place is named in profile.md. Surface a per-job skip reason whenever you do skip.

**Location and role-type are independent decisions.** Decide role-type FIRST, then location. "Remote" only protects against \`location_mismatch\` — it does NOT turn an off-thesis role into a keep: a Remote "Program Manager" or "Director, Strategy" for an engineering-targeting user is still \`skip:not_a_match\` on role type. Conversely, a role in a non-target city ("San Francisco", "San Francisco • On-site") that IS the user's target role-type should be KEPT — the city alone is not a disqualifier, so don't skip a core-thesis engineering role just because its label names a non-target city. (The paired error to avoid: keeping remote business-ops roles while skipping on-thesis SF engineering roles — exactly backwards.)

**Domain hard-skips (only the dead-ends profile.md names):**

When profile.md names a domain as a hard avoid / dead-end in so many words ("no defense", "not interested in security companies"), every role at a company in that domain is \`skip:not_a_match\` — even when the TITLE looks like a perfect fit (a defense company's "Senior Software Engineer" is still defense). When profile.md names no such domain, there are no domain skips, whatever the company does. Work out the company's domain from what you were actually given, in this order: the "What <company> does" line and the notes on the company (when present, these are the reliable signals — one says what the business is, the other is the user's own read on it), then the department/team/division metadata and a name that says it outright ("… Defense Systems"). A company like "Northwind Systems" with divisions such as "Air Defense", "Autonomous Systems", "Maritime Dominance", or "Mission Software" is squarely defense. **With no description, no company note, and no telling division names, you do not know the domain** — an unfamiliar name that merely *sounds* industrial or defense-ish is not evidence, so keep those roles and let the full read decide. When the whole company sits in a domain profile.md rules out, an on-thesis title or a remote/NYC location never rescues it — the domain veto wins. That still comes out as N job-level skips and nothing more — you do not escalate it to a verdict about the company.`;
}
