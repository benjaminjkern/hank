import styled, { css } from "styled-components";

import { jobStatusColor } from "@/shared/statusColors";
import { tint } from "@/shared/theme";

// One pill shape for every small label that classifies a thing. The color does
// double duty as text and, washed out, as the fill behind it.
const pillShape = css`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.45;
  white-space: nowrap;
`;

function pillColors(color: string) {
  return css`
    color: ${color};
    background: ${tint(color, 14)};
  `;
}

// A status, in its tone's color. Pass `$appliedAt` + `$now` for a job so an
// APPLIED pill climbs the aging colors as it goes unanswered.
export const StatusPill = styled.span<{
  $status: string;
  $appliedAt?: string | null;
  $now?: number;
}>`
  ${pillShape}
  ${({ theme, $status, $appliedAt, $now }) =>
    pillColors(jobStatusColor(theme, $status, $appliedAt, $now))}
`;

type PillTone = "accent" | "danger" | "success" | "neutral";

// A label that isn't a status: "required", a field type, a count.
export const Pill = styled.span<{ $tone?: PillTone }>`
  ${pillShape}
  ${({ theme, $tone = "neutral" }) =>
    $tone === "neutral"
      ? css`
          color: ${theme.colors.textMuted};
          background: ${theme.colors.bgMuted};
        `
      : pillColors(theme.colors[$tone])}
`;
