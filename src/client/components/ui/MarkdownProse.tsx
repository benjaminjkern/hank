import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import styled from "styled-components";

import { remarkLineBreaks } from "@/shared/utils/markdownTree";

import { proseStyles } from "./prose";

const Prose = styled.div`
  ${proseStyles}
`;

// A stored markdown document, read-only, set the way MarkdownEditor sets it.
// `className` is taken so a surface can `styled(MarkdownProse)` for its own
// font size or spacing.
export function MarkdownProse({
  markdown,
  className,
}: {
  markdown: string;
  className?: string;
}) {
  return (
    <Prose className={className}>
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkLineBreaks]}>
        {markdown}
      </ReactMarkdown>
    </Prose>
  );
}
