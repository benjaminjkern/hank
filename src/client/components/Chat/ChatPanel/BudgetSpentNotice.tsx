import styled from "styled-components";

import { FeedbackForm } from "@/client/components/Feedback/FeedbackForm";
import { Card } from "@/client/components/ui/Card";

// What stands where the composer was once an account's free usage has run out.
// It asks for the one thing the trial was for. Nothing else is taken away: the
// chat above and the whole right panel stay readable.

// The composer's own outer padding, so the notice sits where the input did.
const Slot = styled.div`
  padding: ${({ theme }) =>
    `${theme.space.xs} ${theme.space.lg} ${theme.space.lg}`};
`;

const Notice = styled(Card)`
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.space.md};
  padding: ${({ theme }) => theme.space.lg};
  box-shadow: ${({ theme }) => theme.shadow.md};
`;

const Title = styled.div`
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: ${({ theme }) => theme.colors.text};
`;

const Body = styled.p`
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: ${({ theme }) => theme.colors.textMuted};
`;

export function BudgetSpentNotice() {
  return (
    <Slot>
      <Notice role="status">
        <Title>That&apos;s the end of your free trial</Title>
        <Body>
          Thanks for trying Hank. Everything you set up is still here to look
          through. Before you go: what did you think?
        </Body>
        <FeedbackForm
          source="BUDGET_SPENT"
          placeholder="What worked, what didn't, what you wish it had done…"
        />
      </Notice>
    </Slot>
  );
}
