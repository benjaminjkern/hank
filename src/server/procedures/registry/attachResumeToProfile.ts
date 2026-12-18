// Turn an uploaded résumé into the user's background: read what the background
// already says → read the file (a PDF through read_pdf) → merge the two →
// persist the file and the merged note.
//
// Two entries, because a résumé arrives two ways. `runAttachResumeToProfile` is
// the agent's (`attach_resume_to_profile`, resolving a prior chat attachment);
// `mergeResumeIntoBackground` is the shared chain underneath it, which the
// Documents page's direct upload route calls with bytes it already holds. The
// merge lives here once so the two paths can't drift into different answers for
// "what happens to the background on a second upload."

import { readMemory } from "@/server/entities/memory/store";
import { RESUME_PATH, saveResume } from "@/server/entities/profile/resume";
import type { RunContext } from "@/server/platform/runContext";
import { getAttachment } from "@/server/platform/storage/attachments";
import { DOCX_MIME } from "@/server/platform/storage/docx";
import { procedure } from "@/server/procedures/lib/procedure";
import { runSubAgent } from "@/server/subagents/lib/runSubAgent";
import { parseResumeSubAgent } from "@/server/subagents/registry/parseResume";
import { readPdfSubAgent } from "@/server/subagents/registry/readPdf";

// Failures carry only what happened plus the data a message needs — the caller
// owns how it reads. `kind` (rather than a bare error string) because the three
// arms map to three different ToolErrorCodes, so the tool branches on it.
type AttachResumeToProfileResult =
  | { ok: true; fileName: string; merged: boolean }
  | { ok: false; kind: "not_found" }
  | { ok: false; kind: "invalid_media"; fileName: string; mediaKind: string }
  | { ok: false; kind: "unparseable"; fileName: string; error: string };

// A résumé arrives as PDF bytes or as text already extracted from a Word doc.
// A PDF is read first; from there both take the same merge.
export type ResumeSource =
  { kind: "pdf"; bytes: Uint8Array } | { kind: "text"; text: string };

export type MergeResumeResult =
  // `merged` distinguishes a first upload from one folded into an existing
  // background — the only difference a caller's message needs to draw.
  { ok: true; merged: boolean } | { ok: false; error: string };

export async function mergeResumeIntoBackground(
  args: RunContext & {
    fileName: string;
    fileMime: string;
    // What gets stored as the file. For a .docx that's the extracted text, not
    // the original document — see the Resume model's header.
    storeBytes: Uint8Array;
    source: ResumeSource;
  },
): Promise<MergeResumeResult> {
  let text: string;
  if (args.source.kind === "pdf") {
    const read = await runSubAgent(
      readPdfSubAgent,
      { fileName: args.fileName, bytes: args.source.bytes },
      args,
    );
    if (!read.ok) return { ok: false, error: read.error };
    text = read.output;
  } else {
    text = args.source.text;
  }

  // The raw note, not readResumeBackground's prompt-facing fallback: the parser
  // branches on "is there a background yet", and "(no resume on file)" is not one.
  const existingBackground = await readMemory(args.userId, RESUME_PATH);

  const parsed = await runSubAgent(
    parseResumeSubAgent,
    { fileName: args.fileName, existingBackground, text },
    args,
  );
  // Nothing to save if it didn't parse — surface it rather than writing a Resume
  // row whose contents never reached the background.
  if (!parsed.ok) return { ok: false, error: parsed.error };

  await saveResume(args.userId, {
    fileName: args.fileName,
    fileMime: args.fileMime,
    fileBytes: args.storeBytes,
    markdown: parsed.output.markdown,
  });

  return { ok: true, merged: !!existingBackground?.trim() };
}

export const runAttachResumeToProfile = procedure(
  "attach_resume_to_profile",
  async (
    args: RunContext & { attachmentId: string },
  ): Promise<AttachResumeToProfileResult> => {
    const att = await getAttachment(args.attachmentId, args.userId);
    if (!att) {
      return { ok: false, kind: "not_found" };
    }
    const bytes = new Uint8Array(att.fileBytes as unknown as ArrayBufferLike);
    const isDocxText = att.mediaKind === "text" && att.fileMime === DOCX_MIME;

    if (att.mediaKind !== "pdf" && !isDocxText) {
      return {
        ok: false,
        kind: "invalid_media",
        fileName: att.fileName,
        mediaKind: att.mediaKind,
      };
    }

    const result = await mergeResumeIntoBackground({
      ...args,
      fileName: att.fileName,
      fileMime: att.fileMime,
      storeBytes: bytes,
      source:
        att.mediaKind === "pdf"
          ? { kind: "pdf", bytes }
          : { kind: "text", text: Buffer.from(bytes).toString("utf8") },
    });
    if (!result.ok) {
      return {
        ok: false,
        kind: "unparseable",
        fileName: att.fileName,
        error: result.error,
      };
    }

    return { ok: true, fileName: att.fileName, merged: result.merged };
  },
);
