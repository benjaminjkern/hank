import styled from "styled-components";

import { toneColor } from "@/shared/statusColors";
import { tint } from "@/shared/theme";

import { Caret } from "../shared/Caret";

import { BUCKET_META, BUCKET_TONE, type Bucket } from "./buckets";

import type { ReactNode } from "react";

// One bucket: collapsible header on top, content below. Hierarchy comes
// from typography (larger title, muted count) + a small tone-colored dot
// before the title — the dot carries the section's identity without the
// "Trello column" feel of a full-bleed stripe. The whole header is a button;
// hover tints with the tone color so the urgent section reads as urgent on
// touch. `title` attribute carries the bucket hint as a hover tooltip.
const BucketSection = styled.section`
  margin-bottom: ${({ theme }) => theme.space.xl};
`;

const BucketHeader = styled.button<{ $tone: Bucket }>`
  // Width = container + 24px, shifted left by 12px, so the box hangs 12px past
  // the cards on each side. width:100% with negative right margin alone is
  // asymmetric — margin-right doesn't move the right edge when width is fixed.
  width: calc(100% + ${({ theme }) => theme.space.md} * 2);
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.sm};
  padding: ${({ theme }) => `${theme.space.sm} ${theme.space.md}`};
  margin: 0 -${({ theme }) => theme.space.md} ${({ theme }) => theme.space.sm};
  border: none;
  background: transparent;
  border-radius: ${({ theme }) => theme.radius.md};
  cursor: pointer;
  text-align: left;
  font: inherit;
  color: inherit;
  transition: background-color ${({ theme }) => theme.motion.fast};

  /* A wash of the bucket's own tone, so hovering a section hints at what
     its pills are about to be colored. */
  &:hover {
    background: ${({ theme, $tone }) =>
      tint(toneColor(theme, BUCKET_TONE[$tone]), 10)};
  }
`;

const BucketDot = styled.span<{ $tone: Bucket }>`
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: ${({ theme, $tone }) => toneColor(theme, BUCKET_TONE[$tone])};
  box-shadow: 0 0 0 4px
    ${({ theme, $tone }) => tint(toneColor(theme, BUCKET_TONE[$tone]), 18)};
  margin: 0 4px;
  flex-shrink: 0;
`;

const BucketCount = styled.span`
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: ${({ theme }) => theme.colors.textMuted};
  margin-left: auto;
`;

const BucketTitle = styled.h3`
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: ${({ theme }) => theme.colors.text};
  margin: 0;
`;

// `children` renders only while the bucket is open. The count hides at zero
// (only the always-shown Now bucket can be empty).
export function DashboardBucket({
  bucket,
  count,
  open,
  onToggle,
  children,
}: {
  bucket: Bucket;
  count: number;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <BucketSection>
      <BucketHeader
        $tone={bucket}
        onClick={onToggle}
        type="button"
        title={BUCKET_META[bucket].hint}
      >
        <Caret open={open} />
        <BucketDot $tone={bucket} />
        <BucketTitle>{BUCKET_META[bucket].label}</BucketTitle>
        {count > 0 && <BucketCount>{count}</BucketCount>}
      </BucketHeader>
      {open && children}
    </BucketSection>
  );
}
