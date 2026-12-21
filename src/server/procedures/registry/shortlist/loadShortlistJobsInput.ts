// Assembles everything the shortlist ranker judges against: the detail-candidate
// pool on one board (a company's, or the role search's), what each company
// does, the user's profile + resume summary, and the notes attached to those
// companies and to the individual roles.
// The sub-agent has no tools — this is the ONLY place the shortlist round
// touches the DB before the LLM call, so anything missing here is unreachable.
//
// It does NOT feed this user's past AUTOMATED decisions back in as evidence: a
// prior CLOSE's closeNote is agent prose, and feeding a verdict back in as
// "evidence" of a company-level pattern lets one wrong close snowball into the
// next. A board demotion is not a rejection signal here either — it arrives as
// the candidate's own `priorDeferNote` at commit, not as a separate input.

import { prisma } from "@/server/db/prisma";
import {
  liveVerdict,
  placedVerdict,
  STANCE_WORDS,
} from "@/server/entities/jobs/boardStance";
import {
  ROLE_ATTR_SELECT,
  toRoleAttrs,
} from "@/server/entities/jobs/roleAttrs";
import {
  boardScopeWhere,
  onBoardWhere,
  shortlistPoolStatusWhere,
} from "@/server/entities/jobs/shortlistPool";
import { readMemories, readMemory } from "@/server/entities/memory/store";
import { readResumeBackground } from "@/server/entities/profile/resume";
import { JobInteractionStatus } from "@/server/generated/prisma/client";
import type {
  ShortlistJobsInput,
  ShortlistCandidate,
  ShortlistStance,
} from "@/server/subagents/registry/shortlistJobs";
import type { BoardScope } from "@/shared/shortlistBoardScope";

import { shortlistPickCeiling } from "./seedBoardStances";

export type ShortlistJobsInputLoad =
  { ok: true; input: ShortlistJobsInput } | { ok: false; error: string };

export async function loadShortlistJobsInput(args: {
  userId: string;
  scope: BoardScope;
  // Free-form steer for this round, forwarded to the sub-agent verbatim.
  extraContext?: string;
  // Override the status-based pool with an explicit job list. Used by
  // scripts/shortlist-jobs/replay.ts to re-run the ranker over a historical
  // pool; production callers want the status filter.
  jobIds?: string[];
}): Promise<ShortlistJobsInputLoad> {
  const { scope } = args;
  const company =
    scope.kind === "company"
      ? await prisma.company.findUnique({
          where: { id: scope.companyId },
          select: { id: true, name: true, slug: true, description: true },
        })
      : null;
  if (scope.kind === "company" && !company) {
    return { ok: false, error: `no company found for id ${scope.companyId}` };
  }
  const boardName = company?.name ?? "the role search";

  // Detail-candidate pool: every Job on this board whose JobInteraction is in
  // the shortlist pool — SCANNED (survived the scan step's match pass),
  // SHORTLISTED (committed picks, re-ranked so a fresh round can demote them),
  // and the committed passovers (DEFERRED + OUTRANKED, whose deferNote arrives
  // as `priorDeferNote`). NEW is intentionally excluded — the scan step drains
  // NEW into SCANNED/CLOSED first, so a still-NEW row means scan hasn't reached
  // it yet (e.g. a rate-limit straggler) and it shouldn't be ranked until it
  // has. No `take` limit: the sub-agent reads summaries, not bodies, so every
  // survivor on the board is considered in one pass.
  const rows = await prisma.job.findMany({
    where: args.jobIds
      ? {
          id: { in: args.jobIds },
          ...(company ? { companyId: company.id } : {}),
        }
      : {
          jobInteractions: {
            some: {
              userId: args.userId,
              ...boardScopeWhere(scope),
              ...shortlistPoolStatusWhere(),
            },
          },
        },
    select: {
      id: true,
      title: true,
      ...ROLE_ATTR_SELECT,
      attributes: true,
      enrichedSummary: true,
      enrichedAttributes: true,
      rawContent: true,
      company: {
        select: { id: true, name: true, slug: true, description: true },
      },
      jobInteractions: {
        where: { userId: args.userId },
        select: {
          status: true,
          matchBucket: true,
          matchScore: true,
          matchReason: true,
          // Why this role was set aside in an earlier round. Non-null only on
          // a re-rank: committed passovers stay DEFERRED + OUTRANKED with the
          // commit's note, and a role later picked had it cleared at the
          // commit seam.
          deferNote: true,
        },
        take: 1,
      },
    },
  });

  if (rows.length === 0) {
    return {
      ok: false,
      error: args.jobIds
        ? `(none of the ${args.jobIds.length} jobIds matched a Job on ${boardName})`
        : `(no SCANNED jobs on ${boardName} — every job is already terminal for this round)`,
    };
  }

  // The notes on every company in the pool: one on a company's board, one per
  // hiring company on a search's.
  const companyNotePaths = new Map(
    rows.flatMap((j) =>
      j.company
        ? [[j.company.id, `companies/${j.company.slug}.md`] as const]
        : [],
    ),
  );

  const [profile, resume, companyNotes, jobNotes, boardRows] =
    await Promise.all([
      readMemory(args.userId, "profile.md"),
      readResumeBackground(args.userId),
      readMemories(args.userId, [...companyNotePaths.values()]),
      // The candidates' own jobs/{slug}.md notes, in one query. Keyed on the
      // denormalized jobId rather than built from slugs: only 43% of Job rows
      // carry a slug, and this way a note on a slug-less job is still found.
      // (`path` stays authoritative — the prefix is what identifies a job note.)
      prisma.memoryNote.findMany({
        where: {
          userId: args.userId,
          jobId: { in: rows.map((j) => j.id) },
          path: { startsWith: "jobs/" },
        },
        select: { jobId: true, content: true },
      }),
      // Stanced rows already on an open board. Non-empty only when this call is
      // ranking late arrivals into a round in progress — the ranker sees them as
      // context (its pick ceiling counts theirs) but never re-judges them.
      prisma.jobInteraction.findMany({
        where: {
          userId: args.userId,
          ...boardScopeWhere(scope),
          ...onBoardWhere(),
        },
        select: {
          status: true,
          deferReason: true,
          agentVerdict: true,
          agentReason: true,
          userVerdict: true,
          placementVerdict: true,
          job: { select: { title: true } },
        },
      }),
    ]);
  const jobNoteByJobId = new Map(
    jobNotes.flatMap((n) => (n.jobId ? [[n.jobId, n.content] as const] : [])),
  );
  const companyNote = (companyId: string): string | null => {
    const path = companyNotePaths.get(companyId);
    return path ? (companyNotes.get(path) ?? null) : null;
  };

  const candidates: ShortlistCandidate[] = rows.map((j) => ({
    id: j.id,
    title: j.title,
    // A search's pool spans companies, so each role names its own; a
    // company's board names its one company above the pool instead.
    ...(scope.kind === "search" && j.company
      ? {
          company: {
            name: j.company.name,
            description: j.company.description,
            note: companyNote(j.company.id),
          },
        }
      : {}),
    enrichedSummary: j.enrichedSummary,
    rawContent: j.rawContent,
    ...toRoleAttrs(j),
    attributes: j.attributes,
    enrichedAttributes: j.enrichedAttributes,
    matchBucket: j.jobInteractions[0]?.matchBucket ?? null,
    matchScore: j.jobInteractions[0]?.matchScore ?? null,
    matchReason: j.jobInteractions[0]?.matchReason ?? null,
    jobNote: jobNoteByJobId.get(j.id) ?? null,
    priorDeferNote: j.jobInteractions[0]?.deferNote ?? null,
    unfinishedApplication:
      j.jobInteractions[0]?.status === JobInteractionStatus.APPLYING,
  }));

  // STANCE_WORDS's values are exactly the ShortlistStance vocabulary; the cast
  // lives here because entities may not import a sub-agent's types.
  const openBoard = boardRows.flatMap((r) => {
    const verdict = liveVerdict(r) ?? placedVerdict(r);
    return verdict
      ? [
          {
            title: r.job.title,
            stance: STANCE_WORDS[verdict] as ShortlistStance,
          },
        ]
      : [];
  });

  const common = {
    candidates,
    profile: (profile ?? "").trim() || "(no profile.md yet)",
    resume,
    pickCeiling: shortlistPickCeiling(scope),
    ...(args.extraContext ? { extraContext: args.extraContext } : {}),
    ...(openBoard.length > 0 ? { openBoard } : {}),
  };
  return {
    ok: true,
    input: company
      ? {
          scope: "company",
          companyName: company.name,
          companyDescription: company.description,
          companyNote: companyNote(company.id),
          ...common,
        }
      : { scope: "search", ...common },
  };
}
