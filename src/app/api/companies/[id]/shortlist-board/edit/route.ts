// One row edit on a company's shortlist board — see editBoard.ts.

import { companyScope } from "@/shared/shortlistBoardScope";

import { editShortlistBoard } from "../../../../shortlist-board/editBoard";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return await editShortlistBoard(req, companyScope(id));
}
