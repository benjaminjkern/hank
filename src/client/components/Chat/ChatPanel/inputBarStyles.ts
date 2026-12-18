import styled, { css } from "styled-components";

import { tint } from "@/shared/theme";

// Outer row — just provides breathing room around the pod. The pod itself
// owns the visual chrome (bg, border, radius, focus ring).
export const InputBar = styled.div`
  display: flex;
  align-items: center;
  padding: ${({ theme }) =>
    `${theme.space.xs} ${theme.space.lg} ${theme.space.lg}`};
`;

// The single rounded "pod" that holds attach + textarea + send/stop. One
// shared bg + border + focus-within glow makes the whole input feel like one
// elegant control rather than three loose circles on a flat strip. The
// `$thinking` shimmer rides on the pod (was on the textarea before, where it
// only covered the middle slot) so the working-cue sweep covers the whole
// rounded surface.
export const InputPod = styled.div<{ $thinking: boolean }>`
  flex: 1;
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.xs};
  background: ${({ theme }) => theme.colors.bgMuted};
  border: 1px solid ${({ theme }) => theme.colors.border};
  border-radius: 28px;
  padding: 6px;
  box-shadow: ${({ theme }) => theme.shadow.md};
  transition:
    border-color ${({ theme }) => theme.motion.base},
    box-shadow ${({ theme }) => theme.motion.base};

  &:focus-within {
    border-color: ${({ theme }) => theme.colors.accent};
    box-shadow:
      0 0 0 3px ${({ theme }) => tint(theme.colors.accent, 20)},
      ${({ theme }) => theme.shadow.md};
  }

  ${({ $thinking, theme }) =>
    $thinking
      ? `
    background: linear-gradient(
      90deg,
      ${theme.colors.bgMuted} 0%,
      ${theme.colors.bgHover} 50%,
      ${theme.colors.bgMuted} 100%
    );
    background-size: 200% 100%;
    animation: thinkingPodShimmer 1.8s ease-in-out infinite;
    @keyframes thinkingPodShimmer {
      0%   { background-position: 100% 0; }
      100% { background-position: -100% 0; }
    }
  `
      : ""}
`;

// Flat icon button (attach) inside the pod — no border or solid bg of its
// own; the pod already supplies that. Hover gives just a soft hint.
export const IconButton = styled.button<{ $disabled?: boolean }>`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  flex-shrink: 0;
  color: ${({ theme, $disabled }) =>
    $disabled ? theme.colors.textSubtle : theme.colors.textMuted};
  background: transparent;
  border: none;
  border-radius: 50%;
  cursor: ${({ $disabled }) => ($disabled ? "not-allowed" : "pointer")};
  font-size: 16px;
  transition:
    background-color ${({ theme }) => theme.motion.fast},
    color ${({ theme }) => theme.motion.fast};

  &:hover {
    color: ${({ theme, $disabled }) =>
      $disabled ? theme.colors.textSubtle : theme.colors.text};
    background: ${({ theme, $disabled }) =>
      $disabled ? "transparent" : theme.colors.bgHover};
  }
`;

// Wraps the textarea + the absolutely-positioned hopping HankLogo overlay that
// appears while the agent is streaming. The wrap takes the flex slot so the
// textarea can stay 100%-width inside it without fighting the icon for space.
export const InputWrap = styled.div`
  position: relative;
  flex: 1;
  display: flex;
`;

// The textarea and the ComposerMirror under it must lay text out identically —
// same font, padding, wrapping and scrollbar gutter — or the caret drifts off
// the text the mirror draws. Both take their layout from here and nowhere else.
// (The mirror also carries `data-field-mirror`, which puts it under the same
// narrow-viewport font-size override globals.css applies to form fields.)
const composerTextLayout = css`
  padding: ${({ theme }) => `${theme.space.xs} ${theme.space.sm}`};
  font-size: 14px;
  font-family: inherit;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: break-word;
  scrollbar-gutter: stable;
`;

// Lives inside InputPod, so it has no chrome of its own (no bg, no border, no
// radius). Padding controls the click-target height instead of the visual
// bounds. Its own text is transparent: it keeps the caret, the selection and
// the spellcheck, and ComposerMirror draws the words. While an IME is
// composing it shows its own text again, since the composition underline is
// drawn in the text's color.
export const Input = styled.textarea<{
  $thinking: boolean;
  $composing: boolean;
}>`
  ${composerTextLayout}
  position: relative;
  flex: 1;
  background: transparent;
  border: none;
  color: ${({ theme, $composing }) =>
    $composing ? theme.colors.text : "transparent"};
  caret-color: ${({ theme }) => theme.colors.text};
  resize: none;
  outline: none;
  overflow-y: auto;

  &::selection {
    color: ${({ theme }) => theme.colors.text};
    background: ${({ theme }) => tint(theme.colors.accent, 30)};
  }
  /* iOS paints a disabled field's text with -webkit-text-fill-color, which
     plain color can't override. */
  &:disabled {
    -webkit-text-fill-color: transparent;
    opacity: 1;
  }

  &::placeholder {
    color: ${({ theme }) => theme.colors.textSubtle};
  }

  ${({ $thinking }) =>
    $thinking
      ? `
    &::placeholder {
      animation: thinkingPlaceholder 1.8s ease-in-out infinite;
    }
    @keyframes thinkingPlaceholder {
      0%, 100% { opacity: 0.55; }
      50%      { opacity: 1; }
    }
  `
      : ""}
`;

// The text the composer shows, drawn under the transparent textarea with its
// formatting. Nothing here may change a glyph's width — formatting is color
// and background only — and a bullet is the typed `-` made invisible with a
// "•" laid over the same box.
export const Mirror = styled.div<{ $composing: boolean; $disabled: boolean }>`
  ${composerTextLayout}
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  color: ${({ theme, $disabled }) =>
    $disabled ? theme.colors.textSubtle : theme.colors.text};

  [data-mark] {
    color: ${({ theme }) => theme.colors.textSubtle};
  }
  [data-code] {
    background: ${({ theme }) => tint(theme.colors.text, 10)};
    border-radius: ${({ theme }) => theme.radius.sm};
    box-decoration-break: clone;
    -webkit-box-decoration-break: clone;
  }
  /* A fenced block is one box the width of the field, so its wash runs to the
     edge on every line. vertical-align: top keeps its line box exactly its
     own height. */
  [data-block] {
    display: inline-block;
    width: 100%;
    vertical-align: top;
    background: ${({ theme }) => tint(theme.colors.text, 7)};
    box-shadow: 0 0 0 3px ${({ theme }) => tint(theme.colors.text, 7)};
    border-radius: ${({ theme }) => theme.radius.sm};
  }
  [data-bullet] {
    position: relative;
    color: transparent;
  }
  /* line-height: normal sits the • on the span's own baseline; the field's
     1.5 would drop it by half the leading. */
  [data-bullet]::before {
    content: "•";
    position: absolute;
    inset: 0;
    line-height: normal;
    text-align: center;
    color: ${({ theme }) => theme.colors.text};
  }

  ${({ $composing }) =>
    $composing &&
    css`
      &,
      & * {
        color: transparent;
      }
      [data-bullet]::before {
        content: none;
      }
    `}
`;

export const Send = styled.button<{ $disabled: boolean }>`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  flex-shrink: 0;
  background: ${({ theme, $disabled }) =>
    $disabled ? "transparent" : theme.colors.accent};
  color: ${({ theme, $disabled }) =>
    $disabled ? theme.colors.textSubtle : theme.colors.onAccent};
  border: none;
  border-radius: 50%;
  cursor: ${({ $disabled }) => ($disabled ? "not-allowed" : "pointer")};
  box-shadow: ${({ theme, $disabled }) =>
    $disabled ? "none" : `0 2px 10px ${tint(theme.colors.accent, 35)}`};
  transition:
    background-color ${({ theme }) => theme.motion.fast},
    box-shadow ${({ theme }) => theme.motion.base},
    transform ${({ theme }) => theme.motion.spring};

  &:hover {
    background: ${({ theme, $disabled }) =>
      $disabled ? "transparent" : theme.colors.accentHover};
  }
  /* Keyed on the prop, not :disabled — the button stays enabled so a click
     with nothing typed can still be handled. */
  &:active {
    transform: ${({ $disabled }) => ($disabled ? "none" : "scale(0.9)")};
  }
`;

export const SendIcon = styled.svg`
  width: 16px;
  height: 16px;
  display: block;
`;

// Round button that replaces Send while the agent is streaming. Filled accent
// square icon — "Stop". Clicking it routes through chatStore.stop(), a single
// press that stops the whole run and keeps whatever streamed.
export const StopButton = styled.button`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  flex-shrink: 0;
  background: ${({ theme }) => theme.colors.bgHover};
  color: ${({ theme }) => theme.colors.text};
  border: none;
  border-radius: 50%;
  cursor: pointer;
  position: relative;
  transition:
    background-color ${({ theme }) => theme.motion.fast},
    transform ${({ theme }) => theme.motion.spring};

  &:hover {
    background: ${({ theme }) => theme.colors.borderStrong};
  }
  &:active {
    transform: scale(0.9);
  }
`;

export const StopIcon = styled.svg`
  width: 14px;
  height: 14px;
  display: block;
`;

// Input grows from 1 line up to MAX_LINES; beyond that it scrolls internally.
// Inside the InputPod the textarea has no border (the pod owns the chrome)
// and tighter vertical padding so it sits comfortably alongside the 36px
// icon buttons.
const MAX_INPUT_LINES = 5;
const INPUT_LINE_HEIGHT = 21; // 14px * 1.5
const INPUT_VPAD = 8; // 2 * theme.space.xs (4px each)
export const INPUT_MIN_HEIGHT = INPUT_LINE_HEIGHT + INPUT_VPAD;
export const INPUT_MAX_HEIGHT =
  INPUT_LINE_HEIGHT * MAX_INPUT_LINES + INPUT_VPAD;
