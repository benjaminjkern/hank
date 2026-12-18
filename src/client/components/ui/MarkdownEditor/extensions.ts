// The editor's schema: which blocks and marks a document can hold, and the
// typing shortcuts that make them (`# `, `- `, `**bold**`, …).
//
// It is deliberately the set markdown can say — no underline, no colours — so
// nothing can be typed that the stored document can't keep. The two raw types
// carry markdown the editor doesn't draw, as its own source (editorDocument.ts).

import { Extension, Mark, Node } from "@tiptap/core";
import { Code } from "@tiptap/extension-code";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";

import { RAW_BLOCK, RAW_MARK } from "./editorDocument";
import { HoverCaret } from "./hoverCaret";

import type { Extensions } from "@tiptap/core";

// `code: true` on both keeps the typing shortcuts out of them: asterisks typed
// into source are source.
const RawMarkdownBlock = Node.create({
  name: RAW_BLOCK,
  group: "block",
  content: "text*",
  marks: "",
  code: true,
  defining: true,
  parseHTML() {
    // Ahead of the code block's own `pre` rule.
    return [
      {
        tag: "pre[data-raw-markdown]",
        preserveWhitespace: "full",
        priority: 60,
      },
    ];
  },
  renderHTML() {
    return ["pre", { "data-raw-markdown": "" }, 0];
  },
});

const RawMarkdown = Mark.create({
  name: RAW_MARK,
  code: true,
  inclusive: false,
  parseHTML() {
    return [{ tag: "span[data-raw-markdown]" }];
  },
  renderHTML() {
    return ["span", { "data-raw-markdown": "" }, 0];
  },
});

// An empty heading says what it is. A list shows its bullet and a quote its
// bar, but a heading with no words in it is just a blank line — so typing `# `
// would make the characters vanish and leave nothing to show for it.
// MarkdownEditor draws the label (`[data-empty-label]`).
export const headingLabel = (level: number) => `Heading ${level}`;

const EmptyHeadingLabel = Extension.create({
  name: "emptyHeadingLabel",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          decorations({ doc }) {
            const labels: Decoration[] = [];
            doc.descendants((node, pos) => {
              if (node.type.name === "heading" && node.content.size === 0) {
                labels.push(
                  Decoration.node(pos, pos + node.nodeSize, {
                    "data-empty-label": headingLabel(
                      node.attrs.level as number,
                    ),
                  }),
                );
              }
              // Headings only ever sit inside other blocks, never inside text.
              return !node.isTextblock;
            });
            return DecorationSet.create(doc, labels);
          },
        },
      }),
    ];
  },
});

export const editorExtensions: Extensions = [
  StarterKit.configure({
    underline: false,
    code: false,
    link: {
      openOnClick: false,
      markdownLinks: true,
      defaultProtocol: "https",
    },
  }),
  // Stock inline code refuses every other mark, but markdown allows
  // **`bold code`** and [`linked code`](…), and a document that has them must
  // keep them.
  Code.extend({ excludes: "code" }),
  RawMarkdownBlock,
  RawMarkdown,
  EmptyHeadingLabel,
  HoverCaret,
];
