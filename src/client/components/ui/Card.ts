import styled from "styled-components";

// A surface resting on the page. `overflow: hidden` clips full-bleed children
// (a header row, a hovered list row) to the rounded corners.
export const Card = styled.div`
  border: 1px solid ${({ theme }) => theme.colors.border};
  border-radius: ${({ theme }) => theme.radius.lg};
  background: ${({ theme }) => theme.colors.bgPanel};
  box-shadow: ${({ theme }) => theme.shadow.sm};
  overflow: hidden;
`;
