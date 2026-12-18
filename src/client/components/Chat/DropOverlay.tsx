"use client";

import styled from "styled-components";

const Overlay = styled.div`
  position: absolute;
  inset: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: center;
  background: ${({ theme }) => theme.colors.bgPanel}cc;
  border: 2px dashed ${({ theme }) => theme.colors.accent};
  border-radius: ${({ theme }) => theme.radius.lg};
  pointer-events: none;
`;

const Label = styled.div`
  font-size: 14px;
  font-weight: 600;
  color: ${({ theme }) => theme.colors.accent};
`;

export function DropOverlay() {
  return (
    <Overlay>
      <Label>Drop files to attach</Label>
    </Overlay>
  );
}
