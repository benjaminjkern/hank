"use client";

import Link from "next/link";
import { useState } from "react";
import styled, { css } from "styled-components";

import { useChatStore } from "@/client/chatStore";
import { iconButtonCss } from "@/client/components/ui/Button";
import { pressable } from "@/client/components/ui/interaction";
import { tint } from "@/shared/theme";

import { FeedbackDialog } from "../Feedback/FeedbackDialog";
import { GitHubMark } from "../GitHubMark";
import { HankLogo } from "../HankLogo";
import { TermsDialog } from "../Terms/TermsDialog";

import { ThemeToggle } from "./ThemeToggle";
import { UserMenu } from "./UserMenu";

// Phone breakpoint for the TopBar only — below this the nav pills (Documents +
// Analytics, plus Admin) would push the row wider than the viewport and give
// the whole page a horizontal scrollbar. It's narrower than theme.breakpoints
// .narrow (900px, the panel split) because the bar only overflows on phones.
const PHONE = "560px";

// position+z-index keep the TopBar (and its UserMenu dropdown) above the
// ApiKeyBlockerModal backdrop (z-index 1000) so the user can still reach
// Settings / Sign out / Admin while the key modal is up. The Bar itself
// stays inside the SplitLayout grid row — position: relative just opts it
// into a stacking context.
const Bar = styled.header`
  position: relative;
  z-index: 1001;
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.lg};
  padding: 0 ${({ theme }) => theme.space.lg};
  min-width: 0;
  border-bottom: 1px solid ${({ theme }) => theme.colors.border};
  background: ${({ theme }) => theme.colors.bgPanel};

  // Compact on phones: tighten gaps/padding (the wordmark also hides — see
  // BrandName) so the bar fits on one line without scrolling or wrapping.
  @media (max-width: ${PHONE}) {
    gap: ${({ theme }) => theme.space.sm};
    padding: 0 ${({ theme }) => theme.space.sm};
  }
`;

const Brand = styled.div`
  display: inline-flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.sm};
  flex-shrink: 0;
  font-weight: 700;
  font-size: 16px;
  letter-spacing: -0.01em;
`;

// The "Hank" wordmark next to the logo — dropped on phones to reclaim the
// width the nav pills need. The logo stays as the brand mark.
const BrandName = styled.span`
  @media (max-width: ${PHONE}) {
    display: none;
  }
`;

// Global-nav entry for the Documents view (the app's first persistent nav
// element). A button, not a Link, because the right panel is client-state
// driven — viewDocuments() swaps the panel mode without a route change.
const NavButton = styled.button<{ $active: boolean }>`
  font-size: 13px;
  font-weight: 500;
  padding: 6px 13px;
  border-radius: 999px;
  cursor: pointer;
  flex-shrink: 0;
  white-space: nowrap;
  background: ${({ theme, $active }) =>
    $active ? tint(theme.colors.accent, 14) : "transparent"};
  color: ${({ theme, $active }) =>
    $active ? theme.colors.accent : theme.colors.textMuted};
  ${pressable}

  &:hover {
    background: ${({ theme, $active }) =>
      $active ? tint(theme.colors.accent, 20) : theme.colors.bgHover};
    color: ${({ theme, $active }) =>
      $active ? theme.colors.accent : theme.colors.text};
  }
  @media (max-width: ${PHONE}) {
    padding: 6px 10px;
  }
`;

const Spacer = styled.div`
  flex: 1;
`;

const Right = styled.div`
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.sm};
  flex-shrink: 0;
`;

// The quiet pill the bar's right-hand actions share.
const barPill = css`
  font-size: 12px;
  font-weight: 600;
  padding: 5px 12px;
  border-radius: 999px;
  background: ${({ theme }) => theme.colors.bgMuted};
  color: ${({ theme }) => theme.colors.textMuted};
  ${pressable}

  &:hover {
    background: ${({ theme }) => theme.colors.bgHover};
    color: ${({ theme }) => theme.colors.text};
  }
`;

const AdminLink = styled(Link)`
  ${barPill}
  text-decoration: none;
`;

// Always in reach, so a thought gets written down while it's fresh. Dropped on
// phones, where the bar has no room left — the account menu carries the same
// action there.
const FeedbackButton = styled.button`
  ${barPill}
  cursor: pointer;

  @media (max-width: ${PHONE}) {
    display: none;
  }
`;

// View-source affordance, sharing the ThemeToggle's icon chrome so the two
// sit as a matched pair. Icon-only: the bar is width-constrained on phones,
// and the title carries the meaning.
const SourceLink = styled.a<{ $size?: number }>`
  ${iconButtonCss}
  text-decoration: none;
`;

export interface TopBarUser {
  id: string;
  email: string | null;
  name: string | null;
  image: string | null;
  isAdmin: boolean;
}

export function TopBar({
  user,
  showTerms,
}: {
  user: TopBarUser;
  // Whether this instance has terms to show again (deployment.asksForTerms).
  showTerms: boolean;
}) {
  const panelMode = useChatStore((s) => s.panelMode);
  const viewDocuments = useChatStore((s) => s.viewDocuments);
  const viewAnalytics = useChatStore((s) => s.viewAnalytics);
  const setActivePanel = useChatStore((s) => s.setActivePanel);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [termsOpen, setTermsOpen] = useState(false);

  // Bring the right panel into view: narrow viewports flip to the right tab,
  // wide viewports un-collapse it if the user had it stowed.
  function surfaceRightPanel() {
    setActivePanel("right");
    if (useChatStore.getState().rightCollapsed) {
      useChatStore.getState().toggleRightCollapsed();
    }
  }

  function openDocuments() {
    viewDocuments();
    surfaceRightPanel();
  }

  function openAnalytics() {
    viewAnalytics();
    surfaceRightPanel();
  }

  return (
    <Bar>
      <Brand>
        <HankLogo size={20} />
        <BrandName>Hank</BrandName>
      </Brand>
      <NavButton $active={panelMode === "documents"} onClick={openDocuments}>
        Documents
      </NavButton>
      <NavButton $active={panelMode === "analytics"} onClick={openAnalytics}>
        Analytics
      </NavButton>
      <Spacer />
      <Right>
        <FeedbackButton type="button" onClick={() => setFeedbackOpen(true)}>
          Feedback
        </FeedbackButton>
        {user.isAdmin && <AdminLink href="/admin">Admin</AdminLink>}
        <SourceLink
          href="https://github.com/benjaminjkern/hank"
          target="_blank"
          rel="noreferrer"
          title="Hank is open source — view on GitHub"
          aria-label="Hank is open source — view on GitHub"
        >
          <GitHubMark />
        </SourceLink>
        <ThemeToggle />
        <UserMenu
          user={user}
          onSendFeedback={() => setFeedbackOpen(true)}
          onShowTerms={showTerms ? () => setTermsOpen(true) : null}
        />
      </Right>
      {feedbackOpen ? (
        <FeedbackDialog onClose={() => setFeedbackOpen(false)} />
      ) : null}
      {termsOpen ? <TermsDialog onClose={() => setTermsOpen(false)} /> : null}
    </Bar>
  );
}
