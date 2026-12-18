// The little markdown the composer formats as you type, and a sent user bubble
// renders the same way: inline code, fenced code blocks, and list bullets. One
// tokenizer for both, so a message looks the same after Send as it did in the
// box.
//
// The segments concatenate back to exactly the input text — the composer's
// mirror depends on it (see ComposerMirror) — so a mark (a backtick run, a
// fence line) is kept beside its body rather than dropped.
export type ComposerMarkdownSegment =
  | { kind: "plain"; text: string }
  | { kind: "bullet"; mark: string }
  | { kind: "code"; mark: string; body: string }
  // `close` is "" while the fence is still open: an unclosed fence runs to the
  // end of the text, as it does in CommonMark, so a block styles as it's typed.
  | { kind: "block"; open: string; body: string; close: string };

const OPENING_FENCE = /^ {0,3}(`{3,})[^`]*$/;
const BULLET = /^([ \t]*)([-*])(?= )/;

export function parseComposerMarkdown(text: string): ComposerMarkdownSegment[] {
  const out: ComposerMarkdownSegment[] = [];
  const lines = text.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const newline = i < lines.length - 1 ? "\n" : "";
    const fence = OPENING_FENCE.exec(line);
    if (!fence) {
      out.push(...parseLine(line));
      if (newline) out.push({ kind: "plain", text: newline });
      i++;
      continue;
    }
    const closeAt = findClosingFence(lines, i + 1, fence[1].length);
    const bodyLines = lines.slice(i + 1, closeAt === -1 ? undefined : closeAt);
    const body = bodyLines.length > 0 ? `\n${bodyLines.join("\n")}` : "";
    if (closeAt === -1) {
      out.push({ kind: "block", open: line, body, close: "" });
      break;
    }
    out.push({
      kind: "block",
      open: line,
      body: `${body}\n`,
      close: lines[closeAt],
    });
    if (closeAt < lines.length - 1) out.push({ kind: "plain", text: "\n" });
    i = closeAt + 1;
  }
  return out;
}

function findClosingFence(lines: string[], from: number, minTicks: number) {
  for (let j = from; j < lines.length; j++) {
    const m = /^ {0,3}(`{3,})[ \t]*$/.exec(lines[j]);
    if (m && m[1].length >= minTicks) return j;
  }
  return -1;
}

// One line outside a fence: a leading list marker, then inline code spans. A
// span opens on a run of N backticks and closes on the next run of exactly N on
// the same line; a run with no partner is literal text.
function parseLine(line: string): ComposerMarkdownSegment[] {
  const out: ComposerMarkdownSegment[] = [];
  let rest = line;
  const bullet = BULLET.exec(line);
  if (bullet) {
    if (bullet[1]) out.push({ kind: "plain", text: bullet[1] });
    out.push({ kind: "bullet", mark: bullet[2] });
    rest = line.slice(bullet[0].length);
  }
  let plainFrom = 0;
  let at = 0;
  while (at < rest.length) {
    if (rest[at] !== "`") {
      at++;
      continue;
    }
    const runEnd = endOfBacktickRun(rest, at);
    const close = findBacktickRun(rest, runEnd, runEnd - at);
    if (close === -1) {
      at = runEnd;
      continue;
    }
    if (at > plainFrom) {
      out.push({ kind: "plain", text: rest.slice(plainFrom, at) });
    }
    const mark = rest.slice(at, runEnd);
    out.push({ kind: "code", mark, body: rest.slice(runEnd, close) });
    at = close + mark.length;
    plainFrom = at;
  }
  if (plainFrom < rest.length) {
    out.push({ kind: "plain", text: rest.slice(plainFrom) });
  }
  return out;
}

function endOfBacktickRun(s: string, from: number) {
  let end = from;
  while (s[end] === "`") end++;
  return end;
}

function findBacktickRun(s: string, from: number, length: number) {
  let at = s.indexOf("`", from);
  while (at !== -1) {
    const end = endOfBacktickRun(s, at);
    if (end - at === length) return at;
    at = s.indexOf("`", end);
  }
  return -1;
}

// A new line typed at the end of a list item carries the list on: the same
// bullet, or the next number. On an item with nothing written, it ends the
// list instead by removing the marker. Returns the edit to make in place of
// the newline, or null when the caret isn't on a list item.
export type ListContinuation = { from: number; to: number; insert: string };

const LIST_ITEM = /^([ \t]*)(?:([-*])|(\d{1,9})([.)])) (.*)$/;

export function continueComposerList(
  text: string,
  caret: number,
): ListContinuation | null {
  const lineStart = text.lastIndexOf("\n", caret - 1) + 1;
  const item = LIST_ITEM.exec(text.slice(lineStart, caret));
  if (!item || isInsideBlock(text, caret)) return null;
  const [, indent, bullet, number, delimiter, words] = item;
  const lineEnd = text.indexOf("\n", caret);
  const afterCaret = text.slice(caret, lineEnd === -1 ? undefined : lineEnd);
  if (words.trim() === "" && afterCaret.trim() === "") {
    return { from: lineStart, to: caret, insert: "" };
  }
  const marker = bullet ?? `${Number(number) + 1}${delimiter}`;
  return { from: caret, to: caret, insert: `\n${indent}${marker} ` };
}

function isInsideBlock(text: string, caret: number) {
  let offset = 0;
  for (const seg of parseComposerMarkdown(text)) {
    const length = segmentText(seg).length;
    if (seg.kind === "block" && offset < caret && caret <= offset + length) {
      return true;
    }
    offset += length;
  }
  return false;
}

export function segmentText(seg: ComposerMarkdownSegment): string {
  switch (seg.kind) {
    case "plain":
      return seg.text;
    case "bullet":
      return seg.mark;
    case "code":
      return seg.mark + seg.body + seg.mark;
    case "block":
      return seg.open + seg.body + seg.close;
  }
}
