import {
  AttachmentRow,
  ChipClose,
  PendingChip,
  PendingName,
} from "./composerChipStyles";

import type { QueuedMessage } from "./storeTypes";

// Messages typed while Hank works, one chip each above the input, until the run
// takes them at its next step and they move into the chat. × pulls one back
// into the composer — nothing is lost, so it's a take-back rather than a delete
// — provided the run hasn't already taken it.
export function QueuedMessageChips({
  queuedMessages,
  unqueueMessage,
}: {
  queuedMessages: QueuedMessage[];
  unqueueMessage: (queueId: string) => Promise<void>;
}) {
  if (queuedMessages.length === 0) return null;
  return (
    <AttachmentRow>
      {queuedMessages.map((m) => (
        <PendingChip key={m.queueId} $status="uploaded" title={m.text}>
          ↳ <PendingName>{m.text}</PendingName>
          <ChipClose
            onClick={() => void unqueueMessage(m.queueId)}
            disabled={m.status === "sending"}
            aria-label="take this message back to edit it"
            title="Take it back to edit"
          >
            ×
          </ChipClose>
        </PendingChip>
      ))}
    </AttachmentRow>
  );
}
