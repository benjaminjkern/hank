"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import styled from "styled-components";

import { signOutAction } from "@/app/actions";
import { pressable } from "@/client/components/ui/interaction";
import { tint } from "@/shared/theme";
import { initial } from "@/shared/utils/text";

import type { TopBarUser } from "./TopBar";

const Wrap = styled.div`
  position: relative;
`;

const Trigger = styled.button`
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: 1px solid ${({ theme }) => theme.colors.border};
  background: ${({ theme }) => theme.colors.bgMuted};
  color: ${({ theme }) => theme.colors.text};
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  overflow: hidden;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  ${pressable}

  &:hover,
  &[aria-expanded="true"] {
    background: ${({ theme }) => theme.colors.bgHover};
    box-shadow: 0 0 0 3px ${({ theme }) => tint(theme.colors.accent, 22)};
  }

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
`;

const Menu = styled.div`
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  min-width: 230px;
  background: ${({ theme }) => theme.colors.bgPanel};
  border: 1px solid ${({ theme }) => theme.colors.border};
  border-radius: ${({ theme }) => theme.radius.lg};
  box-shadow: ${({ theme }) => theme.shadow.lg};
  padding: 6px;
  z-index: 100;
  transform-origin: top right;
  animation: userMenuIn ${({ theme }) => theme.motion.base};

  @keyframes userMenuIn {
    from {
      opacity: 0;
      transform: scale(0.94) translateY(-4px);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    animation: none;
  }
`;

const Identity = styled.div`
  padding: ${({ theme }) => theme.space.sm} ${({ theme }) => theme.space.md}
    ${({ theme }) => theme.space.md};
  border-bottom: 1px solid ${({ theme }) => theme.colors.border};
  margin-bottom: 6px;
`;

const IdentityName = styled.div`
  font-size: 13px;
  font-weight: 600;
  color: ${({ theme }) => theme.colors.text};
`;

const IdentityEmail = styled.div`
  font-size: 12px;
  color: ${({ theme }) => theme.colors.textMuted};
  word-break: break-all;
`;

const Item = styled.button`
  display: block;
  width: 100%;
  text-align: left;
  padding: ${({ theme }) => theme.space.sm} ${({ theme }) => theme.space.md};
  background: transparent;
  border: none;
  color: ${({ theme }) => theme.colors.text};
  font-size: 13px;
  cursor: pointer;
  border-radius: ${({ theme }) => theme.radius.md};
  transition: background-color ${({ theme }) => theme.motion.fast};
  font-family: inherit;

  &:hover {
    background: ${({ theme }) => theme.colors.bgHover};
  }
`;

const ItemLink = styled(Link)`
  display: block;
  width: 100%;
  text-align: left;
  padding: ${({ theme }) => theme.space.sm} ${({ theme }) => theme.space.md};
  color: ${({ theme }) => theme.colors.text};
  font-size: 13px;
  text-decoration: none;
  border-radius: ${({ theme }) => theme.radius.md};
  transition: background-color ${({ theme }) => theme.motion.fast};
  font-family: inherit;

  &:hover {
    background: ${({ theme }) => theme.colors.bgHover};
  }
`;

export function UserMenu({
  user,
  onSendFeedback,
  onShowTerms,
}: {
  user: TopBarUser;
  onSendFeedback: () => void;
  // Null where the instance has no terms; the item is left out.
  onShowTerms: (() => void) | null;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onClick(e: MouseEvent) {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <Wrap ref={wrapRef}>
      <Trigger
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Account menu"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {user.image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={user.image} alt="" />
        ) : (
          initial(user.name || user.email || "?")
        )}
      </Trigger>
      {open ? (
        <Menu role="menu">
          <Identity>
            {user.name ? <IdentityName>{user.name}</IdentityName> : null}
            {user.email ? <IdentityEmail>{user.email}</IdentityEmail> : null}
          </Identity>
          <ItemLink
            href="/settings"
            role="menuitem"
            onClick={() => setOpen(false)}
          >
            Settings
          </ItemLink>
          <Item
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onSendFeedback();
            }}
          >
            Send feedback
          </Item>
          {onShowTerms ? (
            <Item
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onShowTerms();
              }}
            >
              Terms
            </Item>
          ) : null}
          <form action={signOutAction}>
            <Item type="submit" role="menuitem">
              Sign out
            </Item>
          </form>
        </Menu>
      ) : null}
    </Wrap>
  );
}
