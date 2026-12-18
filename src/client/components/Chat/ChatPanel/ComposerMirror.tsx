import { useEffect, useLayoutEffect, useMemo, useRef } from "react";

import { parseComposerMarkdown } from "./composerMarkdown";
import { Mirror } from "./inputBarStyles";

import type { ComposerMarkdownSegment } from "./composerMarkdown";
import type { CSSProperties, ReactNode, RefObject } from "react";

// Formatting while you type: the textarea above this keeps the caret, the
// selection and the spellcheck but draws no text of its own; this copy, laid
// out identically underneath, draws the words with their formatting. It
// scrolls with the textarea, so it shows the same lines.
export function ComposerMirror({
  text,
  inputRef,
  style,
  composing,
  disabled,
}: {
  text: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  style: CSSProperties;
  composing: boolean;
  disabled: boolean;
}) {
  const mirrorRef = useRef<HTMLDivElement>(null);

  // A textarea gives a trailing newline a line of its own; a div only does if
  // something sits on it.
  const segments = useMemo(
    () => parseComposerMarkdown(text.endsWith("\n") ? `${text}​` : text),
    [text],
  );

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const sync = () => {
      if (mirrorRef.current) mirrorRef.current.scrollTop = input.scrollTop;
    };
    input.addEventListener("scroll", sync, { passive: true });
    return () => input.removeEventListener("scroll", sync);
  }, [inputRef]);

  // The new text is painted before the textarea's scroll event for it fires.
  useLayoutEffect(() => {
    if (mirrorRef.current && inputRef.current) {
      mirrorRef.current.scrollTop = inputRef.current.scrollTop;
    }
  }, [inputRef, segments]);

  return (
    <Mirror
      ref={mirrorRef}
      aria-hidden
      data-field-mirror=""
      style={style}
      $composing={composing}
      $disabled={disabled}
    >
      {segments.map(mirrorSegment)}
    </Mirror>
  );
}

// Every character of the input, in order: the mirror has to occupy exactly the
// space the textarea's text does.
function mirrorSegment(seg: ComposerMarkdownSegment, i: number): ReactNode {
  switch (seg.kind) {
    case "plain":
      return seg.text;
    case "bullet":
      return (
        <span key={i} data-bullet="">
          {seg.mark}
        </span>
      );
    case "code":
      return (
        <span key={i} data-code="">
          <span data-mark="">{seg.mark}</span>
          {seg.body}
          <span data-mark="">{seg.mark}</span>
        </span>
      );
    case "block":
      return (
        <span key={i} data-block="">
          <span data-mark="">{seg.open}</span>
          {seg.body}
          <span data-mark="">{seg.close}</span>
        </span>
      );
  }
}
