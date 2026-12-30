import { resolveViewedUser } from "@/server/platform/admin/viewerScope";
import { loadBackgroundRunStrip } from "@/server/views/backgroundRunStrip";

export const dynamic = "force-dynamic";

// What's running in the background, for the client to poll while something is.
// The same list /api/session carries.
export async function GET(req: Request) {
  const { viewedUserId } = await resolveViewedUser(req);
  return Response.json({
    backgroundRuns: await loadBackgroundRunStrip(viewedUserId),
  });
}
