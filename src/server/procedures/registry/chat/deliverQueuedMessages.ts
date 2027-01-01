// Messages the user sent while this run was going, written into the transcript
// the moment the run is between steps — so Hank reads them on his very next
// model call instead of after the whole run.
//
// The caller is the top of every Hank turn (runHankTurns): that's the only
// point where the run is between steps AND about to hand Hank the conversation.
// (Or runChat, when Hank is next and it's the next run that will get to him.)
// A deterministic procedure in mid-flight never takes them — the message is to
// Hank, and Hank isn't the one running — and a chain that would otherwise end
// with something still waiting runs a Hank step instead (runChat), which
// delivers it here.
//
// Each lands as its own user row, written through openUserTurn like any other
// message — so whatever panel marks went unrelayed in the meantime ride along
// with it — and announced on the stream right where it landed, so the client
// moves the bubble out of its queue and into the conversation at that point.

import type { StepArgs } from "@/server/contracts";
import { takeQueuedMessages } from "@/server/platform/agent/activeRuns";

import { openUserTurn } from "./openUserTurn";

export type DeliveredMessages = {
  // At least one message went in, so there's something new for Hank to answer.
  delivered: boolean;
  // The page the user was on when they sent the newest one — what "this one"
  // means from here on.
  panelPath?: string;
};

export async function deliverQueuedMessages(
  args: StepArgs,
): Promise<DeliveredMessages> {
  // A stopped run answers nothing more, so it takes nothing more: what's still
  // queued goes back to the user with the Stop.
  if (args.signal?.aborted) return { delivered: false };
  const messages = takeQueuedMessages(args.sessionId);
  let panelPath: string | undefined;
  // One row per message, in the order they were sent: the transcript orders by
  // write time, and each announcement has to follow its own row.
  /* eslint-disable no-await-in-loop */
  for (const m of messages) {
    await openUserTurn({
      userId: args.userId,
      sessionId: args.sessionId,
      runId: args.runId,
      userMessage: m.text,
      attachmentIds: [],
      messageId: m.messageId,
    });
    await args.say({
      type: "queued_message_delivered",
      queueId: m.queueId,
      messageId: m.messageId,
      text: m.text,
    });
    panelPath = m.panelPath ?? panelPath;
  }
  /* eslint-enable no-await-in-loop */
  return { delivered: messages.length > 0, panelPath };
}
