import { css } from "styled-components";

// State changes ease instead of snapping. For anything that only recolors on
// hover — a row, a card, a link.
export const eased = css`
  transition:
    background-color ${({ theme }) => theme.motion.fast},
    border-color ${({ theme }) => theme.motion.fast},
    color ${({ theme }) => theme.motion.fast},
    opacity ${({ theme }) => theme.motion.fast},
    box-shadow ${({ theme }) => theme.motion.base};
`;

// `eased`, plus a small squash on press that springs back. For controls the
// size of a button or smaller: on a full-width row the same scale moves the
// edges by several pixels and reads as a glitch, so rows stay `eased`.
export const pressable = css`
  transition:
    background-color ${({ theme }) => theme.motion.fast},
    border-color ${({ theme }) => theme.motion.fast},
    color ${({ theme }) => theme.motion.fast},
    opacity ${({ theme }) => theme.motion.fast},
    box-shadow ${({ theme }) => theme.motion.base},
    transform ${({ theme }) => theme.motion.spring};

  &:active:not(:disabled) {
    transform: scale(0.96);
  }

  @media (prefers-reduced-motion: reduce) {
    transition: none;
    &:active:not(:disabled) {
      transform: none;
    }
  }
`;
