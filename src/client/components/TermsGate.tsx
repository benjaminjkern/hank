"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import styled from "styled-components";

import { acceptTermsAction } from "@/app/actions";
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
import { TERMS_POINTS } from "@/shared/terms";

// What a newly admitted account sees before anything else: the terms, and the
// one button that agrees to them.

const Points = styled.ul`
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.space.md};
`;

const Point = styled.li`
  position: relative;
  padding-left: ${({ theme }) => theme.space.lg};
  font-size: 13px;
  line-height: 1.55;
  color: ${({ theme }) => theme.colors.text};

  &::before {
    content: "";
    position: absolute;
    left: 2px;
    top: 0.62em;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: ${({ theme }) => theme.colors.accent};
  }
`;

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
        <DialogTitle id="terms-gate-title">You&apos;re in</DialogTitle>
        <DialogBody>
          Hank is in private beta. Before you start, here&apos;s what that
          means:
        </DialogBody>
        <Points>
          {TERMS_POINTS.map((point) => (
            <Point key={point}>{point}</Point>
          ))}
        </Points>
        <DialogActions>
          <Button
            type="button"
            $variant="primary"
            disabled={pending}
            onClick={() => startTransition(() => void agree())}
          >
            {pending ? "One moment…" : "I agree"}
          </Button>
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
