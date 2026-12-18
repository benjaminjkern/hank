"use client";

import { useState, useTransition } from "react";
import styled from "styled-components";

import { submitFeedbackAction } from "@/app/actions";
import { Button } from "@/client/components/ui/Button";
import { DialogActions, DialogNote } from "@/client/components/ui/Dialog";
import { TextArea } from "@/client/components/ui/Field";
import type { FeedbackSource } from "@/shared/generated/enums";

// The one way feedback is written, wherever it's asked for: a box, a Send
// button, and a thank-you in their place once it's gone.

const Form = styled.form`
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.space.sm};
`;

const Box = styled(TextArea)`
  min-height: 96px;
`;

const Thanks = styled.div`
  font-size: 13px;
  line-height: 1.55;
  color: ${({ theme }) => theme.colors.text};
`;

export function FeedbackForm({
  source,
  placeholder,
  autoFocus,
  onCancel,
}: {
  source: FeedbackSource;
  placeholder: string;
  autoFocus?: boolean;
  // Present where the form can be walked away from; adds the button for it.
  onCancel?: () => void;
}) {
  const [body, setBody] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  async function submit() {
    setError(null);
    const result = await submitFeedbackAction(body, source);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setSent(true);
  }

  if (sent) {
    return (
      <>
        <Thanks role="status">
          Thank you — that went straight to the person building Hank.
        </Thanks>
        {onCancel ? (
          <DialogActions>
            <Button type="button" onClick={onCancel}>
              Close
            </Button>
          </DialogActions>
        ) : null}
      </>
    );
  }

  return (
    <Form action={() => startTransition(() => void submit())}>
      <Box
        aria-label="Your feedback"
        placeholder={placeholder}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        disabled={pending}
        autoFocus={autoFocus}
      />
      {error ? <DialogNote $tone="danger">{error}</DialogNote> : null}
      <DialogActions>
        <Button
          type="submit"
          $variant="primary"
          disabled={pending || !body.trim()}
        >
          {pending ? "Sending…" : "Send"}
        </Button>
        {onCancel ? (
          <Button type="button" $variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </DialogActions>
    </Form>
  );
}
