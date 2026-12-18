"use client";

import { useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { useMemo, useState } from "react";
import styled, { css } from "styled-components";

import { tint } from "@/shared/theme";
import { normalizeUrlInput } from "@/shared/utils/url";

import { Button, IconButton } from "../Button";
import { TextInput } from "../Field";

import { RAW_BLOCK } from "./editorDocument";
import { headingLabel } from "./extensions";

import type { Editor } from "@tiptap/react";
import type { MouseEvent, ReactNode } from "react";

// The toolbar that floats over selected text: the same formatting the typing
// shortcuts make, for someone who'd rather click than remember `**`.

const Bar = styled.div`
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  background: ${({ theme }) => theme.colors.bgPanel};
  border: 1px solid ${({ theme }) => theme.colors.border};
  border-radius: 999px;
  box-shadow: ${({ theme }) => theme.shadow.md};
  white-space: nowrap;
`;

const Divider = styled.span`
  width: 1px;
  height: 16px;
  margin: 0 3px;
  background: ${({ theme }) => theme.colors.border};
`;

// On is a neutral fill, not the accent: on the application page the accent
// already means "you changed this".
const Tool = styled(IconButton)<{ $on: boolean }>`
  font-size: 13px;
  ${({ $on }) =>
    $on &&
    css`
      background: ${({ theme }) => tint(theme.colors.text, 13)};
      color: ${({ theme }) => theme.colors.text};
    `}
`;

const LinkInput = styled(TextInput)`
  width: 220px;
  padding: 4px 12px;
  font-size: 12px;
`;

function icon(path: ReactNode) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {path}
    </svg>
  );
}

const CODE_ICON = icon(
  <path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5" />,
);
const LINK_ICON = icon(
  <path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.2-2.2a2.6 2.6 0 0 0-3.7-3.7l-.7.7M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.3 9a2.6 2.6 0 0 0 3.7 3.7l.7-.7" />,
);
const BULLETS_ICON = icon(
  <path d="M6.5 4.5H14M6.5 8H14M6.5 11.5H14M2.6 4.5h.01M2.6 8h.01M2.6 11.5h.01" />,
);
const NUMBERS_ICON = icon(
  <path d="M7 4.5h7M7 11.5h7M2.4 3.6l1-.6v3.5M2.2 10.2c.3-.5 1.9-.6 1.9.3 0 .8-1.9 1.3-1.9 2.2h2" />,
);
const QUOTE_ICON = icon(<path d="M3 3.5v9M6.5 5.5H14M6.5 8H14M6.5 10.5h5" />);

// Text selected in prose; code and raw markdown take no formatting.
function hasFormattableSelection({ editor }: { editor: Editor }): boolean {
  return (
    editor.isEditable &&
    !editor.state.selection.empty &&
    !editor.isActive("codeBlock") &&
    !editor.isActive(RAW_BLOCK)
  );
}

// A click on a tool must not take the selection it's about to format. The link
// field is the one thing in the bar that needs real focus.
function keepSelection(event: MouseEvent) {
  if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
}

export function FormatBubble({ editor }: { editor: Editor }) {
  // The address being typed, or null when the bar is showing its tools.
  const [linkDraft, setLinkDraft] = useState<string | null>(null);

  const on = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current.isActive("bold"),
      italic: current.isActive("italic"),
      strike: current.isActive("strike"),
      code: current.isActive("code"),
      href: current.getAttributes("link").href as string | undefined,
      heading1: current.isActive("heading", { level: 1 }),
      heading2: current.isActive("heading", { level: 2 }),
      bulletList: current.isActive("bulletList"),
      orderedList: current.isActive("orderedList"),
      blockquote: current.isActive("blockquote"),
    }),
  });

  const floating = useMemo(
    () => ({
      placement: "top" as const,
      offset: 8,
      // Kept clear of the panel's edge when the selection is near it.
      shift: { padding: 8 },
      onHide: () => setLinkDraft(null),
    }),
    [],
  );

  function applyLink() {
    const address = (linkDraft ?? "").trim();
    const chain = editor.chain().focus().extendMarkRange("link");
    if (!address) chain.unsetLink().run();
    else {
      const href = /^(mailto|tel):/i.test(address)
        ? address
        : normalizeUrlInput(address);
      chain.setLink({ href }).run();
    }
    setLinkDraft(null);
  }

  return (
    <BubbleMenu
      editor={editor}
      shouldShow={hasFormattableSelection}
      options={floating}
      style={{ zIndex: 30 }}
    >
      <Bar onMouseDown={keepSelection}>
        {linkDraft === null ? (
          <>
            <Tool
              $on={on.bold}
              aria-label="Bold"
              aria-pressed={on.bold}
              title="Bold"
              onClick={() => editor.chain().focus().toggleBold().run()}
            >
              <b>B</b>
            </Tool>
            <Tool
              $on={on.italic}
              aria-label="Italic"
              aria-pressed={on.italic}
              title="Italic"
              onClick={() => editor.chain().focus().toggleItalic().run()}
            >
              <i>I</i>
            </Tool>
            <Tool
              $on={on.strike}
              aria-label="Strikethrough"
              aria-pressed={on.strike}
              title="Strikethrough"
              onClick={() => editor.chain().focus().toggleStrike().run()}
            >
              <s>S</s>
            </Tool>
            <Tool
              $on={on.code}
              aria-label="Code"
              aria-pressed={on.code}
              title="Code"
              onClick={() => editor.chain().focus().toggleCode().run()}
            >
              {CODE_ICON}
            </Tool>
            <Tool
              $on={!!on.href}
              aria-label="Link"
              aria-pressed={!!on.href}
              title="Link"
              onClick={() => setLinkDraft(on.href ?? "")}
            >
              {LINK_ICON}
            </Tool>
            <Divider />
            <Tool
              $on={on.heading1}
              aria-label={headingLabel(1)}
              aria-pressed={on.heading1}
              title={headingLabel(1)}
              onClick={() =>
                editor.chain().focus().toggleHeading({ level: 1 }).run()
              }
            >
              <b>H1</b>
            </Tool>
            <Tool
              $on={on.heading2}
              aria-label={headingLabel(2)}
              aria-pressed={on.heading2}
              title={headingLabel(2)}
              onClick={() =>
                editor.chain().focus().toggleHeading({ level: 2 }).run()
              }
            >
              <b>H2</b>
            </Tool>
            <Tool
              $on={on.bulletList}
              aria-label="Bulleted list"
              aria-pressed={on.bulletList}
              title="Bulleted list"
              onClick={() => editor.chain().focus().toggleBulletList().run()}
            >
              {BULLETS_ICON}
            </Tool>
            <Tool
              $on={on.orderedList}
              aria-label="Numbered list"
              aria-pressed={on.orderedList}
              title="Numbered list"
              onClick={() => editor.chain().focus().toggleOrderedList().run()}
            >
              {NUMBERS_ICON}
            </Tool>
            <Tool
              $on={on.blockquote}
              aria-label="Quote"
              aria-pressed={on.blockquote}
              title="Quote"
              onClick={() => editor.chain().focus().toggleBlockquote().run()}
            >
              {QUOTE_ICON}
            </Tool>
          </>
        ) : (
          <>
            <LinkInput
              autoFocus
              value={linkDraft}
              placeholder="Paste or type a link…"
              aria-label="Link address"
              onChange={(e) => setLinkDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyLink();
                }
                if (e.key === "Escape") {
                  setLinkDraft(null);
                  editor.commands.focus();
                }
              }}
            />
            <Button $variant="primary" $size="xs" onClick={applyLink}>
              {on.href && !linkDraft.trim() ? "Remove" : "Apply"}
            </Button>
          </>
        )}
      </Bar>
    </BubbleMenu>
  );
}
