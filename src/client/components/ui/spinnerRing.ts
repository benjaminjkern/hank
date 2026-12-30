import { css, keyframes } from "styled-components";

import { tint } from "@/shared/theme";

const spin = keyframes`
  to {
    transform: rotate(360deg);
  }
`;

// A small ring that turns while something is going on. For a marker beside the
// words that say what: give the element a box and this fills it in. With reduced
// motion it holds still, and is still a ring rather than a check.
export const spinnerRing = css`
  box-sizing: border-box;
  border: 1.5px solid ${({ theme }) => tint(theme.colors.accent, 30)};
  border-top-color: ${({ theme }) => theme.colors.accent};
  border-radius: 50%;
  animation: ${spin} 0.8s linear infinite;

  @media (prefers-reduced-motion: reduce) {
    animation: none;
  }
`;
