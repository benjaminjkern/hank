import { memo, useMemo } from "react";
import styled from "styled-components";

import type { MessageView } from "@/client/chatStore";
import { tint } from "@/shared/theme";
import { timeOrDateTime } from "@/shared/utils/date";

import {
  WidgetResponseCard,
  tryParseWidgetResponse,
} from "../widgets/WidgetResponseCard";

import { SegmentView } from "./SegmentView";

// One message as the list lays it out: the bubble (or widget-answer card) and
// its timestamp. The row hugs the speaker's edge and is the hover target.
const MessageRow = styled.div<{ $role: "user" | "assistant" }>`
  position: relative;
  align-self: ${({ $role }) => ($role === "user" ? "flex-end" : "flex-start")};
  display: flex;
  flex-direction: column;
`;

// Hangs in the gap below the message, so revealing it never moves the list.
const Stamp = styled.time<{ $role: "user" | "assistant" }>`
  position: absolute;
  top: 100%;
  ${({ $role, theme }) =>
    $role === "user" ? `right: ${theme.space.sm};` : `left: ${theme.space.sm};`}
  padding-top: 2px;
  font-size: 11px;
  line-height: 1.2;
  white-space: nowrap;
  color: ${({ theme }) => theme.colors.textSubtle};
  opacity: 0;
  pointer-events: none;
  transition: opacity ${({ theme }) => theme.motion.base};

  ${MessageRow}:hover & {
    opacity: 1;
  }
`;

const Bubble = styled.div<{ $role: "user" | "assistant" }>`
  max-width: 720px;
  padding: ${({ theme }) => `${theme.space.md} ${theme.space.lg}`};
  /* The user's side is a wash of the accent, so the two voices differ by color
     and not only by which edge they hug. */
  background: ${({ $role, theme }) =>
    $role === "user" ? tint(theme.colors.accent, 16) : theme.colors.bgPanel};
  border: 1px solid
    ${({ $role, theme }) =>
      $role === "user" ? tint(theme.colors.accent, 28) : theme.colors.border};
  border-radius: ${({ theme }) => theme.radius.lg};
  /* One tight corner on the speaker's side — the bubble's tail. */
  ${({ $role, theme }) =>
    $role === "user"
      ? `border-bottom-right-radius: ${theme.radius.sm};`
      : `border-bottom-left-radius: ${theme.radius.sm};
         box-shadow: ${theme.shadow.sm};`}
  word-wrap: break-word;
  font-size: 14px;
  line-height: 1.55;
  color: ${({ theme }) => theme.colors.text};
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.space.sm};
`;

const BubbleAttachments = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${({ theme }) => theme.space.xs};
`;

const BubbleAttachment = styled.span`
  display: inline-flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.xs};
  padding: 3px 10px;
  border-radius: 999px;
  background: ${({ theme }) => tint(theme.colors.text, 8)};
  color: ${({ theme }) => theme.colors.textMuted};
  font-size: 12px;
`;

// Small inline pill rendered under a cut-off assistant message (Stop press,
// dropped connection, or mid-stream error — the stoppedByUser flag covers all
// three). Neutral/muted tone — the partial is saved and Hank can continue.
const StoppedPill = styled.div`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: ${({ theme }) => theme.space.xs};
  padding: 3px 10px;
  font-size: 11px;
  color: ${({ theme }) => theme.colors.textSubtle};
  background: ${({ theme }) => theme.colors.bgMuted};
  border: 1px solid ${({ theme }) => theme.colors.border};
  border-radius: 999px;
  width: fit-content;
`;

// Three dots bouncing in sequence: the reply has started but nothing has
// streamed yet.
const TypingDots = styled.span`
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;

  span {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: ${({ theme }) => theme.colors.textSubtle};
    animation: typingDot 1.1s ease-in-out infinite;
  }
  span:nth-child(2) {
    animation-delay: 0.15s;
  }
  span:nth-child(3) {
    animation-delay: 0.3s;
  }
  @keyframes typingDot {
    0%,
    60%,
    100% {
      transform: translateY(0);
      opacity: 0.45;
    }
    30% {
      transform: translateY(-5px);
      opacity: 1;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    span {
      animation: none;
    }
  }
`;

// Memoized so that re-renders of ChatPanel triggered by typing in the
// composer, or by the scroll-button visibility toggle, don't re-render every
// bubble in the list (which would re-parse every assistant ReactMarkdown
// block). The `message` prop is referentially stable from zustand, so the
// shallow compare is a no-op except for the actually-changed bubble during
// streaming. `streamingPlaceholder` and `runTail` are false for all but the last
// bubble, so streaming flips don't ripple through earlier messages either.
export const MessageBubble = memo(function MessageBubble({
  message,
  streamingPlaceholder,
  runTail,
}: {
  message: MessageView;
  streamingPlaceholder: boolean;
  // The last bubble while a run is going — streamed live or draining on the
  // server — so its last segment is what the run is doing right now.
  runTail: boolean;
}) {
  // A single-text-segment user message may be a widget submission (the
  // <!--widget-response:…--> marker), which renders as a standalone card
  // replacing the bubble, so the raw marker never paints.
  const singleUserText = useMemo(
    () =>
      message.role === "user" &&
      message.segments.length === 1 &&
      message.segments[0].kind === "text"
        ? message.segments[0].text
        : null,
    [message.role, message.segments],
  );
  const widgetResponseParsed = useMemo(
    () => (singleUserText ? tryParseWidgetResponse(singleUserText) : null),
    [singleUserText],
  );

  // Skip rendering bubbles whose only content is widget segments — widgets
  // render via PipelineWidgetSlot above the composer, not inline. Without this, the bubble shows up as an empty
  // box on refresh. The segment is still in `message.segments` (so
  // PipelineWidgetSlot can find it); we just don't paint the chat row.
  const isWidgetOnly =
    message.role === "assistant" &&
    message.segments.length > 0 &&
    message.segments.every((s) => s.kind === "widget");
  if (isWidgetOnly) {
    return null;
  }

  // Skip a finished assistant turn with nothing renderable — no segments, or only
  // empty/whitespace text — which would otherwise paint a blank bubble that
  // survives a refresh (the Snowflake report). Guarded so a still-streaming turn
  // (shows "…") and a stopped-by-user turn (shows the pill) still render.
  const isEmptyAssistant =
    message.role === "assistant" &&
    !streamingPlaceholder &&
    !message.stoppedByUser &&
    (!message.attachments || message.attachments.length === 0) &&
    message.segments.every(
      (s) => s.kind === "text" && s.text.trim().length === 0,
    );
  if (isEmptyAssistant) {
    return null;
  }

  return (
    <MessageRow $role={message.role}>
      {widgetResponseParsed ? (
        <WidgetResponseCard parsed={widgetResponseParsed} />
      ) : (
        <MessageBody
          message={message}
          streamingPlaceholder={streamingPlaceholder}
          runTail={runTail}
        />
      )}
      {/* An optimistic row has no time until the server has written it. */}
      {message.createdAt && (
        <Stamp $role={message.role} dateTime={message.createdAt}>
          {timeOrDateTime(message.createdAt)}
        </Stamp>
      )}
    </MessageRow>
  );
});

function MessageBody({
  message,
  streamingPlaceholder,
  runTail,
}: {
  message: MessageView;
  streamingPlaceholder: boolean;
  runTail: boolean;
}) {
  return (
    <Bubble $role={message.role}>
      {message.attachments && message.attachments.length > 0 && (
        <BubbleAttachments>
          {message.attachments.map((a) => (
            <BubbleAttachment key={a.attachmentId}>
              📎 {a.fileName}
            </BubbleAttachment>
          ))}
        </BubbleAttachments>
      )}
      {message.panelEdits && message.panelEdits.length > 0 && (
        <BubbleAttachments>
          {message.panelEdits.map((e, i) => (
            <BubbleAttachment key={i}>
              ☰ {e.title}
              {e.verdict ? ` → ${e.verdict.toLowerCase()}` : ""}
            </BubbleAttachment>
          ))}
        </BubbleAttachments>
      )}
      {message.segments.length === 0 &&
        message.role === "assistant" &&
        streamingPlaceholder && (
          <TypingDots role="status" aria-label="Hank is replying">
            <span />
            <span />
            <span />
          </TypingDots>
        )}
      {message.segments.map((seg, i) => (
        <SegmentView
          key={i}
          segment={seg}
          role={message.role}
          running={runTail && i === message.segments.length - 1}
        />
      ))}
      {message.role === "assistant" && message.stoppedByUser && (
        // Cause-neutral: the stoppedByUser flag is set for a Stop press, a
        // dropped connection, and a genuine mid-stream error alike — all cut the
        // reply off and save the partial. "Interrupted" reads true for all three.
        <StoppedPill>Response interrupted</StoppedPill>
      )}
    </Bubble>
  );
}
