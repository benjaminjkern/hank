"use client";

import styled from "styled-components";

import { useChatStore } from "@/client/chatStore";

// The page-loading bar: a sliver of accent along the top edge of the window
// while a panel page the user asked for is on its way. Window-wide rather than
// the panel's own, so it shows wherever the click came from — the chat on a
// narrow screen, a stowed panel on a wide one.
export function PanelLoadingBar() {
  const loading = useChatStore((s) => s.panelLoading !== null);
  return (
    <Track
      $active={loading}
      role="progressbar"
      aria-label="Loading page"
      aria-hidden={!loading}
    >
      <Runner $active={loading} />
    </Track>
  );
}

// Above the TopBar (1001), below the hydration overlay (2000).
const Track = styled.div<{ $active: boolean }>`
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  z-index: 1002;
  overflow: hidden;
  pointer-events: none;
  opacity: ${({ $active }) => ($active ? 1 : 0)};
  transition: opacity ${({ theme }) => theme.motion.base};
`;

// Indeterminate: a segment sweeping left to right, over and over. Paused once
// the bar has faded, so nothing animates out of sight.
const Runner = styled.div<{ $active: boolean }>`
  position: absolute;
  top: 0;
  bottom: 0;
  width: 40%;
  border-radius: 999px;
  background: ${({ theme }) => theme.colors.accent};
  animation: panel_loading_sweep 1.1s cubic-bezier(0.4, 0, 0.2, 1) infinite;
  animation-play-state: ${({ $active }) => ($active ? "running" : "paused")};

  @keyframes panel_loading_sweep {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(250%);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    animation: none;
    width: 100%;
  }
`;
