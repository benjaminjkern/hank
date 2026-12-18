import type { LlmModel } from "@/server/platform/llm/models";
import { pdfDocumentBlock } from "@/server/platform/storage/contentBlocks";
import type { SubAgentDef } from "@/server/subagents/lib/types";

// The one place a PDF is read. It turns the file into markdown and knows
// nothing about what the document is for, so every caller works from text:
// Hank reads it through read_attachment, and a résumé is read here before
// parse_resume folds it into the background.
//
// Anthropic, not DeepSeek: the PDF rides as a document content block, which
// DeepSeek's Anthropic-compatible endpoint 400s on. Not yet audited — there is
// no read-pdf harness.
const MODEL: LlmModel = "claude-sonnet-5-5";
// The largest cap a non-streaming call takes comfortably — roughly 25 dense
// pages of transcription. A longer document fails on max_tokens (runSubAgent
// treats it as a failure) instead of coming back silently cut short.
const MAX_TOKENS = 16384;

export type ReadPdfInput = {
  fileName: string;
  bytes: Uint8Array;
};

const INSTRUCTIONS = `Transcribe the attached PDF into markdown.

- **Complete.** Every word of the document's text, in reading order. This is a transcription, NOT a summary: don't condense, paraphrase, or skip sections that look minor.
- **Faithful.** Reproduce what is written. Don't correct typos, reword, add commentary, or fill a gap the document leaves.
- **Structured.** Headings become markdown headings, lists become lists, and tables become markdown tables. Read a multi-column layout one column at a time, in the order a person would. Drop running headers, footers, and page numbers that repeat on every page.
- **Non-text content.** A chart, photo, logo, or diagram becomes one bracketed line saying what it shows, e.g. \`[Chart: quarterly revenue, 2023–2025]\`, followed by any text printed inside it. A filled-in form field becomes \`Label: value\`.

Reply with the markdown only, with no preamble and no closing remark.`;

// Prose mode: the transcription IS the completion text, so there's no output
// schema to force and no JSON-escaping of a long document.
export const readPdfSubAgent: SubAgentDef<ReadPdfInput, string> = {
  name: "read_pdf",
  model: MODEL,
  maxTokens: MAX_TOKENS,
  reasoning: {
    mode: "none",
    why: "A transcription: there's nothing to weigh, and the answer is the prose itself.",
  },
  // No system prompt: the instructions ride with the document.
  userContent: (input) => [
    pdfDocumentBlock(input.bytes),
    {
      type: "text",
      text: `${INSTRUCTIONS}\n\nThe document is ${input.fileName}, attached above.`,
    },
  ],
  usageNotes: (input) => input.fileName,
  caption: (input) => `Reading ${input.fileName}…`,
  parse: (text) => text.trim(),
};
