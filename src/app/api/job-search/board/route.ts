// The role search's shortlist board. 404 once the search is settled.

import { resolveViewedUser } from "@/server/platform/admin/viewerScope";
import { loadShortlistBoard } from "@/server/views/shortlistBoard";
import { SEARCH_SCOPE } from "@/shared/shortlistBoardScope";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { viewedUserId } = await resolveViewedUser(req);
  const board = await loadShortlistBoard(viewedUserId, SEARCH_SCOPE);
  if (!board) return Response.json({ error: "not found" }, { status: 404 });
  return Response.json(board);
}
