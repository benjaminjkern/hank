"use client";

import { useState, useTransition } from "react";
import styled from "styled-components";

import { Button } from "@/client/components/ui/Button";
import {
  DialogActions,
  DialogBody,
  DialogNote,
  DialogTitle,
} from "@/client/components/ui/Dialog";
import { DismissibleDialog } from "@/client/components/ui/DismissibleDialog";

import { deleteMyAccount } from "./actions";

// Deleting your own account: a button on the Settings page, and a dialog that
// spells out what goes before anything does. A success never comes back here —
// the action signs the user out and moves them to the sign-in page.

const Body = styled.p`
  margin: 0 0 ${({ theme }) => theme.space.md};
  font-size: 13px;
  line-height: 1.55;
  color: ${({ theme }) => theme.colors.textMuted};
`;

const REFUSALS = {
  not_found: "This account is already gone.",
  is_admin: "Admin accounts can't be deleted here.",
  run_active:
    "Hank is still working on something for you. Try again once he's done, or stop him first.",
};

export function DeleteAccount({
  isAdmin,
  inviteOnly,
}: {
  // deleteUserAccount refuses an admin, so an admin isn't offered the button.
  isAdmin: boolean;
  // Whether a new account here has to be let in, which makes starting over
  // cost more than a sign-in.
  inviteOnly: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (isAdmin) {
    return <Body>Admin accounts can&apos;t be deleted here.</Body>;
  }

  function close() {
    setConfirming(false);
    setProblem(null);
  }

  return (
    <>
      <Body>
        Removes your account and everything Hank has stored about you. This
        can&apos;t be undone.
      </Body>
      <Button
        type="button"
        $variant="danger"
        onClick={() => setConfirming(true)}
      >
        Delete account
      </Button>
      {confirming ? (
        <DismissibleDialog titleId="delete-account-title" onClose={close}>
          <DialogTitle id="delete-account-title">
            Delete your account?
          </DialogTitle>
          <DialogBody>
            This permanently removes your conversations with Hank, your profile,
            résumé and documents, and every company, role and application
            you&apos;ve tracked.
            {inviteOnly
              ? " If you sign in again later, you'll start over as a new account and wait for access again."
              : " If you sign in again later, you'll start over as a new account."}
          </DialogBody>
          <DialogActions>
            <Button
              type="button"
              $variant="danger"
              disabled={pending}
              onClick={() =>
                startTransition(async () => {
                  const refusal = await deleteMyAccount();
                  setProblem(REFUSALS[refusal.reason]);
                })
              }
            >
              {pending ? "Deleting…" : "Delete everything"}
            </Button>
            <Button
              type="button"
              $variant="ghost"
              disabled={pending}
              onClick={close}
            >
              Cancel
            </Button>
          </DialogActions>
          {problem ? <DialogNote $tone="danger">{problem}</DialogNote> : null}
        </DismissibleDialog>
      ) : null}
    </>
  );
}
