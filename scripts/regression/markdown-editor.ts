import {
  editorDocumentToMarkdown,
  markdownToEditorDocument,
  RAW_BLOCK,
  RAW_MARK,
} from "../../src/client/components/ui/MarkdownEditor/editorDocument";
import { markdownToPlainText } from "../../src/shared/utils/markdownTree";

import type { JSONContent } from "@tiptap/core";

// Synthetic regression for the markdown the document editor reads and writes
// (src/client/components/ui/MarkdownEditor/editorDocument.ts over
// src/shared/utils/markdownTree.ts). The editor stores markdown and nothing
// else, so the thing to hold is the round trip: opening a document and writing
// it back must not lose a construct, must not change what it says, and must
// settle — writing twice gives the same text as writing once.
//
// No database, no LLM, no browser. Re-run after any change to either file.
//
//   pnpm tsx scripts/regression/markdown-editor.ts

let failures = 0;
function check(name: string, ok: boolean, detail?: string) {
  console.log(`${ok ? "  ✓" : "  ✗"} ${name}`);
  if (!ok) {
    failures++;
    if (detail) console.log(detail.replace(/^/gm, "      "));
  }
}

const roundTrip = (markdown: string) =>
  editorDocumentToMarkdown(markdownToEditorDocument(markdown));

function show(label: string, text: string) {
  return `${label}:\n${JSON.stringify(text)}`;
}

// ---------------------------------------------------------------------------
// Markdown already in the form the editor writes comes back byte-for-byte.
// ---------------------------------------------------------------------------
const CANONICAL: Record<string, string> = {
  "a plain paragraph": "Just one line of text.",
  "paragraphs with a two-line sign-off": [
    "Dear Hiring Team,",
    "",
    "I've spent six years building ingestion pipelines at scale — most recently a 40TB/day system at Acme_Corp (see snake_case_name and C++ work).",
    "",
    "Best,",
    "Sam Rivera",
    "sam@example.com | 555-0100",
  ].join("\n"),
  "a sectioned profile": [
    "# Profile",
    "",
    "## What I'm looking for",
    "",
    "Senior backend or platform roles at **Series B–D** companies. Remote-first, or hybrid in NYC.",
    "",
    "- Distributed systems, infra, developer tooling",
    "- Not interested in: crypto, ad-tech",
    "  - Exception: payments infra",
    "- Comp floor: $220k base",
    "",
    "## Constraints",
    "",
    "1. No relocation",
    "2. Needs visa sponsorship? No.",
    "3. Start date: after March 1",
    "",
    "## Voice",
    "",
    'Direct, warm, *no* buzzwords. Avoid "passionate".',
  ].join("\n"),
  "inline marks, nested": [
    'Text with `inline code`, ~~strike~~, [a link](https://example.com "title"), **bold with *italic* inside**, and **`bold code`**.',
    "",
    "A bare address https://example.com/a_b_c?x=1&y=2 and www.example.com stay bare.",
  ].join("\n"),
  "quote, code and rule": [
    "> quote line one",
    "> quote line two",
    "",
    "```ts",
    "const x = 1;",
    "",
    "const y = `**not bold**`;",
    "```",
    "",
    "---",
    "",
    "After the rule.",
  ].join("\n"),
  "a table and raw HTML, kept as source": [
    "## Skills",
    "",
    "| Skill | Years |",
    "| --- | :-: |",
    "| Go | 6 |",
    "| Rust | 2 |",
    "",
    "<details><summary>More</summary>",
    "hidden",
    "</details>",
    "",
    "Outro with <kbd>Ctrl</kbd> and ![a chart](https://example.com/i.png) inline.",
  ].join("\n"),
  "a task list and a footnote, kept as source": [
    "- [ ] todo one",
    "- [x] done two",
    "",
    "Claim with a note.[^1]",
    "",
    "[^1]: The note.",
    "",
    "[ref]: https://example.com",
  ].join("\n"),
  "question-and-answer sections": [
    "## Why do you want to work here?",
    "",
    "Because the mission matters to me.",
    "",
    "## What's your biggest weakness?",
    "",
    "I over-index on polish.",
    "Second line of the answer.",
  ].join("\n"),
};

console.log("canonical markdown is unchanged by a round trip");
for (const [name, markdown] of Object.entries(CANONICAL)) {
  const out = roundTrip(markdown);
  check(name, out === markdown, `${show("in", markdown)}\n${show("out", out)}`);
}

// ---------------------------------------------------------------------------
// Anything else is restyled once, says the same thing, and then holds still.
// ---------------------------------------------------------------------------
const MESSY: Record<string, string> = {
  "headings with no blank line after":
    "## Why here?\nBecause.\n\n\n## Salary?\n$220k+\n",
  "star bullets, underscore emphasis, setext heading":
    "* star bullet\n* another\n\n__bold__ and _em_\n\nSetext Heading\n==============\n\nTrailing spaces break  \nhere, and a backslash break\\\nhere.",
  "characters that look like syntax":
    "Cost was 5 * 3 = 15, not 2*4. Use file_name_here.\n#1 priority: ship. 1) first 2) second\n[brackets] and a\\\\backslash and 50% & more.",
  "a loose list": "- one\n\n- two\n\n  second paragraph of two\n\n- three",
  "an indented code block": "Intro\n\n    indented code\n    more\n\nOutro",
  "a list item that opens with a quote": "- > quoted in a list\n- plain",
  "a <br> tag": "Line one<br>line two<br/>line three",
  "an empty document": "",
  "only whitespace": "   \n\n  ",
};

console.log("\nother markdown settles after one round trip");
for (const [name, markdown] of Object.entries({ ...CANONICAL, ...MESSY })) {
  const once = roundTrip(markdown);
  const twice = roundTrip(once);
  check(
    `settles — ${name}`,
    once === twice,
    `${show("once", once)}\n${show("twice", twice)}`,
  );
  const before = markdownToPlainText(markdown);
  const after = markdownToPlainText(once);
  check(
    `says the same — ${name}`,
    before === after,
    `${show("before", before)}\n${show("after", after)}`,
  );
}

// ---------------------------------------------------------------------------
// What the editor can't draw is carried as source, never dropped.
// ---------------------------------------------------------------------------
console.log("\nunmodeled constructs are carried as source");
{
  const table = "| a | b |\n| - | - |\n| 1 | 2 |";
  const doc = markdownToEditorDocument(`Before\n\n${table}\n\nAfter`);
  const raw = doc.content?.[1];
  check("a table becomes one raw block", raw?.type === RAW_BLOCK);
  check("holding its exact source", raw?.content?.[0]?.text === table);

  const nested = markdownToEditorDocument("> quote\n>\n> | a |\n> | - |\n");
  check(
    "a table inside a quote makes the whole quote raw",
    nested.content?.length === 1 && nested.content[0].type === RAW_BLOCK,
  );

  const inline = markdownToEditorDocument("See ![alt](x.png) here");
  const image = inline.content?.[0]?.content?.[1];
  check(
    "an inline image is a raw-marked run of its source",
    image?.text === "![alt](x.png)" &&
      image.marks?.some((m) => m.type === RAW_MARK) === true,
  );
}

// ---------------------------------------------------------------------------
// Documents only the editor can produce are written as valid markdown.
// ---------------------------------------------------------------------------
const text = (value: string, ...marks: string[]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks.length > 0 ? { marks: marks.map((type) => ({ type })) } : {}),
});
const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  content,
});
const doc = (...content: JSONContent[]): JSONContent => ({
  type: "doc",
  content,
});
const hardBreak: JSONContent = { type: "hardBreak" };

console.log("\neditor documents are written as valid markdown");
const WRITTEN: [name: string, document: JSONContent, markdown: string][] = [
  [
    "a space at the end of bold text moves outside the mark",
    doc(paragraph(text("Hello "), text("world ", "bold"), text("again"))),
    "Hello **world** again",
  ],
  [
    "bold italic is written the same whichever was applied first",
    doc(
      paragraph(
        text("one", "italic", "bold"),
        text(" "),
        text("two", "bold", "italic"),
      ),
    ),
    "***one*** ***two***",
  ],
  [
    "the mark covering the whole phrase wraps the one covering part of it",
    doc(
      paragraph(
        text("all of this is bold, ", "bold"),
        text("this part italic too", "italic", "bold"),
      ),
    ),
    "**all of this is bold, _this part italic too_**",
  ],
  [
    "bold across a line break is one span",
    doc(paragraph(text("one", "bold"), hardBreak, text("two", "bold"))),
    "**one\ntwo**",
  ],
  [
    "empty paragraphs and a trailing break are not written",
    doc(
      paragraph(text("First ")),
      paragraph(),
      paragraph(text("Second"), hardBreak),
      paragraph(text("   ")),
    ),
    "First\n\nSecond",
  ],
  [
    "spaces around a line break are dropped",
    doc(paragraph(text("Best, "), hardBreak, text(" Sam"))),
    "Best,\nSam",
  ],
  [
    "a break inside a heading is a space",
    doc({
      type: "heading",
      attrs: { level: 2 },
      content: [text("One"), hardBreak, text("Two")],
    }),
    "## One Two",
  ],
  [
    "typed characters that would be syntax are escaped",
    doc(paragraph(text("*not italic* and # not a heading"))),
    "\\*not italic\\* and # not a heading",
  ],
  [
    "a link whose text is its address is written bare",
    doc(
      paragraph(text("See "), {
        type: "text",
        text: "https://example.com/x_y",
        marks: [{ type: "link", attrs: { href: "https://example.com/x_y" } }],
      }),
    ),
    "See https://example.com/x_y",
  ],
  [
    "an edited raw block is written as it stands",
    doc(paragraph(text("Above")), {
      type: RAW_BLOCK,
      content: [text("| x |\n| - |\n| 1 |")],
    }),
    "Above\n\n| x |\n| - |\n| 1 |",
  ],
];
for (const [name, document, markdown] of WRITTEN) {
  const out = editorDocumentToMarkdown(document);
  check(
    name,
    out === markdown,
    `${show("want", markdown)}\n${show("got", out)}`,
  );
  check(
    `  …and settles`,
    roundTrip(out) === out,
    show("again", roundTrip(out)),
  );
}

// ---------------------------------------------------------------------------
// Plain text: what Copy puts on the clipboard for a form field.
// ---------------------------------------------------------------------------
console.log("\nplain text drops the syntax and keeps the words");
const PLAIN: [name: string, markdown: string, plain: string][] = [
  [
    "marks go, line breaks stay",
    "I led the **platform** team\\*.\nSecond line with `code`.",
    "I led the platform team*.\nSecond line with code.",
  ],
  [
    "lists keep a marker",
    "Highlights:\n\n- Shipped X\n- Cut costs\n  - by 40%\n\n1. First\n2. Second",
    "Highlights:\n\n• Shipped X\n• Cut costs\n  • by 40%\n\n1. First\n2. Second",
  ],
  [
    "a link keeps its address",
    "See [my portfolio](https://example.com) or https://example.org.",
    "See my portfolio (https://example.com) or https://example.org.",
  ],
  ["a heading is its words", "## About me\n\nHello.", "About me\n\nHello."],
];
for (const [name, markdown, plain] of PLAIN) {
  const out = markdownToPlainText(markdown);
  check(name, out === plain, `${show("want", plain)}\n${show("got", out)}`);
}

console.log(failures === 0 ? "\nall passed" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
