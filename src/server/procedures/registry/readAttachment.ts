// Read a chat attachment's text. Hank's model takes no file blocks, so his only
// view of a PDF is what this returns. A PDF goes through read_pdf; a text upload
// (a .docx included, flattened to text on upload) already is text; an image has
// no reader.

import type { RunContext } from "@/server/platform/runContext";
import { getAttachment } from "@/server/platform/storage/attachments";
import { procedure } from "@/server/procedures/lib/procedure";
import { runSubAgent } from "@/server/subagents/lib/runSubAgent";
import { readPdfSubAgent } from "@/server/subagents/registry/readPdf";

// `kind` rather than a bare error string because the failure arms map to
// different ToolErrorCodes, and the tool branches on it.
type ReadAttachmentResult =
  | { ok: true; fileName: string; fileMime: string; text: string }
  | { ok: false; kind: "not_found" }
  | { ok: false; kind: "no_reader"; fileName: string; mediaKind: string }
  | { ok: false; kind: "unreadable"; fileName: string; error: string };

export const runReadAttachment = procedure(
  "read_attachment",
  async (
    args: RunContext & { attachmentId: string },
  ): Promise<ReadAttachmentResult> => {
    const att = await getAttachment(args.attachmentId, args.userId);
    if (!att) return { ok: false, kind: "not_found" };
    const { fileName, fileMime } = att;

    if (att.mediaKind === "text") {
      const text = Buffer.from(att.fileBytes).toString("utf8");
      return { ok: true, fileName, fileMime, text };
    }
    if (att.mediaKind === "pdf") {
      const read = await runSubAgent(
        readPdfSubAgent,
        { fileName, bytes: att.fileBytes },
        args,
      );
      if (!read.ok) {
        return { ok: false, kind: "unreadable", fileName, error: read.error };
      }
      return { ok: true, fileName, fileMime, text: read.output };
    }
    return { ok: false, kind: "no_reader", fileName, mediaKind: att.mediaKind };
  },
);
