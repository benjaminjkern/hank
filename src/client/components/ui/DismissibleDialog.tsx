"use client";

import { useEffect, type ReactNode } from "react";

import { DialogBackdrop, DialogCard } from "./Dialog";

// A dialog the user opened and can walk away from: Escape, or a click on the
// page behind it, closes it — on top of whatever Cancel / Close button the
// content brings. A dialog that blocks the app until it's answered (the key
// blocker, the terms gate) uses the Dialog parts directly instead.
export function DismissibleDialog({
  titleId,
  onClose,
  children,
}: {
  // The id of the DialogTitle inside, which names the dialog for a reader.
  titleId: string;
  onClose: () => void;
  children: ReactNode;
}) {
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
      aria-labelledby={titleId}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <DialogCard>{children}</DialogCard>
    </DialogBackdrop>
  );
}
