import styled from "styled-components";

import { TERMS_POINTS } from "@/shared/terms";

// The terms as a list: what the gate asks someone to agree to, and what the
// account menu shows them again afterwards.

const Points = styled.ul`
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.space.md};
`;

const Point = styled.li`
  position: relative;
  padding-left: ${({ theme }) => theme.space.lg};
  font-size: 13px;
  line-height: 1.55;
  color: ${({ theme }) => theme.colors.text};

  &::before {
    content: "";
    position: absolute;
    left: 2px;
    top: 0.62em;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: ${({ theme }) => theme.colors.accent};
  }
`;

export function TermsPoints() {
  return (
    <Points>
      {TERMS_POINTS.map((point) => (
        <Point key={point}>{point}</Point>
      ))}
    </Points>
  );
}
