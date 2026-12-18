// Markdown as a syntax tree (mdast), read and written in ONE dialect so every
// surface that parses a stored document agrees with every surface that writes
// one. Two choices define the dialect:
//
// - A newline inside a paragraph is a line break (as is a `<br>`). CommonMark
//   would fold the newline into a space, which turns a sign-off typed on two
//   lines into one. `parseMarkdown` turns each into a `break` node and
//   `stringifyMarkdown` writes a `break` back as a bare newline, so the two
//   only make sense as a pair.
// - A link whose text is its own address is written bare (`https://…`, not
//   `<https://…>`), the way it was typed.

import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown, gfmToMarkdown } from "mdast-util-gfm";
import { toMarkdown } from "mdast-util-to-markdown";
import { gfm } from "micromark-extension-gfm";

import type {
  Link,
  Literal,
  Nodes,
  Parent,
  Parents,
  PhrasingContent,
  Root,
} from "mdast";

// Text written exactly as given: no escapes, no reflow. It's how a caller hands
// back source it was only carrying (see the editor's raw blocks), and how a
// bare link is written. mdast's own `html` node is nearly this, but the writer
// swaps the newline before an inline one for a space.
export interface Verbatim extends Literal {
  type: "verbatim";
}

declare module "mdast" {
  interface PhrasingContentMap {
    verbatim: Verbatim;
  }
  interface RootContentMap {
    verbatim: Verbatim;
  }
}

declare module "mdast-util-to-markdown" {
  interface ConstructNameMap {
    verbatim: "verbatim";
  }
}

export function parseMarkdown(markdown: string): Root {
  const tree = fromMarkdown(markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  normalizeLineBreaks(tree);
  return tree;
}

// Mutates `tree` (a bare link becomes a verbatim node), so pass one built for
// this call.
export function stringifyMarkdown(tree: Root): string {
  writeLiteralLinksBare(tree);
  return toMarkdown(tree, {
    extensions: [gfmToMarkdown()],
    bullet: "-",
    emphasis: "*",
    strong: "*",
    rule: "-",
    fences: true,
    listItemIndent: "one",
    handlers: {
      break: () => "\n",
      verbatim: (node: Verbatim) => node.value,
    },
  }).replace(/\n+$/, "");
}

// A remark plugin applying the dialect's line-break rule, for a renderer that
// runs its own parse (react-markdown).
export function remarkLineBreaks() {
  return normalizeLineBreaks;
}

const BR_TAG = /^<br\s*\/?>$/i;

function isParent(node: Nodes): node is Parents {
  return "children" in node;
}

function normalizeLineBreaks(node: Nodes): void {
  if (!isParent(node)) return;
  const children: Nodes[] = [];
  for (const child of node.children) {
    if (child.type === "html" && BR_TAG.test(child.value)) {
      children.push({ type: "break" });
    } else if (child.type === "text" && child.value.includes("\n")) {
      child.value.split("\n").forEach((line, i) => {
        if (i > 0) children.push({ type: "break" });
        if (line) children.push({ type: "text", value: line });
      });
    } else {
      normalizeLineBreaks(child);
      children.push(child);
    }
  }
  (node as Parent).children = children as Parent["children"];
}

function isLiteralLink(link: Link): boolean {
  const [only] = link.children;
  if (link.children.length !== 1 || only.type !== "text" || link.title) {
    return false;
  }
  return [only.value, `mailto:${only.value}`, `http://${only.value}`].includes(
    link.url,
  );
}

function writeLiteralLinksBare(node: Nodes): void {
  if (!isParent(node)) return;
  (node as Parent).children = node.children.map((child) => {
    if (child.type === "link" && isLiteralLink(child)) {
      const address = child.children[0] as { value: string };
      return { type: "verbatim", value: address.value };
    }
    writeLiteralLinksBare(child);
    return child;
  }) as Parent["children"];
}

// What a markdown document says with its syntax taken away: the text a person
// would paste into a plain form field. Lists keep a marker (a "•" or the
// number), since that's structure the words need; emphasis and code marks go.
export function markdownToPlainText(markdown: string): string {
  return blocksToPlainText(parseMarkdown(markdown).children, markdown);
}

function blocksToPlainText(blocks: Nodes[], source: string): string {
  return blocks
    .map((block) => blockToPlainText(block, source))
    .filter((text) => text !== "")
    .join("\n\n");
}

function blockToPlainText(block: Nodes, source: string): string {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return inlineToPlainText(block.children);
    case "blockquote":
      return blocksToPlainText(block.children, source);
    case "code":
      return block.value;
    case "thematicBreak":
      return "---";
    case "list": {
      const first = block.start ?? 1;
      return block.children
        .map((item, i) => {
          const marker = block.ordered ? `${first + i}. ` : "• ";
          const body = item.children
            .map((child) => blockToPlainText(child, source))
            .filter((text) => text !== "")
            .join("\n");
          return marker + body.replace(/\n/g, `\n${" ".repeat(marker.length)}`);
        })
        .join("\n");
    }
    default:
      // A table, raw HTML, a link definition: nothing plainer to offer than
      // what was written.
      return block.position
        ? source.slice(block.position.start.offset, block.position.end.offset)
        : "";
  }
}

function inlineToPlainText(nodes: PhrasingContent[]): string {
  return nodes
    .map((node): string => {
      switch (node.type) {
        case "text":
        case "inlineCode":
        case "html":
        case "verbatim":
          return node.value;
        case "break":
          return "\n";
        case "image":
          return node.alt ?? "";
        case "link": {
          const text = inlineToPlainText(node.children);
          return isLiteralLink(node) || !node.url
            ? text
            : `${text} (${node.url})`;
        }
        default:
          return "children" in node ? inlineToPlainText(node.children) : "";
      }
    })
    .join("");
}
