import { z } from "zod";

import {
  hasChatBeyondReplay,
  searchTerms,
  searchTranscript,
  type SaidMessage,
} from "@/server/agent/session";
import { Role } from "@/server/generated/prisma/client";
import { toolError } from "@/server/platform/agent/toolError";
import { formatEventStamp } from "@/shared/utils/localTime";
import { indent } from "@/shared/utils/text";

import type { ToolDef } from "../lib/types";

// search_chat_history — find what was said in the part of the chat Hank can no
// longer see. Read-only; the search itself is agent/session/searchTranscript.ts.
export const searchChatHistoryTool: ToolDef<{ query: string }> = {
  name: "search_chat_history",
  affectsViewedState: false,
  description:
    "Search what you and the user said earlier than the messages you can see: the older part of this conversation that's down to a recap, and any past ones. Returns the closest messages with their dates, each with what was said just before and after. Use it when they refer to something you can't see ('what did I say about comp?', 'the company we ruled out over travel'), or when an old decision matters and the recap doesn't settle it. It finds words, not meanings, so give the few distinctive ones likely to have been used (a name, 'management', 'relocation'), and if nothing fits, try once more with other words for the same thing. For where a role or company stands, or when something happened to it, read that role or company instead.",
  parser: z.object({
    query: z
      .string()
      .min(1)
      .max(200)
      .describe(
        "One to five distinctive words, any of which may match; messages with more of them come first. Different endings match on their own ('relocate' finds 'relocating'). Put an exact phrase in double quotes.",
      ),
  }),
  async handle({ query }, ctx) {
    const terms = searchTerms(query);
    if (terms.length === 0) {
      return toolError(
        "INVALID_INPUT",
        "the search had no words in it. Give one to five distinctive words.",
        "search_chat_history:empty_query:query",
      );
    }
    const scope = { userId: ctx.userId, sessionId: ctx.sessionId };
    const { matchCount, passages } = await searchTranscript({
      ...scope,
      terms,
    });
    if (matchCount === 0) {
      return {
        content: (await hasChatBeyondReplay(scope))
          ? `Nothing said earlier matches ${query}. If it may have been put another way, search once more with other words; otherwise tell the user you can't find it.`
          : "There's nothing earlier to search: everything you and the user have said is already in front of you.",
      };
    }
    const shown = passages.flat().filter((m) => m.isMatch).length;
    const head =
      shown < matchCount
        ? `${matchCount} messages match; these are the ${shown} closest. More distinctive words would narrow it.`
        : `${matchCount} message${matchCount === 1 ? "" : "s"} match${matchCount === 1 ? "es" : ""}.`;
    return {
      content: [
        `${head} Newest first. "»" marks a match; the lines around it are what was said just before and after.`,
        ...passages.map((p) => renderPassage(p, ctx.timeZone)),
      ].join("\n\n"),
    };
  },
};

function renderPassage(
  messages: SaidMessage[],
  timeZone: string | undefined,
): string {
  return [
    `${formatEventStamp(messages[0].saidAt, timeZone)}:`,
    ...messages.map(
      (m) =>
        `${m.isMatch ? "»" : " "} ${m.role === Role.USER ? "User" : "Hank (you)"}:\n${indent(m.text)}`,
    ),
  ].join("\n");
}
