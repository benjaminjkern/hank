"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { acceptTermsAction, signOutAction } from "@/app/actions";
import { useChatStore } from "@/client/chatStore";
import { Button } from "@/client/components/ui/Button";
import {
  DialogActions,
  DialogBackdrop,
  DialogBody,
  DialogCard,
  DialogNote,
  DialogTitle,
} from "@/client/components/ui/Dialog";

import { TermsPoints } from "./TermsPoints";

// What a newly admitted account sees before anything else: the terms, and a
// real choice about them. Declining signs out; the next sign-in asks again.

export function TermsGate() {
  const router = useRouter();
  const setApiKeyBlocker = useChatStore((s) => s.setApiKeyBlocker);
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();

  async function agree() {
    setFailed(false);
    try {
      await acceptTermsAction();
    } catch {
      setFailed(true);
      return;
    }
    // The shell was rendered for an account without access; re-render it for
    // one with, so nothing downstream still believes the old answer.
    router.refresh();
    setApiKeyBlocker(null);
  }

  return (
    <DialogBackdrop
      role="dialog"
      aria-modal="true"
      aria-labelledby="terms-gate-title"
    >
      <DialogCard>
        <DialogTitle id="terms-gate-title">Before you start</DialogTitle>
        <DialogBody>
          You have access to Hank&apos;s private beta. Here&apos;s what
          you&apos;re agreeing to:
        </DialogBody>
        <TermsPoints />
        <DialogActions>
          <Button
            type="button"
            $variant="primary"
            disabled={pending}
            onClick={() => startTransition(() => void agree())}
          >
            {pending ? "One moment…" : "Agree and start"}
          </Button>
          <form action={signOutAction}>
            <Button type="submit" $variant="ghost" disabled={pending}>
              Decline and sign out
            </Button>
          </form>
        </DialogActions>
        {failed ? (
          <DialogNote $tone="danger">
            That didn&apos;t go through — try again.
          </DialogNote>
        ) : null}
      </DialogCard>
    </DialogBackdrop>
  );
}
