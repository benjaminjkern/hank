// boardIdentifiesCompany, with the one piece of evidence it can't hold itself:
// what the board's own page is titled. Asked of the address first, because that
// costs nothing and settles most boards; the page is fetched only for a board
// whose address names no one.
//
// Everything that decides whether a learned board is a company's goes through
// here — the reader store before it saves a plan, and the hunt before it
// commits a board — so the two can't disagree about the same board.

import { fetchText } from "@/server/platform/scrape/ats/shared";
import { htmlToText } from "@/shared/utils/html";

import {
  boardIdentifiesCompany,
  type BoardIdentityCheck,
} from "./boardIdentity";
import { htmlHeaders } from "./runRecipe";

// A title is one line. Anything longer is a page that put something else there.
const MAX_TITLE_CHARS = 200;

export async function verifyBoardIdentity(args: {
  companyName: string;
  boardUrl: string;
  sampleJobUrls?: string[];
}): Promise<BoardIdentityCheck> {
  const byAddress = boardIdentifiesCompany(args);
  if (byAddress.ok) return byAddress;

  const pageTitle = await readPageTitle(args.boardUrl);
  return pageTitle ? boardIdentifiesCompany({ ...args, pageTitle }) : byAddress;
}

async function readPageTitle(url: string): Promise<string | null> {
  const page = await fetchText(url, { headers: htmlHeaders() });
  if (!page.ok) return null;
  return pageTitleOf(page.text);
}

export function pageTitleOf(html: string): string | null {
  const tag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = tag ? htmlToText(tag[1]).replace(/\s+/g, " ").trim() : "";
  return title ? title.slice(0, MAX_TITLE_CHARS) : null;
}
