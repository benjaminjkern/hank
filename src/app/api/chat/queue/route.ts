// A message the user sends while Hank is still working on their last one.
//
// POST hands it to the session's live run, which writes it into the transcript
// the next time it's between steps — before Hank's next model call, or when the
// run would otherwise end — so he reads it mid-task instead of after. When
// there's no run to take it, the answer says so and the client sends it as an
// ordinary message.
//
// DELETE takes one back before the run gets to it (the client's "edit").

import { z } from "zod";

import { getOrCreateActiveSession } from "@/server/agent/session";
import { rejectImpersonatedWrite } from "@/server/platform/admin/viewerScope";
import {
  queueMessageForActiveRun,
  withdrawQueuedMessage,
} from "@/server/platform/agent/activeRuns";
import { getCurrentUser } from "@/server/platform/auth/currentUser";

const Body = z.object({
  queueId: z.string().min(1).max(64),
  message: z.string().trim().min(1).max(20_000),
  panelPath: z.string().max(512).optional(),
});

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const blocked = rejectImpersonatedWrite(req);
  if (blocked) return blocked;
  const user = await getCurrentUser();
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return new Response("invalid body", { status: 400 });
  }
  const session = await getOrCreateActiveSession(user.id);
  const queued = queueMessageForActiveRun(session.id, user.id, {
    queueId: parsed.data.queueId,
    text: parsed.data.message,
    panelPath: parsed.data.panelPath,
  });
  return Response.json(
    queued ? { queued: true, messageId: queued.messageId } : { queued: false },
  );
}

export async function DELETE(req: Request) {
  const blocked = rejectImpersonatedWrite(req);
  if (blocked) return blocked;
  const user = await getCurrentUser();
  const messageId = new URL(req.url).searchParams.get("messageId");
  if (!messageId) return new Response("missing messageId", { status: 400 });
  const session = await getOrCreateActiveSession(user.id);
  return Response.json({
    withdrawn: withdrawQueuedMessage(session.id, user.id, messageId),
  });
}
