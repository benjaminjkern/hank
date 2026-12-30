import { notFound } from "next/navigation";

import { getOrCreateActiveSession } from "@/server/agent/session";
import { prisma } from "@/server/db/prisma";
import { resolveViewedUser } from "@/server/platform/admin/viewerScope";
import { getActiveRun } from "@/server/platform/agent/activeRuns";
import {
  isServerKeyBudgetSpent,
  loadServerKeyBudget,
} from "@/server/platform/runs/serverKeyBudget";
import { loadBackgroundRunStrip } from "@/server/views/backgroundRunStrip";
import { loadChatTranscriptPage } from "@/server/views/chatTranscript";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { viewedUserId, impersonating } = await resolveViewedUser(req);
  const session = impersonating
    ? await prisma.chatSession.findUnique({
        where: { id: impersonating.sessionId },
        select: { id: true },
      })
    : await getOrCreateActiveSession(viewedUserId);
  if (!session) notFound();

  const url = new URL(req.url);
  // Read before the messages: a run missing from this list has left its note, so
  // the messages read after it include that note.
  const backgroundRuns = await loadBackgroundRunStrip(viewedUserId);
  const { messages, hasMore, isPaging } = await loadChatTranscriptPage(
    session.id,
    {
      before: url.searchParams.get("before"),
      limit: url.searchParams.get("limit"),
    },
  );

  if (isPaging) {
    return Response.json({ messages, hasMore });
  }

  return Response.json({
    sessionId: session.id,
    // Whether this account's free usage has run out. Reported here, on the
    // refetch every turn ends with, because the run that spends the last of it
    // finishes normally — nothing in its stream says the next one is refused.
    // An admin looking at someone else's session isn't the one being gated.
    budgetSpent:
      !impersonating &&
      isServerKeyBudgetSpent(await loadServerKeyBudget(viewedUserId)),
    // True when a runUserMessage is in flight for this session right now —
    // including a run the server is still DRAINING after the client's SSE
    // stream dropped (the chat route deliberately finishes work for a gone
    // client; see /api/chat). The client uses this to show a "Hank is still
    // working" notice and poll until the run completes, instead of silently
    // rendering the partial persisted turn as if Hank were done. In-memory
    // registry, same process as the ALREADY_STREAMING guard — consistent by
    // construction.
    runActive: getActiveRun(session.id) !== null,
    // What's running behind the chat, separate from a run in it: none of these
    // holds the session, and the composer stays free.
    backgroundRuns,
    messages,
    hasMore,
  });
}
