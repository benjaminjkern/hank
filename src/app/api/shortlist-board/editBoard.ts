// One board-row edit from the panel, for either board — a company's
// (/api/companies/[id]/shortlist-board/edit) or the role search's
// (/api/job-search/board/edit). Persists the stance immediately (the board is
// DB truth — a refresh or second device sees it); the relay to Hank is derived
// at the user's NEXT chat message (appendUserMessage snapshots the rows whose
// mark differs from where they're drawn). Never wakes Hank.

import { z } from "zod";

import { prisma } from "@/server/db/prisma";
import {
  boardScopeWhere,
  onBoardWhere,
} from "@/server/entities/jobs/shortlistPool";
import { ProposedVerdict } from "@/server/generated/prisma/client";
import { rejectImpersonatedWrite } from "@/server/platform/admin/viewerScope";
import { getCurrentUser } from "@/server/platform/auth/currentUser";
import { runReconsiderJob } from "@/server/procedures/registry/reconsiderJob";
import { loadShortlistBoard } from "@/server/views/shortlistBoard";
import type { BoardScope } from "@/shared/shortlistBoardScope";

const BodySchema = z.object({
  jobId: z.string(),
  // One of three, always. There is no un-select: Defer already means "don't
  // close it, don't commit to it", and a fourth no-opinion value made
  // `userVerdict = null` mean both "I accept Hank's" and "I cleared this", so a
  // clear was indistinguishable from an acceptance and never reported.
  // A row this round's filtering closed takes the same three — marking it is
  // what un-closes it (at relay), so there is no separate revive verb.
  verdict: z.enum(["pick", "borderline", "pass"]),
  reason: z.string().optional(),
});

const VERDICT_FOR = {
  pick: ProposedVerdict.PICK,
  borderline: ProposedVerdict.BORDERLINE,
  pass: ProposedVerdict.PASS,
} as const;

export async function editShortlistBoard(
  req: Request,
  scope: BoardScope,
): Promise<Response> {
  const rejected = rejectImpersonatedWrite(req);
  if (rejected) return rejected;
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  const parsed = BodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "bad body" }, { status: 400 });
  }
  const { jobId, verdict, reason } = parsed.data;

  // Only while a proposal is on the table, and only for a role on THIS board.
  // A committed board is a record, not a working surface — the UI hides the
  // buttons, and this is the seam that makes that true rather than merely
  // displayed.
  const openRows = await prisma.jobInteraction.count({
    where: { userId: user.id, ...boardScopeWhere(scope), ...onBoardWhere() },
  });
  if (openRows === 0) {
    return Response.json(
      { error: "no shortlist proposal is open on this board" },
      { status: 409 },
    );
  }

  // runReconsiderJob handles every case uniformly: a row already on the board
  // takes the stance directly (staying in its current group until the user's
  // next message); a still-unread role is read first, then pulled in; a row this
  // round's filtering closed is un-closed first, then marked.
  const result = await runReconsiderJob({
    userId: user.id,
    jobId,
    verdict: VERDICT_FOR[verdict],
    reason: reason?.trim() || null,
    by: "user",
  });
  if (result.kind === "not_reconsiderable") {
    return Response.json(
      { error: "this role can't be marked from the board" },
      { status: 409 },
    );
  }

  const board = await loadShortlistBoard(user.id, scope);
  if (!board) return Response.json({ error: "not found" }, { status: 404 });
  return Response.json(board);
}
