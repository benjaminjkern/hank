// The role search as a background run: what starts and restarts it, and what the
// chat is told when it ends, however it ends.

import { statusEvent } from "@/server/contracts";
import type { BackgroundKind } from "@/server/platform/runs/backgroundRun";
import { backgroundSay } from "@/server/procedures/lib/backgroundSay";
import { formatFocusRefToken } from "@/shared/focusRefToken";

import { runJobSearch } from "./index";

export const jobSearchBackgroundKind: BackgroundKind<{
  jobSearchId: string;
  direction: string;
}> = {
  run: async (input, ctx) => {
    const { say, saidText } = backgroundSay(ctx);
    const { hasBoard } = await runJobSearch({ ...ctx, ...input, say });
    const chip = formatFocusRefToken("job_search", null, "Your role search");
    ctx.setNote([
      { type: "text", text: saidText() },
      ...(hasBoard ? [statusEvent(`Here's the board: ${chip}`)] : []),
    ]);
  },
  describeEnd: (end) => {
    switch (end.why) {
      case "stopped":
        return [
          statusEvent(
            "Stopped your role search. The roles it had saved are kept for the next one.",
          ),
        ];
      case "out_of_usage":
        return [
          {
            type: "text",
            text: "That's the end of your free trial, so your role search stopped before it was done. Everything it had saved is still here to look through.",
          },
        ];
      case "failed":
        return [
          {
            type: "text",
            text: "Your role search ran into a problem and didn't finish. The roles it had saved are kept, so ask me to search again and I'll pick up from there.",
          },
          { type: "run_error", detail: end.detail },
        ];
    }
  },
};
