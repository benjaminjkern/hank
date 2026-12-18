import styled, { css } from "styled-components";

import { tint } from "@/shared/theme";

import { pressable } from "./interaction";

// How loud the button is. `primary` is the one action a surface is asking for;
// `secondary` sits beside it; `ghost` is chrome that should stay quiet until
// hovered; `text` is an inline action in the accent color ("Show more");
// `danger` is destructive and says so before it's pressed.
type ButtonVariant = "primary" | "secondary" | "ghost" | "text" | "danger";
type ButtonSize = "xs" | "sm" | "md" | "lg";

interface ButtonProps {
  $variant?: ButtonVariant;
  $size?: ButtonSize;
}

const sizes = {
  xs: css`
    font-size: 12px;
    padding: 3px 9px;
  `,
  sm: css`
    font-size: 12px;
    padding: 5px 12px;
  `,
  md: css`
    font-size: 13px;
    padding: 8px 16px;
  `,
  lg: css`
    font-size: 14px;
    padding: 11px 22px;
  `,
};

const variants = {
  primary: css`
    background: ${({ theme }) => theme.colors.accent};
    color: ${({ theme }) => theme.colors.onAccent};
    box-shadow: 0 2px 10px ${({ theme }) => tint(theme.colors.accent, 30)};
    &:hover:not(:disabled) {
      background: ${({ theme }) => theme.colors.accentHover};
      box-shadow: 0 4px 16px ${({ theme }) => tint(theme.colors.accent, 42)};
    }
  `,
  secondary: css`
    background: ${({ theme }) => theme.colors.bgMuted};
    color: ${({ theme }) => theme.colors.text};
    border-color: ${({ theme }) => theme.colors.border};
    &:hover:not(:disabled) {
      background: ${({ theme }) => theme.colors.bgHover};
      border-color: ${({ theme }) => theme.colors.borderStrong};
    }
  `,
  ghost: css`
    background: transparent;
    color: ${({ theme }) => theme.colors.textMuted};
    &:hover:not(:disabled) {
      background: ${({ theme }) => theme.colors.bgHover};
      color: ${({ theme }) => theme.colors.text};
    }
  `,
  text: css`
    background: transparent;
    color: ${({ theme }) => theme.colors.accent};
    &:hover:not(:disabled) {
      background: ${({ theme }) => tint(theme.colors.accent, 12)};
    }
  `,
  danger: css`
    background: transparent;
    color: ${({ theme }) => theme.colors.danger};
    border-color: ${({ theme }) => tint(theme.colors.danger, 45)};
    &:hover:not(:disabled) {
      background: ${({ theme }) => tint(theme.colors.danger, 12)};
      border-color: ${({ theme }) => theme.colors.danger};
    }
  `,
};

// The look, separate from the element, so an anchor can wear it with its own
// typing intact — `as="a"` on a styled button loses `href`.
const buttonCss = css<ButtonProps>`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 1px solid transparent;
  border-radius: 999px;
  font-family: inherit;
  font-weight: 600;
  line-height: 1.25;
  text-align: center;
  text-decoration: none;
  cursor: pointer;
  ${pressable}
  ${({ $size = "md" }) => sizes[$size]}
  ${({ $variant = "secondary" }) => variants[$variant]}

  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
    box-shadow: none;
  }
`;

export const Button = styled.button<ButtonProps>`
  ${buttonCss}
`;

export const ButtonLink = styled.a<ButtonProps>`
  ${buttonCss}
`;

// A round, icon-only control: quiet until hovered. Shared as a css block as
// well as a component because some consumers are anchors.
export const iconButtonCss = css<{ $size?: number }>`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: ${({ $size = 28 }) => $size}px;
  height: ${({ $size = 28 }) => $size}px;
  border-radius: 50%;
  background: transparent;
  color: ${({ theme }) => theme.colors.textMuted};
  line-height: 1;
  cursor: pointer;
  ${pressable}

  &:hover:not(:disabled) {
    background: ${({ theme }) => theme.colors.bgHover};
    color: ${({ theme }) => theme.colors.text};
  }
  &:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
`;

export const IconButton = styled.button<{ $size?: number }>`
  ${iconButtonCss}
`;
