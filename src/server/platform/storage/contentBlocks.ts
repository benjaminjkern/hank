import type Anthropic from "@anthropic-ai/sdk";

const TEXT_INLINE_CAP = 50 * 1024; // 50KB of decoded text per file

type AttachmentForBlock = {
  fileName: string;
  fileMime: string;
  fileBytes: Uint8Array | Buffer;
  mediaKind: string;
};

export function toAnthropicBlock(
  att: AttachmentForBlock,
): Anthropic.ContentBlockParam {
  const bytes =
    att.fileBytes instanceof Buffer
      ? att.fileBytes
      : Buffer.from(att.fileBytes);

  if (att.mediaKind === "pdf") {
    return pdfDocumentBlock(bytes);
  }

  if (att.mediaKind === "image") {
    const mediaType = att.fileMime as
      "image/png" | "image/jpeg" | "image/gif" | "image/webp";
    return {
      type: "image",
      source: {
        type: "base64",
        media_type: mediaType,
        data: bytes.toString("base64"),
      },
    };
  }

  // text/* and application/json — decode as UTF-8 and inline it
  return {
    type: "text",
    text: renderFileText({
      fileName: att.fileName,
      fileMime: att.fileMime,
      text: bytes.toString("utf8"),
    }),
  };
}

export function pdfDocumentBlock(
  bytes: Uint8Array,
): Anthropic.DocumentBlockParam {
  return {
    type: "document",
    source: {
      type: "base64",
      media_type: "application/pdf",
      data: Buffer.from(bytes).toString("base64"),
    },
  };
}

// A file's text as a model reads it: tagged with its name, and capped so one
// upload can't swamp the context. The cap is announced in the text, never
// silent.
export function renderFileText(file: {
  fileName: string;
  fileMime: string;
  text: string;
}): string {
  const truncated = file.text.length > TEXT_INLINE_CAP;
  const body = truncated ? file.text.slice(0, TEXT_INLINE_CAP) : file.text;
  const suffix = truncated
    ? `\n\n[…truncated, ${file.text.length - TEXT_INLINE_CAP} more chars]`
    : "";
  return `<file name="${file.fileName}" mime="${file.fileMime}">\n${body}${suffix}\n</file>`;
}
