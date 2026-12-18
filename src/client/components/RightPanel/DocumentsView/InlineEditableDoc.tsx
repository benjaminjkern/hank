"use client";

import { useState } from "react";
import styled from "styled-components";

import { MarkdownEditor } from "@/client/components/ui/MarkdownEditor";
import type { EditableDocKind } from "@/shared/editableDocs";

import type { SaveTone } from "./types";

function saveToneLabel(t: SaveTone): string {
  if (t === "saving") return "Saving…";
  if (t === "saved") return "Saved";
  if (t === "error") return "Save failed";
  return "";
}

// One editable markdown doc, typed straight onto its card. No view/edit mode
// switch — the document is always live and saves when you click away (matching
// the cover-letter / short-answer editors). `label` names the document for a
// screen reader; the sub-page's own title is what a sighted reader sees.
export function InlineEditableDoc({
  label,
  doc,
  value,
  readOnly,
  placeholder,
  onSaved,
}: {
  label: string;
  doc: EditableDocKind;
  value: string;
  readOnly: boolean;
  placeholder: string;
  onSaved: (content: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [savedValue, setSavedValue] = useState(value);
  const [lastSynced, setLastSynced] = useState(value);
  const [focused, setFocused] = useState(false);
  const [tone, setTone] = useState<SaveTone>("idle");

  // Re-sync from the canonical value when it changes externally (another save,
  // an impersonation reload) and we're not mid-edit. Mirrors the artifact
  // editors' adjust-state-during-render sync.
  if (value !== lastSynced) {
    setLastSynced(value);
    if (!focused) {
      setDraft(value);
      setSavedValue(value);
    }
  }

  async function save(content: string) {
    if (content === savedValue) return;
    setTone("saving");
    try {
      const res = await fetch("/api/documents/memory", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ doc, content }),
      });
      if (!res.ok) throw new Error();
      setSavedValue(content);
      onSaved(content);
      setTone("saved");
      setTimeout(() => setTone("idle"), 1500);
    } catch {
      setTone("error");
    }
  }

  return (
    <div>
      {!readOnly && (
        <SaveRow>
          <SaveNote $tone={tone}>{saveToneLabel(tone)}</SaveNote>
        </SaveRow>
      )}
      <MarkdownEditor
        variant="page"
        label={label}
        value={draft}
        readOnly={readOnly}
        placeholder={placeholder}
        minHeight={200}
        onChange={setDraft}
        onFocus={() => setFocused(true)}
        onBlur={(content) => {
          setFocused(false);
          void save(content);
        }}
      />
    </div>
  );
}

// The save state floats in the card's top-right corner rather than holding a
// row open above the document's first line.
const SaveRow = styled.div`
  display: flex;
  justify-content: flex-end;
  height: 0;
`;

const SaveNote = styled.span<{ $tone: SaveTone }>`
  font-size: 11px;
  line-height: 14px;
  transform: translateY(-14px);
  color: ${({ theme, $tone }) =>
    $tone === "error"
      ? theme.colors.danger
      : $tone === "saved"
        ? theme.colors.success
        : theme.colors.textSubtle};
  opacity: ${({ $tone }) => ($tone === "idle" ? 0 : 1)};
  transition: opacity ${({ theme }) => theme.motion.base};
`;
