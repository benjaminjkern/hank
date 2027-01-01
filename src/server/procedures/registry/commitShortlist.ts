// Commit a shortlist board — a company's or the role search's — then record
// where the user overruled Hank, and on a search, look up any company the
// commit put on the watchlist that the search hadn't already.
//
// The write itself is one transaction in entities (`commitShortlist`). What
// makes this a procedure is what follows it: every row the USER moved is a
// preference signal, and the moment of commit is the last point at which it's
// still attributable. Marks are pre-selected to Hank's proposal, so a row
// carrying `proposedBy=USER` IS a disagreement by construction — the user only
// touches what they'd have had differently.
//
// The signal is relayed into the transcript as a Hank-only note and read by
// the ordinary consolidation pass at the NEXT segment wrap, rather than
// consolidated here or by a bespoke sub-agent. Three reasons: memory writes
// have exactly one home; the consolidator can see the whole conversation
// around the override — the user's own words when they gave a reason ("I'm not
// interested in security"), and nothing but the move itself when they didn't;
// and consolidation is a ~30s LLM pass, which inline here held every
// overridden commit's board on screen for that long (and double-consolidated
// whenever the company ended moments later). The note is a persisted row, so
// nothing is lost by waiting for the wrap.

import { appendPipelineActivity } from "@/server/agent/session";
import { statusEvent, type StatusSay } from "@/server/contracts";
import { prisma } from "@/server/db/prisma";
import {
  commitShortlist,
  type CommitShortlistResult,
} from "@/server/entities/companies/commitShortlist";
import { roundStartedAt } from "@/server/entities/jobs/boardStance";
import {
  boardScopeWhere,
  onBoardWhere,
} from "@/server/entities/jobs/shortlistPool";
import {
  JobEventType,
  ProposedVerdict,
} from "@/server/generated/prisma/client";
import type { RunContext } from "@/server/platform/runContext";
import { procedure } from "@/server/procedures/lib/procedure";
import { runEnrichCompanies } from "@/server/procedures/registry/enrichCompanies";
import type { BoardScope } from "@/shared/shortlistBoardScope";
import { joinList } from "@/shared/utils/text";

const STANCE_WORDS: Record<ProposedVerdict, string> = {
  [ProposedVerdict.PICK]: "pick",
  [ProposedVerdict.BORDERLINE]: "borderline",
  [ProposedVerdict.PASS]: "pass",
};

type Override = {
  title: string;
  // What the user set it to. Null = they cleared it back to undecided.
  verdict: ProposedVerdict | null;
  // What Hank had proposed, so the note says what was overruled rather than
  // just where the row ended up.
  agentVerdict: ProposedVerdict | null;
  agentReason: string | null;
};

// Rows the user moved, read BEFORE the commit clears the stances.
async function loadUserOverrides(
  userId: string,
  scope: BoardScope,
): Promise<Override[]> {
  const rows = await prisma.jobInteraction.findMany({
    where: {
      userId,
      ...boardScopeWhere(scope),
      userVerdict: { not: null },
      ...onBoardWhere(),
    },
    select: {
      agentVerdict: true,
      agentReason: true,
      userVerdict: true,
      job: {
        select: { title: true, company: { select: { name: true } } },
      },
    },
  });
  return rows.map((r) => ({
    // On a search's board the title alone doesn't say which role it was.
    title:
      scope.kind === "search" && r.job.company
        ? `${r.job.title} at ${r.job.company.name}`
        : r.job.title,
    verdict: r.userVerdict,
    agentVerdict: r.agentVerdict,
    agentReason: r.agentReason,
  }));
}

function overrideNote(boardName: string, overrides: Override[]): string {
  const lines = overrides.map((o) => {
    const to = o.verdict
      ? `the user set it to ${STANCE_WORDS[o.verdict]}`
      : "the user left it undecided";
    const from = o.agentVerdict
      ? `, over your ${STANCE_WORDS[o.agentVerdict]}${o.agentReason ? ` ("${o.agentReason}")` : ""}`
      : "";
    return `- ${o.title}: ${to}${from}`;
  });
  return [
    `The user committed the ${boardName} shortlist and overrode the proposal on ${overrides.length} role${overrides.length === 1 ? "" : "s"} — every other role was accepted as proposed:`,
    ...lines,
    "Each of these is a preference signal about what they do and don't want, whether or not they said why in the conversation. What they overruled you ON is the part worth learning from.",
  ].join("\n");
}

// Roles this round's automatic filtering closed and the user pulled back. The
// close REASON is the thing being overruled, so a repeat ("three location
// mismatches revived in one round") says the filter is miscalibrated — which is
// worth more than any single role.
async function loadRevivals(
  userId: string,
  companyId: string,
  since: Date | null,
): Promise<string[]> {
  if (!since) return [];
  const events = await prisma.jobEvent.findMany({
    where: {
      type: JobEventType.REVIVED,
      occurredAt: { gte: since },
      jobInteraction: { userId, job: { companyId } },
    },
    select: {
      notes: true,
      jobInteraction: { select: { job: { select: { title: true } } } },
    },
  });
  return events.map(
    (e) => `- ${e.jobInteraction.job.title}: ${e.notes ?? "revived"}`,
  );
}

export const runCommitShortlist = procedure(
  "commit_shortlist",
  async (
    args: RunContext & {
      sessionId: string;
      scope: BoardScope;
      // How Hank's note names the board: the company's slug, or "role search".
      boardName: string;
      say: StatusSay;
    },
  ): Promise<CommitShortlistResult> => {
    const { scope } = args;
    // Both reads happen BEFORE the commit clears the stances and re-anchors the
    // round; afterwards neither is recoverable. A search has no earlier round
    // at any company, so nothing it filtered was revived from one.
    const [overrides, revivals] = await Promise.all([
      loadUserOverrides(args.userId, scope),
      scope.kind === "company"
        ? roundStartedAt(args.userId, scope.companyId).then((since) =>
            loadRevivals(args.userId, scope.companyId, since),
          )
        : Promise.resolve([]),
    ]);
    const result = await commitShortlist({ userId: args.userId, scope });
    if (!result.ok) return result;

    // Said here rather than by either caller: the tool is a handoff, so Hank
    // gets no turn after it to say this himself.
    if (result.keptStarted.length > 0) {
      const titles = result.keptStarted.map((t) => `“${t}”`).join(", ");
      await args.say(
        statusEvent(
          `Set aside ${titles} instead of closing ${result.keptStarted.length === 1 ? "it" : "them"}, since you’d started applying.`,
        ),
      );
    }

    if (overrides.length > 0 || revivals.length > 0) {
      // Hank-only channel: the user already knows what they clicked, and this is
      // here so the wrap's consolidation pass has the corrections stated plainly
      // (its quote-grounding rule needs something in the transcript to cite).
      await appendPipelineActivity(
        args.sessionId,
        [
          overrides.length > 0 ? overrideNote(args.boardName, overrides) : null,
          revivals.length > 0
            ? [
                `The user also pulled ${revivals.length} role${revivals.length === 1 ? "" : "s"} back that the automatic filtering had closed at ${args.boardName}:`,
                ...revivals,
                "A close REASON showing up repeatedly here is the filter being miscalibrated, which is worth more than any one role.",
              ].join("\n")
            : null,
        ]
          .filter(Boolean)
          .join("\n\n"),
        { runId: args.runId },
      );
    }

    // A search looks its companies up before it ranks them, so most of what a
    // commit adds is already known. The rest arrive as a name and a board URL —
    // a pick on a board an earlier search left open, a lookup the run ran out
    // of time for — and looking them up now is what gives them a description
    // and a logo on the dashboard.
    if (result.addedCompanies.length > 0) {
      const names = result.addedCompanies.map((c) => c.name);
      const toLookUp = result.addedCompanies.filter((c) => !c.lookedUp);
      const added = `Added ${names.length === 1 ? names[0] : `${names.length} companies`} to your watchlist${names.length === 1 ? "" : ` — ${joinList(names)}`}.`;
      const lookingUp =
        toLookUp.length === 0
          ? ""
          : ` Looking ${names.length === 1 ? "it" : toLookUp.length === names.length ? "them" : `${toLookUp.length} of them`} up…`;
      await args.say(statusEvent(`${added}${lookingUp}`));
      if (toLookUp.length > 0) {
        const { notReached } = await runEnrichCompanies({
          ...args,
          companies: toLookUp.map((c) => ({
            companyId: c.companyId,
            slug: c.slug,
            name: c.name,
            ...(c.sourceUrl ? { candidateUrl: c.sourceUrl } : {}),
          })),
        });
        // Walking a company looks it up first, so these aren't lost.
        if (notReached.length > 0) {
          await args.say(
            statusEvent(
              `I'll look up ${joinList(notReached.map((c) => c.name))} when we get to ${notReached.length === 1 ? "it" : "them"}.`,
            ),
          );
        }
      }
    }
    return result;
  },
);
