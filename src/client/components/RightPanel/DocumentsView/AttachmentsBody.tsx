"use client";

import styled from "styled-components";

import { ButtonLink } from "@/client/components/ui/Button";
import { withImpersonate } from "@/shared/impersonation";
import { relativeTime } from "@/shared/utils/date";
import { humanBytes } from "@/shared/utils/format";

import { CardHint, CardPad, EmptyHint } from "./styles";

import type { DocumentsPayload } from "./types";

export function AttachmentsBody({
  attachments,
  impersonate,
}: {
  attachments: DocumentsPayload["attachments"];
  impersonate: string | null;
}) {
  if (attachments.length === 0) {
    return (
      <CardPad>
        <EmptyHint>No files uploaded in chat yet.</EmptyHint>
      </CardPad>
    );
  }
  return (
    <CardPad>
      <CardHint>
        Files you dropped into chat. Download to grab your originals.
      </CardHint>
      {attachments.map((f) => (
        <FileRow key={f.id}>
          <FileName>
            {f.fileName}
            <FileMeta>
              {humanBytes(f.fileSize)} · {relativeTime(f.createdAt)}
            </FileMeta>
          </FileName>
          <DownloadLink
            href={withImpersonate(
              `/api/documents/attachments/${f.id}`,
              impersonate,
            )}
            download={f.fileName}
          >
            Download
          </DownloadLink>
        </FileRow>
      ))}
    </CardPad>
  );
}

const FileRow = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: ${({ theme }) => theme.space.sm};
  padding: ${({ theme }) => `${theme.space.sm} 0`};
  border-bottom: 1px solid ${({ theme }) => theme.colors.border};
  &:last-child {
    border-bottom: none;
  }
`;

const FileName = styled.div`
  font-size: 13px;
  color: ${({ theme }) => theme.colors.text};
  min-width: 0;
  word-break: break-word;
`;

const FileMeta = styled.span`
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: ${({ theme }) => theme.colors.textSubtle};
  margin-left: ${({ theme }) => theme.space.sm};
`;

const DownloadLink = styled(ButtonLink).attrs({
  $variant: "text",
  $size: "xs",
})`
  flex-shrink: 0;
  margin-right: -9px;
`;
