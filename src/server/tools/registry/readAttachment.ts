// The `read_attachment` tool — thin wrapper over the runReadAttachment procedure
// (load the attachment → its text, reading a PDF through read_pdf).

import { z } from "zod";

import { toolError } from "@/server/platform/agent/toolError";
import { renderFileText } from "@/server/platform/storage/contentBlocks";
import { runReadAttachment } from "@/server/procedures/registry/readAttachment";

import type { ToolDef } from "../lib/types";

export const readAttachmentTool: ToolDef<{ attachmentId: string }> = {
  name: "read_attachment",
  description:
    "Read a file the user attached and get back its text. A PDF reaches you only as `[attached: name]`, so you can't know what one says until you call this. Use it for every PDF the user sends (a job description, an offer letter, a recruiter's note), and to re-read a text or Word file whose contents are no longer in the conversation. Reading a PDF takes a little while. Images can't be read. For the user's own résumé, call attach_resume_to_profile instead: it reads the file itself.",
  parser: z.object({
    attachmentId: z
      .string()
      .min(1)
      .describe("The file's id from the <attachments> manifest."),
  }),
  async handle({ attachmentId }, ctx) {
    const r = await runReadAttachment({ ...ctx, attachmentId });
    if (!r.ok) {
      switch (r.kind) {
        case "not_found":
          return toolError(
            "ENTITY_NOT_FOUND",
            `attachment ${attachmentId} not found for this user. The id from the <attachments> manifest must match exactly — re-read the message the file came with and try again.`,
            "read_attachment:not_found:attachment",
          );
        case "no_reader":
          return toolError(
            "INVALID_INPUT",
            `can't read ${r.fileName}: it's ${r.mediaKind === "image" ? "an image" : `a ${r.mediaKind} file`}, and only PDFs and text files can be read. Tell the user you can't see it and ask what it shows.`,
            "read_attachment:invalid:media_kind",
          );
        case "unreadable":
          return toolError(
            "SUB_AGENT_FAILED",
            `couldn't read ${r.fileName}: ${r.error}`,
            "read_attachment:unreadable",
          );
      }
    }
    return { content: renderFileText(r) };
  },
};
