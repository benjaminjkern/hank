// One row edit on the role search's shortlist board — see editBoard.ts.

import { SEARCH_SCOPE } from "@/shared/shortlistBoardScope";

import { editShortlistBoard } from "../../../shortlist-board/editBoard";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return await editShortlistBoard(req, SEARCH_SCOPE);
}
