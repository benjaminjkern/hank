"use client";

import { DialogBody, DialogTitle } from "@/client/components/ui/Dialog";
import { DismissibleDialog } from "@/client/components/ui/DismissibleDialog";

import { FeedbackForm } from "./FeedbackForm";

// Feedback on demand, from the top bar.
export function FeedbackDialog({ onClose }: { onClose: () => void }) {
  return (
    <DismissibleDialog titleId="feedback-dialog-title" onClose={onClose}>
      <DialogTitle id="feedback-dialog-title">Send feedback</DialogTitle>
      <DialogBody>
        What&apos;s working, what isn&apos;t, what you expected and didn&apos;t
        get. Rough notes are fine.
      </DialogBody>
      <FeedbackForm
        source="TOP_BAR"
        placeholder="Tell us what you think…"
        autoFocus
        onCancel={onClose}
      />
    </DismissibleDialog>
  );
}
