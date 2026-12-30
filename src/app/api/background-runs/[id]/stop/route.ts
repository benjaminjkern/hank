import { rejectImpersonatedWrite } from "@/server/platform/admin/viewerScope";
import { getCurrentUser } from "@/server/platform/auth/currentUser";
import { stopBackgroundRun } from "@/server/procedures/lib/backgroundRuns";

export const dynamic = "force-dynamic";

// The strip's Stop button. Resolves once the run is settled and, unless Hank is
// mid-reply, its note is in the chat. `stopped: false` means it had already
// ended (or isn't this user's).
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const blocked = rejectImpersonatedWrite(req);
  if (blocked) return blocked;
  const user = await getCurrentUser();
  const { id } = await params;
  const stopped = await stopBackgroundRun(user.id, id);
  return Response.json({ stopped: stopped !== null });
}
