import styled from "styled-components";

// A card centered over a dimmed, blurred page — for the few things that take
// over the screen until they're dealt with.
//
// The backdrop sits at 1000, deliberately BELOW the top bar (1001): a dialog
// that blocks the app still leaves Settings and Sign out reachable. A dialog
// that should cover the bar too is rendered inside it, where this z-index is
// relative to the bar's own stacking context.
export const DialogBackdrop = styled.div`
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: ${({ theme }) => theme.space.xl};
  z-index: 1000;
  backdrop-filter: blur(4px);
`;

export const DialogCard = styled.div`
  width: 100%;
  max-width: 480px;
  max-height: 100%;
  overflow-y: auto;
  background: ${({ theme }) => theme.colors.bgPanel};
  border: 1px solid ${({ theme }) => theme.colors.border};
  border-radius: ${({ theme }) => theme.radius.xl};
  padding: ${({ theme }) => theme.space.xxl};
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.space.md};
  box-shadow: ${({ theme }) => theme.shadow.lg};
`;

export const DialogTitle = styled.h2`
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: ${({ theme }) => theme.colors.text};
`;

export const DialogBody = styled.p`
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: ${({ theme }) => theme.colors.textMuted};
  a {
    color: ${({ theme }) => theme.colors.accent};
    text-decoration: underline;
  }
`;

// The row of buttons a dialog ends on.
export const DialogActions = styled.div`
  display: flex;
  gap: ${({ theme }) => theme.space.sm};
  margin-top: ${({ theme }) => theme.space.xs};
`;

// A line under a control: a hint, or what just went wrong.
export const DialogNote = styled.div<{ $tone?: "danger" }>`
  font-size: 12px;
  color: ${({ theme, $tone }) =>
    $tone === "danger" ? theme.colors.danger : theme.colors.textSubtle};
`;
