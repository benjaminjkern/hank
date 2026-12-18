import styled, { css } from "styled-components";

import { tint } from "@/shared/theme";

type Focused = ":focus" | ":focus-within";

// How a text field answers the mouse and the caret: a firmer border under the
// mouse, and the focus ring — the accent border plus a soft halo, matching the
// chat composer — while it's being typed in. `focused` is the selector that
// means "the caret is in here": the field itself, or — for a box that wraps
// its own editable (MarkdownEditor) — anything inside it. Needs a border to
// recolor; the caller supplies it.
export const fieldStatesCss = (focused: Focused) => css`
  outline: none;
  transition:
    border-color ${({ theme }) => theme.motion.fast},
    background-color ${({ theme }) => theme.motion.fast},
    box-shadow ${({ theme }) => theme.motion.base};

  &:hover:not(${focused}):not(:disabled) {
    border-color: ${({ theme }) => theme.colors.borderStrong};
  }
  &${focused} {
    border-color: ${({ theme }) => theme.colors.accent};
    box-shadow: 0 0 0 3px ${({ theme }) => tint(theme.colors.accent, 20)};
  }
`;

// What every text field shares.
export const fieldCss = (focused: Focused) => css`
  font-family: inherit;
  font-size: 13px;
  color: ${({ theme }) => theme.colors.text};
  background: ${({ theme }) => theme.colors.bgMuted};
  border: 1px solid ${({ theme }) => theme.colors.border};
  ${fieldStatesCss(focused)}

  &::placeholder {
    color: ${({ theme }) => theme.colors.textSubtle};
  }
`;

// Single-line fields are fully round; multi-line ones take the row radius,
// since a tall pill stops reading as a pill.
export const TextInput = styled.input`
  ${fieldCss(":focus")}
  border-radius: 999px;
  padding: 8px 14px;
`;

export const Select = styled.select`
  ${fieldCss(":focus")}
  border-radius: 999px;
  padding: 3px 10px;
  cursor: pointer;
`;

export const TextArea = styled.textarea`
  ${fieldCss(":focus")}
  width: 100%;
  resize: vertical;
  line-height: 1.55;
  border-radius: ${({ theme }) => theme.radius.md};
  padding: ${({ theme }) => theme.space.md};
`;
