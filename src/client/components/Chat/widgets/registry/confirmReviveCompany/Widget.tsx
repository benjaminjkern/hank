"use client";

import { useState } from "react";

import { useChatStore } from "@/client/chatStore";
import { Button } from "@/client/components/ui/Button";

import { ButtonRow, Meta } from "../../sharedStyles";
import {
  buildWidgetSubmissionMessage,
  type ConfirmReviveCompanyPayload,
} from "../../types";
import { WidgetShell } from "../../WidgetShell";

type Props = { payload: ConfirmReviveCompanyPayload };

export function ConfirmReviveCompanyWidget({ payload }: Props) {
  const send = useChatStore((s) => s.send);
  const [submitting, setSubmitting] = useState(false);

  async function answer(value: "yes" | "no") {
    if (submitting) return;
    setSubmitting(true);
    const label =
      value === "yes" ? "[Revive and continue]" : "[Leave it set aside]";
    try {
      await send(
        buildWidgetSubmissionMessage(
          {
            kind: "confirm_revive_company",
            companyId: payload.companyId,
            answer: value,
          },
          label,
          { companyName: payload.companyName ?? "" },
        ),
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <WidgetShell
      title={`Revive ${payload.companyName ?? "this company"}?`}
      footer={
        <ButtonRow>
          <Button onClick={() => answer("no")} disabled={submitting}>
            Not now
          </Button>
          <Button
            $variant="primary"
            onClick={() => answer("yes")}
            disabled={submitting}
          >
            Revive
          </Button>
        </ButtonRow>
      }
    >
      <Meta>{payload.reasoning}</Meta>
    </WidgetShell>
  );
}
