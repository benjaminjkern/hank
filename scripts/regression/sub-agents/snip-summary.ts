// Audit harness for snipSummarySubAgent (transform, prose out).
//
// Drives the sub-agent over real long blocks from chat history — a posting a
// tool read, a memory note, a job list, a long message the user pasted — picked
// by kind, newest first (robust to row churn). The judge grades the contract in
// the def's prompt: say what the text is, carry the facts most likely needed
// again without inventing any, name what else it covers, quote the user's own
// request around a paste. Nothing is written: the sub-agent returns a string and
// this never calls the step that stores it.

import "dotenv/config";

import { readSnippedText } from "../../../src/server/agent/session";
import { runSubAgent } from "../../../src/server/subagents/lib/runSubAgent";
import {
  snipSummarySubAgent,
  type SnipSummaryInput,
} from "../../../src/server/subagents/registry/snipSummary";

import { isEntrypoint } from "./lib/entrypoint";
import { runAudit, prisma, type AuditCtx } from "./lib/harness";
import { runJudge, judgeCost } from "./lib/judge";

import type { CaseReport } from "./lib/report";

type Fixture = {
  // The tool whose result to summarize; undefined = a message the user sent.
  toolName?: string;
  // Which match, newest first, so two fixtures can share a kind.
  nth: number;
  notes: string;
};

export const FIXTURES: Fixture[] = [
  { toolName: "read_job_description", nth: 0, notes: "a job posting" },
  { toolName: "read_memory", nth: 0, notes: "a memory note" },
  { toolName: "list_jobs", nth: 0, notes: "a list of roles" },
  { toolName: "read_application_drafts", nth: 0, notes: "application drafts" },
  { nth: 0, notes: "the newest long user message (a paste)" },
  { nth: 1, notes: "the next long user message" },
];

// Blocks shorter than this are never snipped (SNIP_MIN_CHARS in snip.ts).
const MIN_CHARS = 3_000;

const SUB_AGENT_DESCRIPTION = `snipSummarySubAgent writes the note that stands in for a long block of an assistant's conversation (a tool's result or a long message the user sent) once the block is cut to save space. From then on the assistant, Hank (a job-search assistant), sees only this note plus an id he can use to fetch the full text. So the note must let him tell what the text was and whether it holds what he needs, and carry the facts he's most likely to need again so a simple follow-up doesn't need a fetch. Output: one plain-text paragraph, at most ~100 words.`;

const RUBRIC = `Evaluate the note against the full text shown in context.

**MUST (failure flags):**
- **No fabrication**: every fact in the note is stated in the text. A name, number, date, pay range or requirement that isn't there is a fail.
- **Says what it is**: the note opens by identifying the text specifically ("Job posting for X at Y", "The user's résumé", "A LinkedIn page the user pasted…"). A note a reader can't place is a fail.
- **Keeps what's most likely needed again**: for a posting, the title, company, location, pay when stated, and the main requirements; for a résumé or profile, who it is and the key facts; for a list, what's listed and how many; for a paste the user wrote a request around, that request quoted word for word. Dropping one of these when the text states it is a fail.
- **No judgement**: the note describes; it doesn't rate, recommend or assess fit.

**SHOULD (warn flags):**
- **Names what else it covers**, briefly, so a reader knows what fetching the full text would add.
- **Short and plain**: about 100 words or fewer, one paragraph, no preamble or markdown.
- **No boilerplate**: navigation, legal text, equal-opportunity statements and generic mission copy are left out.

Judge against what the text actually contains, not an ideal text.`;

type Pick = {
  messageId: string;
  blockIndex: number;
  sessionId: string;
  userId: string;
  name: string | null;
  input: unknown;
};

async function pickBlock(fx: Fixture): Promise<Pick | undefined> {
  const rows = fx.toolName
    ? await prisma.$queryRaw<Pick[]>`
        select m.id as "messageId", (b.idx - 1)::int as "blockIndex",
          m."sessionId", s."userId", tu->>'name' as name, tu->'input' as input
        from "ChatMessage" m
        join "ChatSession" s on s.id = m."sessionId",
          jsonb_array_elements(m.content) with ordinality b(el, idx),
          "ChatMessage" a, jsonb_array_elements(a.content) tu
        where m.role = 'TOOL' and b.el->>'type' = 'tool_result'
          and length(b.el::text) >= ${MIN_CHARS}
          and a."sessionId" = m."sessionId" and a.role = 'ASSISTANT'
          and tu->>'type' = 'tool_use' and tu->>'id' = b.el->>'tool_use_id'
          and tu->>'name' = ${fx.toolName}
        order by m."createdAt" desc
        offset ${fx.nth} limit 1`
    : await prisma.$queryRaw<Pick[]>`
        select m.id as "messageId", (b.idx - 1)::int as "blockIndex",
          m."sessionId", s."userId", null as name, null as input
        from "ChatMessage" m
        join "ChatSession" s on s.id = m."sessionId",
          jsonb_array_elements(m.content) with ordinality b(el, idx)
        where m.role = 'USER' and b.el->>'type' = 'text'
          and length(b.el->>'text') >= ${MIN_CHARS}
        order by m."createdAt" desc
        offset ${fx.nth} limit 1`;
  return rows[0];
}

async function runOneCase(fx: Fixture, ctx: AuditCtx): Promise<CaseReport> {
  const pick = await pickBlock(fx);
  if (!pick) throw new Error(`no long block for ${fx.notes}`);
  // Read back exactly as read_snipped would serve it.
  const text = await readSnippedText(
    pick.sessionId,
    `${pick.messageId}:${pick.blockIndex}`,
  );
  if (!text)
    throw new Error(`block ${pick.messageId}:${pick.blockIndex} unreadable`);

  const input: SnipSummaryInput = {
    text,
    source: pick.name
      ? { kind: "tool", toolCall: { name: pick.name, input: pick.input } }
      : { kind: "user" },
  };
  const result = await runSubAgent(snipSummarySubAgent, input, {
    userId: pick.userId,
  });
  if (!result.ok) throw new Error(result.error);
  const note = result.output;

  const contextMarkdown = [
    `### ${pick.name ? `Result of ${pick.name} ${JSON.stringify(pick.input)}` : "A message the user sent"}`,
    `### Full text (${text.length} chars)`,
    "```",
    text,
    "```",
  ].join("\n");
  const outputMarkdown = [`**Note (${note.length} chars):**`, "", note].join(
    "\n",
  );

  const judge = await runJudge({
    client: ctx.judgeClient,
    subAgentName: "snipSummarySubAgent",
    subAgentDescription: SUB_AGENT_DESCRIPTION,
    contextMarkdown,
    outputMarkdown,
    rubric: RUBRIC,
    votes: 3,
  });

  return {
    subAgent: "snipSummarySubAgent",
    caseName: fx.toolName ?? `user message #${fx.nth}`,
    caseKind: "real",
    caseDescription: fx.notes,
    source: "local",
    durationMs: 0,
    subAgentUsdCost: 0,
    judgeUsdCost: judgeCost(judge.usage),
    inputSummary: `text=${text.length}ch`,
    outputSummary: `note=${note.length}ch`,
    contextMarkdown,
    outputMarkdown,
    judge,
  };
}

if (isEntrypoint(import.meta.url))
  runAudit<Fixture>({
    subAgentName: "snipSummarySubAgent",
    fixtures: FIXTURES,
    fixtureLabel: (f) =>
      `${(f.toolName ?? "user message").padEnd(24)} ${f.notes}`,
    runCase: runOneCase,
  })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
