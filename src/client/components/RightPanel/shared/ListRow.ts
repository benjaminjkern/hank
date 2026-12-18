import styled from "styled-components";

import { eased } from "@/client/components/ui/interaction";

// The stack of rows inside a card. Padded so each row's hover is an inset
// rounded shape, which is what lets the rows go without dividers: spacing
// separates them at rest, the hover shape picks one out.
export const RowList = styled.div`
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px;
`;

// One clickable row: what it is on the left, its status on the right. Left
// padding plus RowList's lands the text on the card header's 16px inset.
export const ListRow = styled.button.attrs({ type: "button" })<{
  $muted?: boolean;
}>`
  width: 100%;
  display: grid;
  grid-template-columns: 1fr auto;
  gap: ${({ theme }) => theme.space.md};
  align-items: baseline;
  padding: 8px 10px;
  border-radius: ${({ theme }) => theme.radius.md};
  background: transparent;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  opacity: ${({ $muted }) => ($muted ? 0.55 : 1)};
  ${eased}

  &:hover {
    background: ${({ theme }) => theme.colors.bgHover};
  }
`;
