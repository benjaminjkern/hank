import styled, { css } from "styled-components";

import { tint } from "@/shared/theme";

// What every text field shares. The focus ring is the accent border plus a
// soft halo, matching the chat composer.
const fieldCss = css`
  font-family: inherit;
  font-size: 13px;
  color: ${({ theme }) => theme.colors.text};
  background: ${({ theme }) => theme.colors.bgMuted};
  border: 1px solid ${({ theme }) => theme.colors.border};
  outline: none;
  transition:
    border-color ${({ theme }) => theme.motion.fast},
    background-color ${({ theme }) => theme.motion.fast},
    box-shadow ${({ theme }) => theme.motion.base};

  &::placeholder {
    color: ${({ theme }) => theme.colors.textSubtle};
  }
  &:hover:not(:focus):not(:disabled) {
    border-color: ${({ theme }) => theme.colors.borderStrong};
  }
  &:focus {
    border-color: ${({ theme }) => theme.colors.accent};
    box-shadow: 0 0 0 3px ${({ theme }) => tint(theme.colors.accent, 20)};
  }
`;

// Single-line fields are fully round; multi-line ones take the row radius,
// since a tall pill stops reading as a pill.
export const TextInput = styled.input`
  ${fieldCss}
  border-radius: 999px;
  padding: 8px 14px;
`;

export const Select = styled.select`
  ${fieldCss}
  border-radius: 999px;
  padding: 3px 10px;
  cursor: pointer;
`;

export const TextArea = styled.textarea`
  ${fieldCss}
  width: 100%;
  resize: vertical;
  line-height: 1.55;
  border-radius: ${({ theme }) => theme.radius.md};
  padding: ${({ theme }) => theme.space.md};
`;
