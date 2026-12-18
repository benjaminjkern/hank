"use client";

import { useEffect } from "react";

import {
  DialogBackdrop,
  DialogBody,
  DialogCard,
  DialogTitle,
} from "@/client/components/ui/Dialog";

import { FeedbackForm } from "./FeedbackForm";

// Feedback on demand, from the top bar. Dismissible every way a dialog should
// be: the Cancel button, Escape, or a click on the page behind it.
export function FeedbackDialog({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <DialogBackdrop
      role="dialog"
      aria-modal="true"
      aria-labelledby="feedback-dialog-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <DialogCard>
        <DialogTitle id="feedback-dialog-title">Send feedback</DialogTitle>
        <DialogBody>
          What&apos;s working, what isn&apos;t, what you expected and
          didn&apos;t get. Rough notes are fine.
        </DialogBody>
        <FeedbackForm
          source="TOP_BAR"
          placeholder="Tell me what you think…"
          autoFocus
          onCancel={onClose}
        />
      </DialogCard>
    </DialogBackdrop>
  );
}
