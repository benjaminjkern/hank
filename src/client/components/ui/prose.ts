import { css } from "styled-components";

// Code, wherever markdown is drawn: a chat bubble, a document, the editor.
export const codeStyles = css`
  code {
    font-family: ${({ theme }) => theme.font.mono};
    background: ${({ theme }) => theme.colors.bgMuted};
    border: 1px solid ${({ theme }) => theme.colors.border};
    border-radius: ${({ theme }) => theme.radius.sm};
    padding: 1px 5px;
    font-size: 12px;
  }
  pre {
    background: ${({ theme }) => theme.colors.bgMuted};
    border: 1px solid ${({ theme }) => theme.colors.border};
    border-radius: ${({ theme }) => theme.radius.md};
    padding: ${({ theme }) => theme.space.md};
    overflow-x: auto;
    margin: ${({ theme }) => theme.space.sm} 0;
  }
  pre code {
    background: transparent;
    border: none;
    padding: 0;
  }
`;

// A markdown document set as a page of prose. One block of rules for the
// editor (MarkdownEditor) and for the same text shown read-only
// (MarkdownProse), so a document looks the same whether or not it can be
// typed in. Sizes are in `em`, so a surface sets its own base font size and
// the headings scale with it.
export const proseStyles = css`
  color: ${({ theme }) => theme.colors.text};
  line-height: 1.65;
  overflow-wrap: anywhere;

  p,
  h1,
  h2,
  h3,
  h4,
  h5,
  h6,
  ul,
  ol,
  blockquote,
  pre,
  hr,
  table {
    margin: 0;
  }
  /* Every block is spaced from the one before it and nothing else, so a
     document's first line sits flush with the top of its box. */
  & * + p,
  & * + ul,
  & * + ol,
  & * + blockquote,
  & * + pre,
  & * + table {
    margin-top: 0.7em;
  }
  & * + h1,
  & * + h2,
  & * + h3 {
    margin-top: 1.4em;
  }
  & * + h4,
  & * + h5,
  & * + h6 {
    margin-top: 1.1em;
  }

  h1,
  h2,
  h3,
  h4,
  h5,
  h6 {
    font-weight: 650;
    line-height: 1.3;
    letter-spacing: -0.01em;
  }
  h1 {
    font-size: 1.5em;
    font-weight: 700;
  }
  h2 {
    font-size: 1.25em;
  }
  h3 {
    font-size: 1.1em;
  }
  h4,
  h5,
  h6 {
    font-size: 1em;
  }

  ul,
  ol {
    padding-left: 1.5em;
  }
  li + li,
  li > ul,
  li > ol {
    margin-top: 0.2em;
  }
  li > p + p {
    margin-top: 0.4em;
  }
  li::marker {
    color: ${({ theme }) => theme.colors.textSubtle};
  }

  blockquote {
    padding-left: ${({ theme }) => theme.space.md};
    border-left: 3px solid ${({ theme }) => theme.colors.borderStrong};
    color: ${({ theme }) => theme.colors.textMuted};
  }

  hr {
    border: none;
    border-top: 1px solid ${({ theme }) => theme.colors.border};
    margin: 1.4em 0;
  }

  a {
    color: ${({ theme }) => theme.colors.accent};
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  ${codeStyles}
  code {
    font-size: 0.9em;
  }
  pre {
    white-space: pre-wrap;
  }

  table {
    border-collapse: collapse;
  }
  th,
  td {
    border: 1px solid ${({ theme }) => theme.colors.border};
    padding: 4px 8px;
    text-align: left;
  }
`;
