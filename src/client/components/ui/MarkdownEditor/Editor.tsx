"use client";

import { Slice } from "@tiptap/pm/model";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  editorDocumentToMarkdown,
  markdownToEditorDocument,
} from "./editorDocument";
import { editorExtensions } from "./extensions";
import { FormatBubble } from "./FormatBubble";

import type { EditorProps as ViewProps } from "@tiptap/pm/view";

export type EditorProps = {
  value: string;
  placeholder: string;
  label: string;
  onChange: (markdown: string) => void;
  onFocus?: () => void;
  onBlur?: (markdown: string) => void;
};

// A value the editor was handed, as the document it became and the markdown
// that document is written back as. `written` can differ from `value` — the
// editor writes `-` bullets where the stored text had `*` — and that difference
// is not an edit. So while the document still writes as `written`, the editor
// reports `value`, byte for byte: looking at a document never changes it, and
// neither does typing a character and taking it back.
function load(value: string) {
  const document = markdownToEditorDocument(value);
  return { document, value, written: editorDocumentToMarkdown(document) };
}

// The editing half of MarkdownEditor, in its own chunk: everything that needs
// ProseMirror is imported from here down, so a page pays for it only once an
// editor is actually on screen.
export default function Editor({
  value,
  placeholder,
  label,
  onChange,
  onFocus,
  onBlur,
}: EditorProps) {
  const [initial] = useState(() => load(value));
  const loaded = useRef({ value: initial.value, written: initial.written });
  // The markdown last reported through onChange. A `value` equal to it is our
  // own edit coming back around, not new text to load.
  const reported = useRef(initial.value);

  // The editor is created once and outlives every render's closures, so what
  // it calls goes through a ref to whichever render is current.
  const latest = useRef({ onChange, onFocus, onBlur });
  useEffect(() => {
    latest.current = { onChange, onFocus, onBlur };
  });

  const editorProps = useMemo(
    (): ViewProps => ({
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label,
        "aria-placeholder": placeholder,
      },
      // Pasted plain text is read as markdown, so a draft copied out of
      // another tool arrives formatted rather than full of asterisks.
      clipboardTextParser: (text, _context, _plain, view) =>
        Slice.maxOpen(
          view.state.schema.nodeFromJSON(markdownToEditorDocument(text))
            .content,
        ),
    }),
    [label, placeholder],
  );

  const editor = useEditor({
    // On a Next.js page Tiptap otherwise hands back null for the first render,
    // so a server-rendered editor can't mismatch on hydration. This component
    // only ever mounts in the browser — MarkdownEditor draws the server's
    // version itself — so the editor exists from the first render.
    immediatelyRender: true,
    extensions: editorExtensions,
    content: initial.document,
    editorProps,
    onUpdate: ({ editor: current }) => {
      const written = editorDocumentToMarkdown(current.getJSON());
      const markdown =
        written === loaded.current.written ? loaded.current.value : written;
      reported.current = markdown;
      latest.current.onChange(markdown);
    },
    onFocus: () => latest.current.onFocus?.(),
    onBlur: () => latest.current.onBlur?.(reported.current),
  });

  // Text that arrives from outside — a redraft, a reload — replaces the
  // document. Our own edits echo back as `value` too, and those are skipped:
  // re-setting them would move the caret out from under the typing.
  useEffect(() => {
    if (value === reported.current) return;
    const next = load(value);
    loaded.current = { value: next.value, written: next.written };
    reported.current = value;
    editor.commands.setContent(next.document, { emitUpdate: false });
  }, [editor, value]);

  // The placeholder stands in for a document nobody has started: one empty
  // paragraph. An empty heading or list item is already something, and shows
  // its own label or bullet, so the placeholder steps aside for it.
  const untouched = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const { doc } = current.state;
      const only = doc.childCount === 1 ? doc.firstChild : null;
      return only?.type.name === "paragraph" && only.content.size === 0;
    },
  });

  return (
    <>
      {untouched && (
        <span data-editor-placeholder="" aria-hidden>
          {placeholder}
        </span>
      )}
      <EditorContent editor={editor} />
      <FormatBubble editor={editor} />
    </>
  );
}
