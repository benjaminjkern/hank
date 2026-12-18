"use client";

import { useState } from "react";

import { useChatStore } from "@/client/chatStore";
import { Button } from "@/client/components/ui/Button";

import { ButtonRow, Meta } from "../../sharedStyles";
import {
  buildWidgetSubmissionMessage,
  type ConfirmApplicationSubmitPayload,
} from "../../types";
import { WidgetShell } from "../../WidgetShell";

type Props = { payload: ConfirmApplicationSubmitPayload };

export function ConfirmApplicationSubmitWidget({ payload }: Props) {
  const send = useChatStore((s) => s.send);
  const [submitting, setSubmitting] = useState(false);

  async function confirm() {
    if (submitting) return;
    setSubmitting(true);
    const label = "[I submitted ✓]";
    try {
      await send(
        buildWidgetSubmissionMessage(
          { kind: "confirm_application_submit", jobId: payload.jobId },
          label,
          {
            jobTitle: payload.jobTitle ?? null,
            companyName: payload.companyName ?? null,
          },
        ),
      );
    } finally {
      setSubmitting(false);
    }
  }

  const subject = [payload.jobTitle, payload.companyName]
    .filter(Boolean)
    .join(" @ ");
  return (
    <WidgetShell
      title="Did you submit?"
      footer={
        <ButtonRow>
          <Button $variant="primary" onClick={confirm} disabled={submitting}>
            I submitted ✓
          </Button>
        </ButtonRow>
      }
    >
      <Meta>
        {subject
          ? `Tap once you've submitted your application to ${subject}.`
          : "Tap once you've submitted your application."}
      </Meta>
    </WidgetShell>
  );
}
