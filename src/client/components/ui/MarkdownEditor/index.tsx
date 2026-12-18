"use client";

import { Suspense, lazy, useSyncExternalStore } from "react";
import styled, { css } from "styled-components";

import { fieldCss, fieldStatesCss } from "../Field";
import { MarkdownProse } from "../MarkdownProse";
import { proseStyles } from "../prose";

const Editor = lazy(() => import("./Editor"));

// `page` is a document you type straight onto — no box, the card is the paper.
// `field` is an answer box among other controls, so it wears the field chrome
// every other text input does.
type Variant = "page" | "field";

// The padding belongs to the editable itself, not to this box, so a click
// anywhere inside the border lands in the text.
const Surface = styled.div<{
  $variant: Variant;
  $minHeight: number;
  $editable: boolean;
}>`
  ${proseStyles}
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: ${({ $minHeight }) => $minHeight}px;
  border-radius: ${({ theme }) => theme.radius.md};

  ${({ $variant }) =>
    $variant === "field"
      ? css`
          ${fieldCss(":focus-within")}
          --editor-padding: ${({ theme }) => theme.space.md};
        `
      : css`
          /* The border a page shows while it's hovered or typed in sits
             outside the text column: the box is its padding wider than its
             slot on each side, so the words line up with whatever is above
             them whether the border is showing or not. */
          --editor-padding: ${({ theme }) => theme.space.md};
          margin: 0 calc(-1px - ${({ theme }) => theme.space.md});
          border: 1px solid transparent;
        `}

  /* A page is a field with nothing drawn at rest: the mouse brings up its
     border and the caret its focus ring, and it never takes the fill. */
  ${({ $variant, $editable }) =>
    $variant === "page" &&
    $editable &&
    css`
      ${fieldStatesCss(":focus-within")}
      /* With no hover to bring it up, the border is always there. */
      @media (hover: none) {
        border-color: ${({ theme }) => theme.colors.border};
      }
    `}
  font-size: 14px;
  /* iOS Safari zooms into a focused editable under 16px — the same reason
     globals.css sizes every form field up on a narrow viewport. */
  @media (max-width: ${({ theme }) => theme.breakpoints.narrow}) {
    font-size: 16px;
  }

  & > div {
    flex: 1;
    display: flex;
    flex-direction: column;
  }
  & > div > [contenteditable],
  & > div > [data-editor-fallback] {
    flex: 1;
    padding: var(--editor-padding);
    outline: none;
  }
  & > div > [contenteditable] {
    cursor: text;
  }

  /* An empty heading's name, in the heading's own size (extensions.ts). It
     takes no room, so the caret sits where the first letter will go. */
  [data-empty-label]::before {
    content: attr(data-empty-label);
    float: left;
    height: 0;
    color: ${({ theme }) => theme.colors.textSubtle};
    pointer-events: none;
  }

  /* Where a click would put the caret (hoverCaret.ts). */
  [data-hover-caret] {
    position: absolute;
    top: 0;
    left: 0;
    width: 2px;
    border-radius: 1px;
    background: ${({ theme }) => theme.colors.textSubtle};
    opacity: 0;
    pointer-events: none;
    transition: opacity ${({ theme }) => theme.motion.fast};
  }

  /* Drawn over the first line rather than in it, so it sits in the same place
     whether the editor has loaded yet or not. */
  & > [data-editor-placeholder] {
    position: absolute;
    padding: var(--editor-padding);
    color: ${({ theme }) => theme.colors.textSubtle};
    pointer-events: none;
  }

  /* Markdown the editor carries as source rather than drawing. */
  [data-raw-markdown] {
    font-family: ${({ theme }) => theme.font.mono};
    font-size: 0.9em;
    color: ${({ theme }) => theme.colors.textMuted};
  }
`;

const neverChanges = () => () => {};

// A markdown document edited as the formatted text it describes: headings,
// lists, bold and the rest show as themselves, typing markdown (`# `, `- `,
// `**bold**`) makes them, and selecting text offers them. What it holds and
// reports is always the markdown string — `value` in, `onChange` out — so a
// caller holds and stores plain markdown, the way it would from a textarea.
//
// `onBlur` is handed the current markdown because that's the moment callers
// save, and a closure over their own state can be a keystroke behind.
export function MarkdownEditor({
  value,
  onChange,
  onFocus,
  onBlur,
  label,
  placeholder = "",
  variant = "field",
  minHeight = 120,
  readOnly = false,
}: {
  value: string;
  onChange: (markdown: string) => void;
  onFocus?: () => void;
  onBlur?: (markdown: string) => void;
  // What this text is, for a screen reader: the editor has no label of its own.
  label: string;
  placeholder?: string;
  variant?: Variant;
  minHeight?: number;
  readOnly?: boolean;
}) {
  // The editor is browser-only. Until its chunk arrives (and on the server)
  // the same text is drawn read-only in its place, so the page doesn't jump.
  const inBrowser = useSyncExternalStore(
    neverChanges,
    () => true,
    () => false,
  );
  const asProse = value.trim() ? (
    <div>
      <div data-editor-fallback="">
        <MarkdownProse markdown={value} />
      </div>
    </div>
  ) : (
    <span data-editor-placeholder="">{placeholder}</span>
  );

  return (
    <Surface $variant={variant} $minHeight={minHeight} $editable={!readOnly}>
      {readOnly || !inBrowser ? (
        asProse
      ) : (
        <Suspense fallback={asProse}>
          <Editor
            value={value}
            placeholder={placeholder}
            label={label}
            onChange={onChange}
            onFocus={onFocus}
            onBlur={onBlur}
          />
        </Suspense>
      )}
    </Surface>
  );
}
