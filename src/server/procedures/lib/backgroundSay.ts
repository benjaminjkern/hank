// The `say` a procedure gets when it runs in the background. It narrates exactly
// as it would in a chat, and this decides what becomes of each line: a status
// line is what the run is doing now, prose goes in the note it leaves, and a
// panel move is dropped, because the user is somewhere else by then.
//
// A widget is an error rather than dropped: it's a question, and a run that asks
// one is waiting on an answer nobody will be shown.

import type { Say } from "@/server/contracts";
import type { BackgroundRunContext } from "@/server/platform/runs/backgroundRun";
import { stripFocusRefTokens } from "@/shared/focusRefToken";

export function backgroundSay(ctx: Pick<BackgroundRunContext, "setProgress">): {
  say: Say;
  // Everything said in prose so far, a paragraph each.
  saidText: () => string;
} {
  const paragraphs: string[] = [];
  return {
    saidText: () => paragraphs.join("\n\n"),
    say: async (event) => {
      switch (event.type) {
        case "pipeline_status":
          await ctx.setProgress(stripFocusRefTokens(event.text));
          return;
        case "text":
          paragraphs.push(event.text);
          return;
        case "ui":
        case "refresh_viewed_state":
          return;
        default:
          throw new Error(`background work can't put "${event.type}" in chat`);
      }
    },
  };
}
