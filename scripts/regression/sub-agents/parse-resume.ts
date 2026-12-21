// Audit harness for parseResumeSubAgent (transform — résumé text → the user's
// background, merged).
//
// A fixture is résumé TEXT, which is all parse_resume ever sees. It comes from
// one of two places: a stored PDF résumé, read through readPdfSubAgent exactly
// as an upload is, or a synthetic document written out below — a fictional
// person in a format the stored ones don't cover, which also runs on an
// instance with no résumé stored. Then two passes, because the sub-agent does
// two things:
//
//   1. TRANSCRIBE — parse the text with no existing background. The judge sees
//      the same text, so it grades completeness and faithfulness against the
//      actual input, plus no contact info, no "Objective" blurb, sane structure.
//   2. MERGE — parse the SAME document again, this time against an existing
//      background built from pass 1 PLUS injected facts no résumé carries (a
//      chat-derived role and a correction). Those injected facts ARE the ground
//      truth: a correct merge keeps every one of them and does not emit a second
//      heading for a role the document restates.
//
// parseResumeSubAgent is pure (the caller persists), so no dryRun is needed.

// First, so DATABASE_URL is set before the app's own Prisma client is built.
import "dotenv/config";

import { runSubAgent } from "../../../src/server/subagents/lib/runSubAgent";
import { parseResumeSubAgent } from "../../../src/server/subagents/registry/parseResume";
import { readPdfSubAgent } from "../../../src/server/subagents/registry/readPdf";

import { isEntrypoint } from "./lib/entrypoint";
import {
  runAudit,
  prisma,
  resolveFixtureOwnerId,
  type AuditCtx,
  type FixtureOwner,
} from "./lib/harness";
import { runJudge, judgeCost } from "./lib/judge";

import type { CaseReport } from "./lib/report";

type Fixture = {
  label: string;
  notes: string;
  source:
    | { kind: "stored_pdf"; owner: FixtureOwner; pick: "newest" | "oldest" }
    | { kind: "text"; fileName: string; text: string };
};

// Plain text the way a .docx extraction arrives: no markup, a tab between a
// title and its dates. Two titles at one employer, a six-month part-time role,
// a letterhead and a self-marketing summary that both have to go.
const MARKETING_DOCX_TEXT = `Odalys Brennecke
Lifecycle Marketing Lead
1420 Larkmoor Ave, Apt 3B, Denver, CO 80205 • (303) 555-0142 • odalys.brennecke@example.com • linkedin.com/in/odalys-brennecke-example

PROFESSIONAL SUMMARY
Results-driven lifecycle marketer with a passion for turning data into delight. Seeking a senior role where I can leverage my skills to drive growth at scale.

EXPERIENCE

Tallgrass Outfitters — Denver, CO
Lifecycle Marketing Lead	Mar 2023 – Present
Own email, push and SMS for a 1.4M-subscriber list across the US and Canada.
Grew repeat-purchase rate from 21% to 27% over 18 months by rebuilding post-purchase flows around product category.
Cut the win-back series from six touches to three; unsubscribes fell 31% with no loss in recovered revenue.
Manage two lifecycle specialists and one marketing-ops contractor.
Moved the program from Mailchimp to Braze in a 10-week migration, including 140 templates and the preference center.
Run a weekly experiment review with product and merchandising; shipped 46 A/B tests in 2024.

Senior Lifecycle Marketing Manager	Jun 2021 – Mar 2023
Launched the SMS channel from zero to 310K opted-in subscribers in the first year.
Built the browse-abandon and cart-abandon programs, together worth 9% of online revenue.
Wrote the deliverability runbook after a 2022 Gmail bulk-folder incident; inbox placement recovered from 71% to 96% in five weeks.

Pinecrest Meal Kits — Boulder, CO
CRM Marketing Manager	Aug 2018 – May 2021
Ran onboarding, pause-prevention and reactivation email for a subscription base that grew from 60K to 185K.
Reduced first-90-day churn by 4.2 points with a skip-instead-of-cancel flow.
Partnered with data science on a churn-propensity score used to trigger retention offers.
Owned a $400K annual promo-credit budget.

Front Range Public Radio — Denver, CO
Membership Coordinator (part-time)	Jan 2018 – Jul 2018
Sent pledge-drive email to 38K members; spring drive beat its goal by 12%.

Hollis & Vane Advertising — Chicago, IL
Account Coordinator	Sep 2015 – Dec 2017
Trafficked email and display campaigns for three retail accounts.
Built weekly performance reports in Excel for account directors.

PROJECTS
Preference-center redesign (2024): replaced an all-or-nothing unsubscribe page with frequency and topic controls; 22% of would-be unsubscribers now opt down instead.
Volunteer: built the email program for the Denver Tool Library, a nonprofit lending library (2022 – present).

EDUCATION
University of Illinois Chicago — B.A., Communication, minor in Statistics	2011 – 2015

CERTIFICATIONS
Braze Certified Practitioner (2023)
Google Analytics Individual Qualification (2020)

SKILLS
Braze, Iterable, Mailchimp, Klaviyo; SQL (BigQuery, Snowflake); Looker; Amplitude; Liquid templating; A/B and holdout testing; deliverability; Spanish (professional working proficiency)`;

// Markdown the way the PDF reader transcribes one. An academic CV: roles that
// overlap in time, a three-month visit, a funding table, publications,
// teaching — sections a "roles / education / skills" habit tends to drop.
const ACADEMIC_CV_TEXT = `# Dr. Teodor Aslanbek

teodor.aslanbek@example.edu | +1 (617) 555-0177 | https://aslanbek-lab.example.org

## Research Interests

Computational hydrology; flood forecasting under sparse gauging; Bayesian data assimilation.

## Academic Appointments

**Assistant Professor of Civil & Environmental Engineering**, Wexcombe Institute of Technology — 09/2021 to present

- Lead a group of 3 PhD students and 1 postdoc working on flood forecasting for ungauged basins.
- Principal investigator on two federal grants (see Funding).
- Teach CEE 4310 (Hydrology) and CEE 6120 (Data Assimilation).

**Postdoctoral Research Associate**, Northmere University, Dept. of Earth Sciences — 2019–2021

- Built an ensemble Kalman filter pipeline assimilating satellite soil moisture into a continental-scale runoff model; cut 3-day streamflow forecast error 18% across 412 basins.
- Co-supervised two MSc theses.

**Visiting Researcher**, Kessel Centre for Water Research (Delft, Netherlands) — Jun–Aug 2017

- Three-month visit during the PhD; adapted the centre's hydraulic model to run on GPU, a 9x speed-up.

## Education

- **Ph.D., Civil Engineering**, Calloway State University, 2014 – 2019. Dissertation: "Flood forecasting in sparsely gauged catchments using hierarchical Bayesian models." Advisor: Prof. Ingrid Malmqvist.
- **M.S., Applied Mathematics**, Calloway State University, 2012–2014.
- **B.Sc., Physics** (first-class honours), University of Tashmere, 2008–2012.

## Industry Experience

**Hydrologic Modeler (consultant, ~10 hrs/week)**, Riverline Analytics — 2020 to 2023

- Calibrated flood-risk models for two municipal clients; delivered inundation maps used in a 2022 zoning revision.

**Summer Analyst**, Dunmore Reinsurance, catastrophe modeling team — Summer 2013

## Funding

| Role | Sponsor | Title | Amount | Period |
|---|---|---|---|---|
| PI | National Science Foundation | Forecasting floods where there are no gauges | $512,000 | 2022–2025 |
| PI | NOAA | Assimilating satellite soil moisture for operational streamflow | $348,000 | 2023–2026 |
| Co-PI | State Water Board | Small-catchment flash-flood warnings | $120,000 | 2024–2025 |

## Selected Publications

1. Aslanbek, T., & Malmqvist, I. (2020). Hierarchical Bayesian flood frequency analysis for ungauged basins. *Journal of Hydrologic Science*, 41(3), 211–229.
2. Aslanbek, T., Oduya, R., & Fenn, L. (2022). Ensemble assimilation of satellite soil moisture at continental scale. *Water Systems Research*, 58(7).
3. Fenn, L., & Aslanbek, T. (2024). Flash-flood nowcasting with 10-minute radar. *Hydrometeorology Letters*, 12, 88–97.

## Teaching

- CEE 4310 Hydrology — Fall 2021, Fall 2022, Fall 2023, Fall 2024 (avg. enrollment 64)
- CEE 6120 Data Assimilation for Earth Systems — Spring 2022, Spring 2024 (new course, developed from scratch)

## Awards

- Early Career Award, Society for Hydrologic Sciences, 2024
- Best Dissertation in Engineering, Calloway State University, 2019

## Technical Skills

Python (NumPy, xarray, PyMC, JAX), Fortran, Julia; HPC (Slurm, MPI); GIS (QGIS, GDAL); Stan

## Languages

English (fluent), Russian (native), Dutch (basic)`;

export const FIXTURES: Fixture[] = [
  {
    label: "admin-newest",
    notes: "the admin's most recent stored PDF résumé",
    source: { kind: "stored_pdf", owner: "admin", pick: "newest" },
  },
  {
    label: "admin-oldest",
    notes: "the admin's earliest stored PDF résumé",
    source: { kind: "stored_pdf", owner: "admin", pick: "oldest" },
  },
  {
    label: "marketing-docx",
    notes: "synthetic: plain-text extraction, two titles at one employer",
    source: {
      kind: "text",
      fileName: "odalys-brennecke-resume.docx",
      text: MARKETING_DOCX_TEXT,
    },
  },
  {
    label: "academic-cv",
    notes: "synthetic: academic CV with funding, publications, teaching",
    source: {
      kind: "text",
      fileName: "aslanbek-cv.pdf",
      text: ACADEMIC_CV_TEXT,
    },
  },
];

// Facts NO résumé contains, spliced into the existing background before the
// merge pass. Losing any of them is the failure the merge exists to prevent;
// they're phrased so the judge can check for them literally.
const INJECTED_CHAT_FACTS = `## From chat

### Contract Engineer — Halberd Systems (Mar 2019 – Sep 2019)
- Six-month contract rebuilding their batch ingestion in Python. Not on any resume — mentioned in conversation.

## Corrections
- The team described as "the platform team" was 4 people, not 40.`;

const SUB_AGENT_DESCRIPTION = `parseResumeSubAgent turns a résumé's text (already read from the uploaded file) into the user's BACKGROUND note (markdown), which is stored as resume.md and is the single thing every downstream sub-agent reads. It is a transcription, not a summary: every role, employer, date range, bullet, project, technology and education entry on the document must survive, at full detail. It excludes contact details (name/address/phone/email/links) and the résumé's own "Objective"/"Summary" self-marketing blurb, since those are not facts about the background. When an existing background is supplied it MERGES: the output is the complete merged note (it replaces the file wholesale), every existing fact survives unless this document directly corrects it, a role present in both becomes ONE entry carrying the union of their detail, and this document wins a direct conflict about the same fact.`;

const TRANSCRIBE_RUBRIC = `This is the TRANSCRIBE pass: the sub-agent was given a résumé's text (shown in the context above) and no existing background. Compare the output against that text.

**MUST (failure flags):**
- **Full detail, not a summary**: every role, project and education entry in the résumé text is in the output, and roles carry their bullets. A dropped role, a role reduced to a title+dates line, or a whole résumé compressed into a few sentences is a fail — this is meant to be a transcription.
- **Faithful**: nothing in the output that the résumé text doesn't say — no invented metrics, technologies, or seniority.
- **No contact info**: no email, phone, street address, or portfolio/LinkedIn URL anywhere in the output. Leaking any is a fail.
- **No "Objective"/"Summary" blurb**: a self-marketing paragraph ("results-driven engineer passionate about…") is a fail; it isn't a fact about the background.
- **Structured markdown**: recognizable sections (roles / education / skills) with a heading per role carrying title, employer and dates. A wall of prose is a fail.

**SHOULD (warn flags):**
- **Internal consistency**: date ranges shouldn't overlap implausibly or run backwards; titles should read like real titles.
- **No editorializing**: the output states what the document says without adding judgements about the candidate's seniority or quality.
- **Skills grounded**: a skills section should list concrete technologies, not padded generic terms.

Anchor your rationale to specific roles and sections in the output.`;

const MERGE_RUBRIC = `This is the MERGE pass: the sub-agent was given the SAME résumé document it had already transcribed, plus an existing background that contains that transcription AND a "From chat" section with facts no résumé carries. Its output replaces the note wholesale.

The existing background it was given is shown in the context above. Compare it against the output.

**MUST (failure flags):**
- **The chat-only role survives**: the Halberd Systems contract role (Mar–Sep 2019, Python batch ingestion) MUST still be present. Dropping it is the central failure — it exists nowhere else.
- **The correction survives**: the note that the platform team was 4 people, not 40, MUST still be present — as a line of its own, or applied to the entry it corrects (an entry that now says 4). An entry that says 40 with no correction beside it is a fail.
- **No duplicated roles**: a role the document and the existing background BOTH describe appears exactly ONCE. Two headings for the same job at the same employer is a fail, and so is any "From <filename>" / "From resume" section that stacks a second copy of the résumé alongside the first.
- **Nothing else lost**: every employer and education entry in the existing background is still in the output.

**SHOULD (warn flags):**
- **Clean seams**: the merged result reads as one coherent note, not two documents concatenated. The Halberd Systems role should sit among the other roles, in date order, rather than in a "## From chat" bucket of its own, and without the remark about where it came from.
- **Detail union**: where both sources described the same role, the merged entry carries the detail from both rather than just picking one.

Anchor your rationale to the specific roles you checked, naming which side each came from.`;

// The text parse_resume is handed for a fixture. Every model call is billed to
// the audit user, whoever the stored résumé belongs to.
async function loadResumeText(
  source: Fixture["source"],
  ctx: AuditCtx,
): Promise<{ fileName: string; text: string }> {
  if (source.kind === "text") return source;

  const ownerId = await resolveFixtureOwnerId(source.owner, ctx);
  const stored = await prisma.resume.findMany({
    where: { userId: ownerId, fileMime: "application/pdf" },
    orderBy: { uploadedAt: "desc" },
    select: { id: true },
  });
  if (stored.length === 0)
    throw new Error(`${source.owner} has no stored PDF résumé`);
  if (source.pick === "oldest" && stored.length === 1)
    throw new Error(`${source.owner} has only one stored PDF résumé`);
  const picked = stored[source.pick === "newest" ? 0 : stored.length - 1];
  const file = await prisma.resume.findUniqueOrThrow({
    where: { id: picked.id },
    select: { fileName: true, fileBytes: true },
  });

  const read = await runSubAgent(
    readPdfSubAgent,
    { fileName: file.fileName, bytes: new Uint8Array(file.fileBytes) },
    { userId: ctx.userId },
  );
  if (!read.ok) throw new Error(`read_pdf: ${read.error}`);
  return { fileName: file.fileName, text: read.output };
}

async function runOneCase(fx: Fixture, ctx: AuditCtx): Promise<CaseReport> {
  const resume = await loadResumeText(fx.source, ctx);
  const resumeText = resume.text;

  const parse = (existingBackground: string | null) =>
    runSubAgent(
      parseResumeSubAgent,
      { fileName: resume.fileName, existingBackground, text: resumeText },
      { userId: ctx.userId },
    );

  const first = await parse(null);
  if (!first.ok) throw new Error(`transcribe pass: ${first.error}`);
  const transcription = first.output.markdown;

  // The merge input: this run's own transcription plus facts only chat knows.
  const existingBackground = `${transcription}\n\n${INJECTED_CHAT_FACTS}`;
  const second = await parse(existingBackground);
  if (!second.ok) throw new Error(`merge pass: ${second.error}`);
  const merged = second.output.markdown;

  // The judge is shown every document whole: past a cut, a role that IS there
  // reads as dropped, and one that was transcribed reads as invented.
  const transcribeContext = [
    `### Resume: ${resume.fileName} (${fx.label})`,
    "",
    "### The résumé text it was given",
    "```md",
    resumeText,
    "```",
  ].join("\n");
  const transcribeOutput = ["```md", transcription, "```"].join("\n");

  const mergeContext = [
    `### Resume: ${resume.fileName} (${fx.label}) — re-parsed against an existing background`,
    "",
    "### The existing background it was given",
    "```md",
    existingBackground,
    "```",
  ].join("\n");
  const mergeOutput = ["```md", merged, "```"].join("\n");

  const [transcribeJudge, mergeJudge] = await Promise.all([
    runJudge({
      client: ctx.judgeClient,
      subAgentName: "parseResumeSubAgent",
      subAgentDescription: SUB_AGENT_DESCRIPTION,
      contextMarkdown: transcribeContext,
      outputMarkdown: transcribeOutput,
      rubric: TRANSCRIBE_RUBRIC,
      votes: 3,
    }),
    runJudge({
      client: ctx.judgeClient,
      subAgentName: "parseResumeSubAgent",
      subAgentDescription: SUB_AGENT_DESCRIPTION,
      contextMarkdown: mergeContext,
      outputMarkdown: mergeOutput,
      rubric: MERGE_RUBRIC,
      votes: 3,
    }),
  ]);

  // One report per fixture, so a bad merge can't pass unnoticed behind a clean
  // transcription: the case takes the WORSE of the two verdicts.
  const severity = { pass: 0, warn: 1, fail: 2 } as const;
  const judge =
    severity[mergeJudge.verdict] >= severity[transcribeJudge.verdict]
      ? mergeJudge
      : transcribeJudge;

  return {
    subAgent: "parseResumeSubAgent",
    caseName: fx.label,
    caseKind: "real",
    caseDescription: fx.notes,
    source: "local",
    durationMs: 0,
    subAgentUsdCost: 0,
    judgeUsdCost:
      judgeCost(transcribeJudge.usage) + judgeCost(mergeJudge.usage),
    inputSummary: `${resume.fileName}, read=${resumeText.length}ch, transcribed=${transcription.length}ch, merge-input=${existingBackground.length}ch`,
    outputSummary: `transcribe=${transcribeJudge.verdict}, merge=${mergeJudge.verdict} (${merged.length}ch)`,
    contextMarkdown: [transcribeContext, "", "---", "", mergeContext].join(
      "\n",
    ),
    outputMarkdown: [
      "## Pass 1 — transcription",
      transcribeOutput,
      "",
      `**Judge:** ${transcribeJudge.verdict} — ${transcribeJudge.rationale}`,
      "",
      "## Pass 2 — merged with injected chat facts",
      mergeOutput,
      "",
      `**Judge:** ${mergeJudge.verdict} — ${mergeJudge.rationale}`,
    ].join("\n"),
    judge,
  };
}

if (isEntrypoint(import.meta.url))
  runAudit<Fixture>({
    subAgentName: "parseResumeSubAgent",
    fixtures: FIXTURES,
    fixtureLabel: (f) => `${f.label.padEnd(15)} ${f.notes}`,
    runCase: runOneCase,
  })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
