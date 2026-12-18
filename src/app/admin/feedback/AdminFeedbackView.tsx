"use client";

import Link from "next/link";
import styled from "styled-components";

import { Card } from "@/client/components/ui/Card";
import { Pill } from "@/client/components/ui/Pill";
import type { FeedbackSource } from "@/shared/generated/enums";
import { fullDateTime, relativeTime } from "@/shared/utils/date";

export type FeedbackRow = {
  id: string;
  createdAt: string;
  body: string;
  source: FeedbackSource;
  name: string | null;
  email: string | null;
  activeSessionId: string | null;
};

const Page = styled.div`
  min-height: 100vh;
  background: ${({ theme }) => theme.colors.bg};
  color: ${({ theme }) => theme.colors.text};
  padding: ${({ theme }) => theme.space.xxl};
  font-family: ${({ theme }) => theme.font.body};
`;

const Container = styled.div`
  max-width: 760px;
  margin: 0 auto;
`;

const Header = styled.header`
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: ${({ theme }) => theme.space.xl};
`;

const H1 = styled.h1`
  font-size: 22px;
  font-weight: 600;
  margin: 0;
`;

const BackLink = styled(Link)`
  font-size: 13px;
  color: ${({ theme }) => theme.colors.textMuted};
  text-decoration: none;
  &:hover {
    color: ${({ theme }) => theme.colors.text};
  }
`;

const List = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.space.md};
`;

const Entry = styled(Card)`
  padding: ${({ theme }) => theme.space.lg};
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.space.sm};
`;

const Byline = styled.div`
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: ${({ theme }) => theme.space.sm};
  font-size: 12px;
  color: ${({ theme }) => theme.colors.textMuted};
`;

const Who = styled.span`
  font-size: 13px;
  font-weight: 600;
  color: ${({ theme }) => theme.colors.text};
`;

const Spacer = styled.div`
  flex: 1;
`;

const SessionLink = styled(Link)`
  font-weight: 600;
  color: ${({ theme }) => theme.colors.accent};
  text-decoration: none;
  &:hover {
    text-decoration: underline;
  }
`;

// Exactly as written, line breaks included.
const Body = styled.div`
  font-size: 14px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
`;

const Empty = styled.div`
  font-size: 13px;
  color: ${({ theme }) => theme.colors.textSubtle};
  padding: ${({ theme }) => theme.space.lg};
  border: 1px dashed ${({ theme }) => theme.colors.border};
  border-radius: ${({ theme }) => theme.radius.md};
`;

export function AdminFeedbackView({ feedback }: { feedback: FeedbackRow[] }) {
  return (
    <Page>
      <Container>
        <Header>
          <H1>Feedback</H1>
          <BackLink href="/admin">← Back to Admin</BackLink>
        </Header>
        {feedback.length === 0 ? (
          <Empty>Nothing yet.</Empty>
        ) : (
          <List>
            {feedback.map((f) => (
              <Entry key={f.id}>
                <Byline>
                  <Who>{f.name ?? f.email ?? "Unknown"}</Who>
                  {f.name && f.email ? <span>{f.email}</span> : null}
                  <span title={fullDateTime(f.createdAt)}>
                    {relativeTime(f.createdAt)}
                  </span>
                  {f.source === "BUDGET_SPENT" ? (
                    <Pill $tone="accent">at the end of their trial</Pill>
                  ) : null}
                  <Spacer />
                  {f.activeSessionId ? (
                    <SessionLink href={`/admin/session/${f.activeSessionId}`}>
                      their session →
                    </SessionLink>
                  ) : null}
                </Byline>
                <Body>{f.body}</Body>
              </Entry>
            ))}
          </List>
        )}
      </Container>
    </Page>
  );
}
