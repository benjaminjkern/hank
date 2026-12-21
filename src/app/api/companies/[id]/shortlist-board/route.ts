import { resolveViewedUser } from "@/server/platform/admin/viewerScope";
import { loadShortlistBoard } from "@/server/views/shortlistBoard";
import { companyScope } from "@/shared/shortlistBoardScope";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { viewedUserId } = await resolveViewedUser(req);
  const { id } = await params;
  const board = await loadShortlistBoard(viewedUserId, companyScope(id));
  if (!board) return Response.json({ error: "not found" }, { status: 404 });
  return Response.json(board);
}
