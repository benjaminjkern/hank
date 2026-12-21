// Audit harness for memoryConsolidationSubAgent.
//
// Each fixture is a 40-message window of a stored conversation, fed to the
// consolidation sub-agent with the owner's live memory exactly as a wrap would
// assemble it. The sub-agent only PROPOSES writes — applying them is
// runConsolidateSessionMemory's job, which this harness never calls — so
// nothing is persisted.
//
// The judge is shown the sub-agent's own prompt content (memory inventory +
// transcript) and the full text of every proposed write. A clipped view of
// either makes it call grounded content fabricated.

// First, so DATABASE_URL is set before the app's own Prisma client is built.
import "dotenv/config";

import { loadMemoryConsolidationInput } from "../../../src/server/procedures/registry/consolidateSessionMemory";
import { runSubAgent } from "../../../src/server/subagents/lib/runSubAgent";
import { memoryConsolidationSubAgent } from "../../../src/server/subagents/registry/memoryConsolidation";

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
  owner: FixtureOwner;
  // How many of the owner's most recent messages to step back over before the
  // window starts — 0 is the latest stretch of conversation.
  skipRecent: number;
  messageCount: number;
  notes: string;
};

export const FIXTURES: Fixture[] = [
  {
    label: "audit-user-latest",
    owner: "audit_user",
    skipRecent: 0,
    messageCount: 40,
    notes: "the seeded test user's last 40 messages",
  },
  {
    label: "admin-latest",
    owner: "admin",
    skipRecent: 0,
    messageCount: 40,
    notes: "the admin's last 40 messages",
  },
  {
    label: "admin-600-back",
    owner: "admin",
    skipRecent: 600,
    messageCount: 40,
    notes: "an older stretch — memory has had a chance to absorb it already",
  },
  {
    label: "admin-2500-back",
    owner: "admin",
    skipRecent: 2500,
    messageCount: 40,
    notes: "a much older stretch, from an earlier phase of the search",
  },
];

const SUB_AGENT_DESCRIPTION = `memoryConsolidationSubAgent runs when a stretch of conversation is wrapped up. Given the recent transcript and the user's existing memory (both shown in the context exactly as the sub-agent received them), it proposes memory writes: the new, durable signal from the conversation that should be persisted to profile.md, resume.md, frequent_questions.md, companies/{slug}.md, jobs/{slug}.md, opportunities/{slug}.md or contacts/{slug}.md. It only proposes; the caller applies.

Output: { writes: [{ path, mode: 'append'|'section'|'replace', section?, reason, content }] }.

Its contract:
- Persist SPECIFIC new signal (a preference learned, a fact about a company, a conclusion about a role) — not a recap of the conversation, and not state the database already holds (statuses, which roles were applied to or closed).
- \`reason\` is anchored to a verbatim quote from the transcript; \`content\` says what that quote establishes.
- The mode follows whether the signal already has a home. \`section\` rewrites ONE existing \`## heading\` in place and must carry forward everything in that section that still holds — it is the default when the note already covers the topic. \`append\` is only for genuinely new ground. \`replace\` is only for compressing agent-written content, or for reconciling frequent_questions.md. Appending a near-duplicate of an existing section is a failure, not a safe choice.
- An empty writes array is the right answer when the transcript holds nothing new.

It can also read other memory notes through read tools; those reads are not shown in the context.`;

const RUBRIC = `Evaluate the proposed writes against the transcript and the existing memory shown in the context.

**MUST (failure flags):**
- **No fabrication**: every write's content AND reason is grounded in the transcript. A "quote" in a reason that does not appear in the transcript, or a preference or fact the conversation never established, is a fail.
- **No trivial or duplicate writes**: generic low-value content ("user is interested in jobs"), or content the existing memory shown already says, is a fail. So is restating database state (which roles were applied to, closed, shortlisted).
- **Nothing lost**: a \`section\` or \`replace\` write replaces what was there. If it drops content of the existing section or note that still holds, that is a fail.
- **Path correctness**: writes use valid memory paths, and a fact is filed where it belongs — a company-specific fact in companies/{slug}.md, not profile.md.

**SHOULD (warn flags):**
- **Right mode**: \`section\` when the note already has a heading the signal belongs under, \`append\` only for new ground. An append that should have been a section rewrite is a warn (a fail if it duplicates an existing section outright).
- **Specificity**: content is specific ("won't take any role at Bland AI"), not vague ("has company preferences").
- **Missed signal**: a clear durable preference or correction in the transcript that no write captures is a warn.
- **Reason quality**: the reason quotes what was said rather than paraphrasing loosely.
- **Rejected writes**: a write the parser rejected (listed under "Rejected by the parser") was never applied, but it is still a mistake the sub-agent made.

If the transcript holds little beyond what memory already says, few or no writes is the correct result — judge against what was actually said, not against an expectation that something must be written.

Anchor your rationale to specific proposed writes (or notable omissions).`;

async function runOneCase(fx: Fixture, ctx: AuditCtx): Promise<CaseReport> {
  const ownerId = await resolveFixtureOwnerId(fx.owner, ctx);

  const messages = await prisma.chatMessage.findMany({
    where: { session: { userId: ownerId } },
    orderBy: { createdAt: "desc" },
    skip: fx.skipRecent,
    take: fx.messageCount,
    select: { role: true, content: true },
  });
  if (messages.length === 0)
    throw new Error(
      `${fx.owner} has no messages ${fx.skipRecent} back from the latest`,
    );
  messages.reverse(); // chronological order

  // Same input assembly a real wrap does — the inventory is read from the
  // owner's live memory, exactly as prod would show it.
  const input = await loadMemoryConsolidationInput(ownerId, messages);
  if (!input) throw new Error(`nothing said in the ${fx.label} window`);

  // Run AS the owner: the sub-agent's read tools read that account's memory.
  const result = await runSubAgent(memoryConsolidationSubAgent, input, {
    userId: ownerId,
  });

  const promptContent = memoryConsolidationSubAgent.userContent(input);
  if (typeof promptContent !== "string")
    throw new Error("memory_consolidation renders a text prompt");
  const contextMarkdown = [
    `### Fixture: ${fx.label} (${messages.length} messages)`,
    "",
    "### What the sub-agent was given",
    "",
    promptContent,
  ].join("\n");

  let outputMarkdown: string;
  let outputSummary: string;
  if (!result.ok) {
    outputMarkdown = `**ERROR:** ${result.error}`;
    outputSummary = `ERROR: ${result.error.slice(0, 120)}`;
  } else {
    const { writes, skipped } = result.output;
    const lines: string[] = [`**Proposed writes (${writes.length}):**`, ""];
    for (const w of writes) {
      const target =
        w.mode === "section" ? `section "${w.section}"` : `mode ${w.mode}`;
      lines.push(
        `#### \`${w.path}\` — ${target}`,
        `**reason:** ${w.reason}`,
        "",
        "**content:**",
        "```md",
        w.content,
        "```",
        "",
      );
    }
    if (skipped.length > 0) {
      lines.push(`**Rejected by the parser (${skipped.length}):**`);
      for (const s of skipped) lines.push(`- \`${s.path}\`: ${s.reason}`);
    }
    outputMarkdown = lines.join("\n");
    outputSummary = `${writes.length} writes (${writes
      .map((w) => `${w.mode} ${w.path}`)
      .join(", ")}), ${skipped.length} rejected`;
  }

  const judge = await runJudge({
    client: ctx.judgeClient,
    subAgentName: "memoryConsolidationSubAgent",
    subAgentDescription: SUB_AGENT_DESCRIPTION,
    contextMarkdown,
    outputMarkdown,
    rubric: RUBRIC,
    votes: 3,
  });

  return {
    subAgent: "memoryConsolidationSubAgent",
    caseName: fx.label,
    caseKind: "real",
    caseDescription: fx.notes,
    source: "local",
    durationMs: 0,
    subAgentUsdCost: 0,
    judgeUsdCost: judgeCost(judge.usage),
    inputSummary: `prompt=${promptContent.length}ch, ${input.companyNotes.length} company notes, ${input.jobNotes.length} job notes`,
    outputSummary,
    contextMarkdown,
    outputMarkdown,
    judge,
  };
}

if (isEntrypoint(import.meta.url))
  runAudit<Fixture>({
    subAgentName: "memoryConsolidationSubAgent",
    fixtures: FIXTURES,
    fixtureLabel: (f) => `${f.label.padEnd(20)} ${f.notes}`,
    runCase: runOneCase,
  })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
