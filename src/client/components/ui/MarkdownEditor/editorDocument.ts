// The two directions between stored markdown and the editor's document.
//
// The editor models the markdown a person writes prose in: paragraphs,
// headings, lists, quotes, code, rules, and the inline marks. Everything else a
// document might hold — a table, raw HTML, a task list, a footnote, an image —
// is carried as its own SOURCE TEXT (a raw block, or a raw-marked run inside a
// line) and written back verbatim. So opening a document in the editor can
// restyle its markdown but never drops a construct it doesn't draw.
//
// Both directions are pure: no editor instance, no DOM. The node and mark names
// are the ones the editor's schema registers (see extensions.ts).

import { parseMarkdown, stringifyMarkdown } from "@/shared/utils/markdownTree";

import type { JSONContent } from "@tiptap/core";
import type {
  BlockContent,
  ListItem,
  Nodes,
  PhrasingContent,
  RootContent,
} from "mdast";

export const RAW_BLOCK = "rawMarkdownBlock";
export const RAW_MARK = "rawMarkdown";

type EditorMark = NonNullable<JSONContent["marks"]>[number];

// ---------------------------------------------------------------------------
// markdown → editor document
// ---------------------------------------------------------------------------

export function markdownToEditorDocument(markdown: string): JSONContent {
  const content = parseMarkdown(markdown).children.map((block) =>
    isModeledBlock(block)
      ? editorBlock(block, markdown)
      : rawBlock(sourceOf(block, markdown)),
  );
  return {
    type: "doc",
    content: content.length > 0 ? content : [{ type: "paragraph" }],
  };
}

function sourceOf(node: Nodes, source: string): string {
  if (!node.position) return "";
  return source.slice(node.position.start.offset, node.position.end.offset);
}

function rawBlock(source: string): JSONContent {
  return {
    type: RAW_BLOCK,
    content: source ? [{ type: "text", text: source }] : [],
  };
}

// Only a top-level block is ever kept as source: a slice taken from inside a
// quote or a list item carries that container's line prefixes with it. So one
// unmodeled construct anywhere inside a block makes the whole block raw.
function isModeledBlock(node: Nodes): boolean {
  switch (node.type) {
    case "paragraph":
    case "heading":
      return node.children.every(isModeledInline);
    case "blockquote":
      return node.children.every(isModeledBlock);
    case "list":
      return node.children.every(
        (item) => item.checked == null && item.children.every(isModeledBlock),
      );
    case "code":
      return !node.meta;
    case "thematicBreak":
      return true;
    default:
      return false;
  }
}

function isModeledInline(node: PhrasingContent): boolean {
  switch (node.type) {
    case "text":
    case "inlineCode":
    case "break":
      return true;
    case "emphasis":
    case "strong":
    case "delete":
    case "link":
      return node.children.every(isModeledInline);
    default:
      // Kept as its own source, which reads back the same only from one line.
      return (
        !!node.position && node.position.start.line === node.position.end.line
      );
  }
}

function editorBlock(node: Nodes, source: string): JSONContent {
  switch (node.type) {
    case "paragraph":
      return {
        type: "paragraph",
        content: editorInline(node.children, source),
      };
    case "heading":
      return {
        type: "heading",
        attrs: { level: node.depth },
        content: editorInline(node.children, source),
      };
    case "blockquote":
      return {
        type: "blockquote",
        content: atLeastAParagraph(
          node.children.map((child) => editorBlock(child, source)),
        ),
      };
    case "list":
      return {
        type: node.ordered ? "orderedList" : "bulletList",
        ...(node.ordered ? { attrs: { start: node.start ?? 1 } } : {}),
        content: node.children.map((item) => editorListItem(item, source)),
      };
    case "code":
      return {
        type: "codeBlock",
        attrs: { language: node.lang ?? null },
        content: node.value ? [{ type: "text", text: node.value }] : [],
      };
    case "thematicBreak":
      return { type: "horizontalRule" };
    default:
      return rawBlock(sourceOf(node, source));
  }
}

function atLeastAParagraph(blocks: JSONContent[]): JSONContent[] {
  return blocks.length > 0 ? blocks : [{ type: "paragraph" }];
}

// The schema wants a list item to open with a paragraph; markdown doesn't
// (`- > quote`). The empty one added here is dropped again on the way out.
function editorListItem(item: ListItem, source: string): JSONContent {
  const blocks = item.children.map((child) => editorBlock(child, source));
  if (blocks[0]?.type !== "paragraph") blocks.unshift({ type: "paragraph" });
  return { type: "listItem", content: blocks };
}

function editorInline(nodes: PhrasingContent[], source: string): JSONContent[] {
  return mergeAdjacentText(inlineRuns(nodes, [], source));
}

function inlineRuns(
  nodes: PhrasingContent[],
  marks: EditorMark[],
  source: string,
): JSONContent[] {
  return nodes.flatMap((node): JSONContent[] => {
    switch (node.type) {
      case "text":
        return textRun(node.value, marks);
      case "break":
        return [{ type: "hardBreak" }];
      case "inlineCode":
        return textRun(node.value, withMark(marks, { type: "code" }));
      case "emphasis":
        return inlineRuns(
          node.children,
          withMark(marks, { type: "italic" }),
          source,
        );
      case "strong":
        return inlineRuns(
          node.children,
          withMark(marks, { type: "bold" }),
          source,
        );
      case "delete":
        return inlineRuns(
          node.children,
          withMark(marks, { type: "strike" }),
          source,
        );
      case "link":
        return inlineRuns(
          node.children,
          withMark(marks, {
            type: "link",
            attrs: { href: node.url, title: node.title ?? null },
          }),
          source,
        );
      default:
        return textRun(
          sourceOf(node, source),
          withMark(marks, { type: RAW_MARK }),
        );
    }
  });
}

function textRun(text: string, marks: EditorMark[]): JSONContent[] {
  if (!text) return [];
  return [{ type: "text", text, ...(marks.length > 0 ? { marks } : {}) }];
}

// A mark set holds one mark per type; emphasis nested in emphasis is still
// just italic.
function withMark(marks: EditorMark[], mark: EditorMark): EditorMark[] {
  return marks.some((m) => m.type === mark.type) ? marks : [...marks, mark];
}

function mergeAdjacentText(nodes: JSONContent[]): JSONContent[] {
  const out: JSONContent[] = [];
  for (const node of nodes) {
    const last = out.at(-1);
    if (
      last?.type === "text" &&
      node.type === "text" &&
      JSON.stringify(last.marks ?? []) === JSON.stringify(node.marks ?? [])
    ) {
      last.text = (last.text ?? "") + (node.text ?? "");
    } else {
      out.push({ ...node });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// editor document → markdown
// ---------------------------------------------------------------------------

export function editorDocumentToMarkdown(doc: JSONContent): string {
  return stringifyMarkdown({
    type: "root",
    children: markdownBlocks(doc.content ?? []),
  });
}

// An empty paragraph is something the editor has and markdown doesn't, so it
// isn't written — which is also what makes writing a document twice give the
// same text both times.
function markdownBlocks(nodes: JSONContent[]): RootContent[] {
  return nodes.flatMap((node): RootContent[] => {
    switch (node.type) {
      case "paragraph": {
        const children = markdownInline(node.content ?? [], "\n");
        return children.length > 0 ? [{ type: "paragraph", children }] : [];
      }
      case "heading": {
        // A heading is one line, so a break inside it is written as a space.
        const children = markdownInline(node.content ?? [], " ");
        const depth = Number(node.attrs?.level ?? 1) as 1 | 2 | 3 | 4 | 5 | 6;
        return children.length > 0
          ? [{ type: "heading", depth, children }]
          : [];
      }
      case "blockquote": {
        const children = markdownBlocks(node.content ?? []) as BlockContent[];
        return children.length > 0 ? [{ type: "blockquote", children }] : [];
      }
      case "bulletList":
      case "orderedList": {
        const ordered = node.type === "orderedList";
        return [
          {
            type: "list",
            ordered,
            start: ordered ? Number(node.attrs?.start ?? 1) : null,
            spread: false,
            children: (node.content ?? []).map((item): ListItem => ({
              type: "listItem",
              spread: false,
              children: markdownBlocks(item.content ?? []) as BlockContent[],
            })),
          },
        ];
      }
      case "codeBlock": {
        const lang = node.attrs?.language as string | null | undefined;
        return [{ type: "code", lang: lang ?? null, value: plainText(node) }];
      }
      case "horizontalRule":
        return [{ type: "thematicBreak" }];
      case RAW_BLOCK: {
        const value = plainText(node).replace(/^\n+|\n+$/g, "");
        return value.trim() ? [{ type: "verbatim", value }] : [];
      }
      default:
        return [];
    }
  });
}

function plainText(node: JSONContent): string {
  return (node.content ?? []).map((child) => child.text ?? "").join("");
}

type Run =
  | { kind: "text"; text: string; marks: EditorMark[] }
  | { kind: "break"; marks: EditorMark[] };

// The marks that wrap other inline content. Where two of them cover exactly
// the same text, the earlier one here is written outside (bold italic is
// `***text***`).
const WRAPPING_MARKS = ["link", "strike", "italic", "bold"] as const;
type WrappingMark = (typeof WRAPPING_MARKS)[number];

function markdownInline(
  content: JSONContent[],
  lineBreak: "\n" | " ",
): PhrasingContent[] {
  const runs: Run[] = [];
  for (const node of content) {
    if (node.type === "text" && node.text) {
      runs.push({ kind: "text", text: node.text, marks: node.marks ?? [] });
    } else if (node.type === "hardBreak") {
      runs.push(
        lineBreak === " "
          ? { kind: "text", text: " ", marks: [] }
          : { kind: "break", marks: [] },
      );
    }
  }
  // A break between two runs that share a mark sits inside it, so bold text
  // spanning two lines is one `**…**` rather than one per line.
  runs.forEach((run, i) => {
    if (run.kind !== "break") return;
    const before = runs[i - 1]?.marks ?? [];
    const after = runs[i + 1]?.marks ?? [];
    run.marks = before.filter((m) =>
      after.some((n) => m.type === n.type && sameAttrs(m, n)),
    );
  });
  return tidyLineEdges(mergeText(wrapRuns(runs, [])));
}

function sameAttrs(a: EditorMark, b: EditorMark): boolean {
  return JSON.stringify(a.attrs ?? {}) === JSON.stringify(b.attrs ?? {});
}

function markOf(run: Run, type: string): EditorMark | undefined {
  return run.marks.find((m) => m.type === type);
}

// The editor holds marks as a flat set per run of text; markdown nests them.
// At each run, the mark that stays on for the longest stretch is opened first,
// so the one covering a whole phrase wraps the ones covering parts of it —
// whatever order they were applied in. `written` is the marks already open
// around these runs.
function wrapRuns(
  runs: Run[],
  written: readonly WrappingMark[],
): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  let i = 0;
  while (i < runs.length) {
    let longest: { type: WrappingMark; mark: EditorMark; end: number } | null =
      null;
    for (const type of WRAPPING_MARKS) {
      const mark = written.includes(type) ? undefined : markOf(runs[i], type);
      if (!mark) continue;
      let end = i + 1;
      while (end < runs.length && continuesMark(runs[end], type, mark)) end++;
      if (!longest || end > longest.end) longest = { type, mark, end };
    }
    if (!longest) {
      out.push(leaf(runs[i]));
      i++;
      continue;
    }
    out.push(...wrapSpan(longest, runs.slice(i, longest.end), written));
    i = longest.end;
  }
  return out;
}

function continuesMark(run: Run, type: string, mark: EditorMark): boolean {
  const next = markOf(run, type);
  return !!next && sameAttrs(next, mark);
}

function isVerbatim(run: Run): boolean {
  return run.marks.some((m) => m.type === "code" || m.type === RAW_MARK);
}

// `**bold **text` isn't bold in markdown: a mark can't open or close against a
// space. So the space at either end of a marked span is written outside it.
function wrapSpan(
  { type, mark }: { type: WrappingMark; mark: EditorMark },
  span: Run[],
  written: readonly WrappingMark[],
): PhrasingContent[] {
  const inner = span.map((run) => ({ ...run }));
  let leading = "";
  let trailing = "";
  const first = inner[0];
  if (first.kind === "text" && !isVerbatim(first)) {
    leading = /^\s*/.exec(first.text)?.[0] ?? "";
    first.text = first.text.slice(leading.length);
  }
  const last = inner[inner.length - 1];
  if (last.kind === "text" && !isVerbatim(last)) {
    trailing = /\s*$/.exec(last.text)?.[0] ?? "";
    last.text = last.text.slice(0, last.text.length - trailing.length);
  }
  const children = wrapRuns(
    inner.filter((run) => run.kind === "break" || run.text !== ""),
    [...written, type],
  );
  const out: PhrasingContent[] = [];
  if (leading) out.push({ type: "text", value: leading });
  if (children.length > 0) out.push(wrapper(type, mark, children));
  if (trailing) out.push({ type: "text", value: trailing });
  return out;
}

function wrapper(
  type: WrappingMark,
  mark: EditorMark,
  children: PhrasingContent[],
): PhrasingContent {
  switch (type) {
    case "link":
      return {
        type: "link",
        url: String(mark.attrs?.href ?? ""),
        title: (mark.attrs?.title as string | null | undefined) ?? null,
        children: children as Extract<
          PhrasingContent,
          { type: "link" }
        >["children"],
      };
    case "bold":
      return { type: "strong", children };
    case "italic":
      return { type: "emphasis", children };
    case "strike":
      return { type: "delete", children };
  }
}

function leaf(run: Run): PhrasingContent {
  if (run.kind === "break") return { type: "break" };
  if (markOf(run, RAW_MARK)) return { type: "verbatim", value: run.text };
  if (markOf(run, "code")) return { type: "inlineCode", value: run.text };
  return { type: "text", value: run.text };
}

function mergeText(nodes: PhrasingContent[]): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  for (const node of nodes) {
    const last = out.at(-1);
    if (last?.type === "text" && node.type === "text") {
      last.value += node.value;
    } else {
      out.push(
        "children" in node
          ? ({ ...node, children: mergeText(node.children) } as PhrasingContent)
          : node,
      );
    }
  }
  return out;
}

// Markdown drops the spaces at the ends of a line, and a line break at the end
// of a block says nothing. Written as they stand, each would come back out as
// a character reference (`&#x20;`) to survive the round trip; trimming them is
// the same text without the noise.
function tidyLineEdges(nodes: PhrasingContent[]): PhrasingContent[] {
  const out = trimAroundBreaks(nodes);
  while (out[0]?.type === "break") out.shift();
  while (out.at(-1)?.type === "break") out.pop();
  const first = out[0];
  if (first?.type === "text") first.value = first.value.replace(/^[ \t]+/, "");
  const last = out.at(-1);
  if (last?.type === "text") last.value = last.value.replace(/[ \t]+$/, "");
  return out.filter((node) => node.type !== "text" || node.value !== "");
}

function trimAroundBreaks(nodes: PhrasingContent[]): PhrasingContent[] {
  const out = nodes.map((node) =>
    "children" in node
      ? ({
          ...node,
          children: trimAroundBreaks(node.children),
        } as PhrasingContent)
      : { ...node },
  );
  out.forEach((node, i) => {
    if (node.type !== "break") return;
    const before = out[i - 1];
    if (before?.type === "text") {
      before.value = before.value.replace(/[ \t]+$/, "");
    }
    const after = out[i + 1];
    if (after?.type === "text") {
      after.value = after.value.replace(/^[ \t]+/, "");
    }
  });
  return out.filter((node) => node.type !== "text" || node.value !== "");
}
