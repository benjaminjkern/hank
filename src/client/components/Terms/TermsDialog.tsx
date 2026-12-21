"use client";

import { Button } from "@/client/components/ui/Button";
import {
  DialogActions,
  DialogBody,
  DialogTitle,
} from "@/client/components/ui/Dialog";
import { DismissibleDialog } from "@/client/components/ui/DismissibleDialog";

import { TermsPoints } from "./TermsPoints";

// The terms again, from the account menu, for anyone who wants to re-read what
// they agreed to.
export function TermsDialog({ onClose }: { onClose: () => void }) {
  return (
    <DismissibleDialog titleId="terms-dialog-title" onClose={onClose}>
      <DialogTitle id="terms-dialog-title">Terms</DialogTitle>
      <DialogBody>
        What everyone in the beta agrees to before they start:
      </DialogBody>
      <TermsPoints />
      <DialogActions>
        <Button type="button" onClick={onClose} autoFocus>
          Close
        </Button>
      </DialogActions>
    </DismissibleDialog>
  );
}
