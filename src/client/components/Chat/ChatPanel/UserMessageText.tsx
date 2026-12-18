import { useMemo } from "react";

import { parseComposerMarkdown } from "./composerMarkdown";

import type { ComposerMarkdownSegment } from "./composerMarkdown";
import type { ReactNode } from "react";

// A sent user message, formatted the way the composer showed it while it was
// typed. Out of the composer there's no layout to match, so the marks go:
// backticks become a code chip, a fence a code block, a list marker a "•".
export function UserMessageText({ text }: { text: string }) {
  const segments = useMemo(() => parseComposerMarkdown(text), [text]);
  return segments.map(sentSegment);
}

function sentSegment(
  seg: ComposerMarkdownSegment,
  i: number,
  segments: ComposerMarkdownSegment[],
): ReactNode {
  switch (seg.kind) {
    case "plain": {
      // A code block is a box of its own, so the line breaks that set it off
      // from the text around it would each add a blank line.
      let t = seg.text;
      if (segments[i + 1]?.kind === "block" && t.endsWith("\n")) {
        t = t.slice(0, -1);
      }
      if (segments[i - 1]?.kind === "block" && t.startsWith("\n")) {
        t = t.slice(1);
      }
      return t;
    }
    case "bullet":
      return "•";
    case "code":
      return <code key={i}>{seg.body}</code>;
    case "block":
      return (
        <pre key={i}>
          <code>{seg.body.replace(/^\n/, "").replace(/\n$/, "")}</code>
        </pre>
      );
  }
}
