import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import styled from "styled-components";

import type { Segment } from "@/client/chatStore";
import { splitFocusRefTokens } from "@/shared/focusRefToken";
import type { FocusRefTokenPiece } from "@/shared/focusRefToken";
import { splitJobRefTokens } from "@/shared/jobRefToken";
import type { JobRefTokenPiece } from "@/shared/jobRefToken";
import { tint } from "@/shared/theme";

import { ExpandableError } from "./ExpandableError";
import { ExpandableToolChip } from "./ExpandableToolChip";
import { MarkdownText, UserText } from "./messageTextStyles";
import { FocusRefChip, JobRefChip } from "./RefChips";
import { UserMessageText } from "./UserMessageText";

// Pipeline status line — emitted by the deterministic procedures for things
// like "Running shortlist over 15 jobs". Distinct from regular agent text: a
// quiet accent wash, so it reads as a note about the work rather than something
// Hank said. The LLM sees these rendered to plain text on replay
// (loadSessionMessages converts the pipeline_status block into a non-assistant
// provenance note).
//
// A line names the work in hand until something follows it, so its marker says
// which: a spinning ring while it's the last thing a live run has said, a check
// once anything comes after it or the run ends. Both markers share one box, so
// the line doesn't shift when it settles.
const StatusLine = styled.div<{ $running: boolean }>`
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 2px 0;
  padding: 6px 12px;
  font-size: 12px;
  line-height: 1.45;
  color: ${({ theme }) => theme.colors.textMuted};
  background: ${({ theme }) => tint(theme.colors.accent, 9)};
  border-radius: ${({ theme }) => theme.radius.md};
  width: fit-content;
  max-width: 100%;

  &::before {
    flex-shrink: 0;
    box-sizing: border-box;
    width: 10px;
    height: 10px;
    ${({ $running, theme }) =>
      $running
        ? `
    content: "";
    border: 1.5px solid ${tint(theme.colors.accent, 30)};
    border-top-color: ${theme.colors.accent};
    border-radius: 50%;
    animation: statusLineSpin 0.8s linear infinite;
  `
        : `
    content: "✓";
    font-size: 11px;
    font-weight: 700;
    line-height: 10px;
    text-align: center;
    color: ${theme.colors.accent};
  `}
  }
  @keyframes statusLineSpin {
    to {
      transform: rotate(360deg);
    }
  }
  /* Still reads as running when it holds still: a ring, not a check. */
  @media (prefers-reduced-motion: reduce) {
    &::before {
      animation: none;
    }
  }
`;

export function SegmentView({
  segment,
  role,
  running = false,
}: {
  segment: Segment;
  role: "user" | "assistant";
  // This segment is the last thing a live run has said. Only a status line
  // shows it.
  running?: boolean;
}) {
  if (segment.kind === "tool") {
    return <ExpandableToolChip segment={segment} role={role} />;
  }
  if (segment.kind === "job-ref") {
    return <JobRefChip jobId={segment.jobId} label={segment.label} />;
  }
  if (segment.kind === "status") {
    // Status lines may carry inline <focus-ref/> tokens (emitted by the show_*
    // tools / focus-change seams) that split out into clickable chips at render.
    const parts = splitFocusRefTokens(segment.text);
    return (
      <StatusLine $running={running} aria-busy={running}>
        {parts.map((p, i) =>
          p.kind === "focus-ref" ? (
            <FocusRefChip
              key={i}
              {...(p.refKind === "discovery"
                ? { refKind: p.refKind }
                : { refKind: p.refKind, id: p.id })}
              label={p.label}
            />
          ) : (
            p.text
          ),
        )}
      </StatusLine>
    );
  }
  if (segment.kind === "error") {
    return <ExpandableError segment={segment} />;
  }
  if (segment.kind === "widget") {
    // Pipeline widgets render via PipelineWidgetSlot above the composer.
    // Inline rendering is intentionally empty so the message bubble doesn't
    // double-render the widget below the chip. The sticky-bar widget reads
    // the latest WidgetSegment out of message history.
    return null;
  }
  // segment.kind === "text" — may carry inline chips from either token
  // vocabulary: <job-ref/> (a role) and <focus-ref/> (a destination, which the
  // deterministic layer also emits on this channel when the line is prose rather
  // than a status ping). Split on focus-refs first, then run each remaining text
  // run through the job-ref splitter, so one flat list covers both. User text
  // renders with the composer's formatting (UserMessageText) around the chips;
  // assistant text runs each text piece through ReactMarkdown.
  const pieces = splitFocusRefTokens(segment.text).flatMap(
    (p, i): InlinePiece[] =>
      p.kind === "text"
        ? splitJobRefTokens(p.text).map((q, j) => ({ ...q, key: `${i}.${j}` }))
        : [{ ...p, key: `${i}` }],
  );
  const chipFor = (p: Exclude<InlinePiece, { kind: "text" }>) =>
    p.kind === "job-ref" ? (
      <JobRefChip key={p.key} jobId={p.jobId} label={p.label} />
    ) : (
      <FocusRefChip
        key={p.key}
        {...(p.refKind === "discovery"
          ? { refKind: p.refKind }
          : { refKind: p.refKind, id: p.id })}
        label={p.label}
      />
    );
  if (role === "user") {
    return (
      <UserText>
        {pieces.map((p) =>
          p.kind === "text" ? (
            <UserMessageText key={p.key} text={p.text} />
          ) : (
            chipFor(p)
          ),
        )}
      </UserText>
    );
  }
  return (
    <MarkdownText>
      {pieces.map((p) =>
        p.kind === "text" ? (
          <ReactMarkdown key={p.key} remarkPlugins={[remarkGfm]}>
            {p.text}
          </ReactMarkdown>
        ) : (
          chipFor(p)
        ),
      )}
    </MarkdownText>
  );
}

// A rendered run of one text segment: the two inline-chip vocabularies plus the
// plain text between them, keyed once so a nested split still yields one flat
// list. See the composition in the text branch above.
type InlinePiece = (FocusRefTokenPiece | JobRefTokenPiece) & { key: string };
