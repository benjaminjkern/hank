"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import styled from "styled-components";

import { SuggestionCheckbox } from "@/client/components/Chat/widgets/sharedStyles";
import { ConfirmRemoveButton } from "@/client/components/RightPanel/shared/applicationArtifacts";
import { Button, ButtonLink } from "@/client/components/ui/Button";
import { TextInput } from "@/client/components/ui/Field";
import { Pill } from "@/client/components/ui/Pill";
import { Switch } from "@/client/components/ui/Switch";
import {
  fullDateTime,
  relativeAge,
  relativeTime,
  shortDate,
} from "@/shared/utils/date";
import { dollars } from "@/shared/utils/format";
import { nowDate } from "@/shared/utils/now";

import {
  deleteUser,
  grantServerKey,
  revokeServerKey,
  setServerKeyBudget,
  stampEmail,
} from "./actions";
import { followUpEmail, inviteEmail, mailtoHref } from "./outreachEmails";

import type { FollowUpKind } from "./followUp";

export type AdminUserRow = {
  id: string;
  email: string | null;
  name: string | null;
  isAdmin: boolean;
  canUseServerKey: boolean;
  // Since when the account has been waiting to be let in; null when it isn't.
  waitingSince: string | null;
  // Granted, and hasn't agreed to the terms yet — so still can't chat.
  termsPending: boolean;
  // null = no cap.
  budgetUsd: number | null;
  spentUsd: number;
  budgetSpent: boolean;
  lastUsedAt: string | null;
  inviteEmailedAt: string | null;
  followUpEmailedAt: string | null;
  followUpDue: FollowUpKind | null;
  feedbackCount: number;
  keyHint: string | null;
  keyUpdatedAt: string | null;
  createdAt: string;
  // null when the user has no live (non-ended) session yet — e.g. a freshly
  // seeded user who hasn't loaded the app.
  activeSessionId: string | null;
};

type Filter = "all" | "waiting" | "granted" | "followUp";

const FILTERS: {
  key: Filter;
  label: string;
  matches: (u: AdminUserRow) => boolean;
}[] = [
  { key: "all", label: "All", matches: () => true },
  {
    key: "waiting",
    label: "Waiting",
    matches: (u) => u.waitingSince !== null,
  },
  { key: "granted", label: "Granted", matches: (u) => u.canUseServerKey },
  {
    key: "followUp",
    label: "Follow-up due",
    matches: (u) => u.followUpDue !== null,
  },
];

const Page = styled.div`
  min-height: 100vh;
  background: ${({ theme }) => theme.colors.bg};
  color: ${({ theme }) => theme.colors.text};
  padding: ${({ theme }) => theme.space.xxl};
  font-family: ${({ theme }) => theme.font.body};
`;

const Container = styled.div`
  max-width: 1280px;
  margin: 0 auto;
`;

const Header = styled.header`
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: ${({ theme }) => theme.space.lg};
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

const Toolbar = styled.div`
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: ${({ theme }) => theme.space.sm};
  min-height: 40px;
  margin-bottom: ${({ theme }) => theme.space.md};
`;

const Spacer = styled.div`
  flex: 1;
`;

const SelectedCount = styled.span`
  font-size: 13px;
  font-weight: 600;
`;

// On a narrow screen the table scrolls sideways inside its own frame rather
// than widening the page.
const TableFrame = styled.div`
  overflow-x: auto;
  background: ${({ theme }) => theme.colors.bgPanel};
  border: 1px solid ${({ theme }) => theme.colors.border};
  border-radius: ${({ theme }) => theme.radius.lg};
  box-shadow: ${({ theme }) => theme.shadow.sm};
`;

const Table = styled.table`
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
`;

const Th = styled.th`
  text-align: left;
  padding: ${({ theme }) => `${theme.space.sm} ${theme.space.md}`};
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  color: ${({ theme }) => theme.colors.textMuted};
  border-bottom: 1px solid ${({ theme }) => theme.colors.border};
  background: ${({ theme }) => theme.colors.bgMuted};
`;

const Td = styled.td`
  padding: ${({ theme }) => `${theme.space.sm} ${theme.space.md}`};
  border-bottom: 1px solid ${({ theme }) => theme.colors.border};
  vertical-align: middle;

  tr:last-child > & {
    border-bottom: none;
  }
`;

// Controls that belong to one cell, on one line.
const Cluster = styled.div`
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.sm};
  white-space: nowrap;
`;

// A cell's second line, under the thing it qualifies.
const Stack = styled.div`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: ${({ theme }) => theme.space.xs};
  white-space: nowrap;
`;

const Name = styled.div`
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.sm};
  font-weight: 600;
  white-space: nowrap;
`;

const Sub = styled.div`
  font-size: 12px;
  white-space: nowrap;
  color: ${({ theme }) => theme.colors.textMuted};
`;

const Muted = styled.span`
  color: ${({ theme }) => theme.colors.textMuted};
`;

const Dollar = styled.span`
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: ${({ theme }) => theme.colors.textMuted};
`;

const Amount = styled(TextInput)`
  width: 68px;
  padding: 3px 10px;
  text-align: right;
`;

const QuietLink = styled(Link)`
  font-size: 12px;
  font-weight: 600;
  color: ${({ theme }) => theme.colors.accent};
  text-decoration: none;
  &:hover {
    text-decoration: underline;
  }
`;

const Problem = styled.div`
  font-size: 12px;
  color: ${({ theme }) => theme.colors.danger};
`;

function roundCents(usd: number): number {
  return Math.ceil(usd * 100) / 100;
}

function parseBudget(text: string): number | null {
  const usd = Number(text);
  return text.trim() !== "" && Number.isFinite(usd) && usd >= 0 ? usd : null;
}

// A dollar amount that commits when you leave it or press Enter, and snaps
// back if what was typed isn't an amount.
function BudgetInput({
  budgetUsd,
  disabled,
  onCommit,
}: {
  budgetUsd: number;
  disabled: boolean;
  onCommit: (budgetUsd: number) => void;
}) {
  const shown = budgetUsd.toFixed(2);
  return (
    <Dollar>
      $
      <Amount
        // Remount when the saved amount changes, so the box shows what's saved.
        key={shown}
        defaultValue={shown}
        inputMode="decimal"
        aria-label="Budget in dollars"
        disabled={disabled}
        onBlur={(e) => {
          const next = parseBudget(e.target.value);
          if (next === null) e.target.value = shown;
          else if (next !== budgetUsd) onCommit(next);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
      />
    </Dollar>
  );
}

const DELETE_REFUSALS = {
  not_found: "That account is already gone.",
  is_admin: "Remove their admin role first.",
  run_active: "Hank is still working for them — try again in a few minutes.",
};

function UserRow({
  user,
  selected,
  onToggleSelected,
  trialBudgetUsd,
  appUrl,
  callUrl,
}: {
  user: AdminUserRow;
  selected: boolean;
  onToggleSelected: () => void;
  trialBudgetUsd: number;
  appUrl: string;
  callUrl: string | null;
}) {
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const run = (action: () => Promise<unknown>) =>
    startTransition(async () => {
      await action();
    });

  const usedSinceInvite =
    user.inviteEmailedAt !== null &&
    user.lastUsedAt !== null &&
    user.lastUsedAt > user.inviteEmailedAt;
  const followUpKind: FollowUpKind =
    user.followUpDue ?? (usedSinceInvite ? "went_quiet" : "never_used");

  return (
    <tr>
      <Td>
        {user.canUseServerKey ? null : (
          <SuggestionCheckbox
            type="checkbox"
            checked={selected}
            onChange={onToggleSelected}
            aria-label={`Select ${user.email ?? user.name ?? "this account"}`}
          />
        )}
      </Td>
      <Td>
        <Name>
          {user.name ?? user.email ?? "—"}
          {user.isAdmin ? <Pill $tone="accent">admin</Pill> : null}
          {user.keyHint ? (
            <Pill title={user.keyUpdatedAt ?? undefined}>
              own key …{user.keyHint}
            </Pill>
          ) : null}
        </Name>
        <Sub>
          {user.name && user.email ? `${user.email} · ` : ""}
          joined {shortDate(user.createdAt)}
        </Sub>
      </Td>
      <Td>
        <Stack>
          <Switch
            on={user.canUseServerKey}
            label="Access"
            disabled={pending}
            onChange={(next) =>
              run(() =>
                next
                  ? grantServerKey([user.id], trialBudgetUsd)
                  : revokeServerKey(user.id),
              )
            }
          />
          {user.waitingSince ? (
            <Pill
              $tone="accent"
              title={`Since ${fullDateTime(user.waitingSince)}`}
            >
              waiting {relativeAge(new Date(user.waitingSince), nowDate())}
            </Pill>
          ) : null}
          {user.termsPending ? <Pill>terms not agreed</Pill> : null}
        </Stack>
      </Td>
      <Td>
        {user.canUseServerKey ? (
          <Cluster>
            <Switch
              on={user.budgetUsd !== null}
              label="Cap"
              title={
                user.budgetUsd !== null
                  ? "Spend is capped. Click to remove the cap."
                  : `No cap. Click to cap this account at ${dollars(trialBudgetUsd)} more than it has spent.`
              }
              disabled={pending}
              onChange={(next) =>
                run(() =>
                  setServerKeyBudget(
                    user.id,
                    // Capping an account that has already spent starts the
                    // allowance from here, rather than ending its trial on the
                    // spot.
                    next ? roundCents(user.spentUsd + trialBudgetUsd) : null,
                  ),
                )
              }
            />
            {user.budgetUsd !== null ? (
              <>
                <Muted>{dollars(user.spentUsd)} of</Muted>
                <BudgetInput
                  budgetUsd={user.budgetUsd}
                  disabled={pending}
                  onCommit={(budgetUsd) =>
                    run(() => setServerKeyBudget(user.id, budgetUsd))
                  }
                />
                {user.budgetSpent ? (
                  <Pill $tone="danger">trial ended</Pill>
                ) : null}
              </>
            ) : (
              <Muted>{dollars(user.spentUsd)} spent</Muted>
            )}
          </Cluster>
        ) : (
          <Muted>{user.spentUsd > 0 ? dollars(user.spentUsd) : "—"}</Muted>
        )}
      </Td>
      <Td>
        <Stack>
          <Muted title={user.lastUsedAt ? fullDateTime(user.lastUsedAt) : ""}>
            {user.lastUsedAt ? relativeTime(user.lastUsedAt) : "never"}
          </Muted>
          {user.feedbackCount > 0 ? (
            <QuietLink href="/admin/feedback">
              {user.feedbackCount} feedback
            </QuietLink>
          ) : null}
        </Stack>
      </Td>
      <Td>
        <Cluster>
          {!user.canUseServerKey || !user.email || user.isAdmin ? (
            <Muted>—</Muted>
          ) : !user.inviteEmailedAt ? (
            <ButtonLink
              $size="xs"
              href={mailtoHref(
                user.email,
                inviteEmail({ name: user.name, appUrl }),
              )}
              onClick={() => run(() => stampEmail(user.id, "invite", true))}
            >
              Invite
            </ButtonLink>
          ) : user.followUpEmailedAt ? (
            <>
              <Muted title={fullDateTime(user.followUpEmailedAt)}>
                followed up {relativeTime(user.followUpEmailedAt)}
              </Muted>
              <Button
                $variant="ghost"
                $size="xs"
                title="Didn't send it after all? Clear this."
                disabled={pending}
                onClick={() =>
                  run(() => stampEmail(user.id, "followUp", false))
                }
              >
                Undo
              </Button>
            </>
          ) : (
            <>
              <Muted title={fullDateTime(user.inviteEmailedAt)}>
                invited {relativeTime(user.inviteEmailedAt)}
              </Muted>
              {/* Beside the stamp it clears, so it can't read as undoing the
                  follow-up. */}
              <Button
                $variant="ghost"
                $size="xs"
                title="Didn't send the invite after all? Clear this."
                disabled={pending}
                onClick={() => run(() => stampEmail(user.id, "invite", false))}
              >
                Undo
              </Button>
              <ButtonLink
                $size="xs"
                // Filled once the follow-up is due; quiet until then.
                $variant={user.followUpDue ? "primary" : "secondary"}
                href={mailtoHref(
                  user.email,
                  followUpEmail(followUpKind, { name: user.name, callUrl }),
                )}
                onClick={() => run(() => stampEmail(user.id, "followUp", true))}
              >
                Follow up
              </ButtonLink>
            </>
          )}
        </Cluster>
      </Td>
      <Td>
        <Cluster>
          {user.activeSessionId ? (
            <QuietLink href={`/admin/session/${user.activeSessionId}`}>
              session →
            </QuietLink>
          ) : null}
          <Spacer />
          {user.isAdmin ? null : (
            <ConfirmRemoveButton
              hasText
              label="Delete"
              title="Delete this account and everything recorded about its owner"
              prompt="Delete the account and all its data?"
              onRemove={() =>
                startTransition(async () => {
                  const result = await deleteUser(user.id);
                  setProblem(result.ok ? null : DELETE_REFUSALS[result.reason]);
                })
              }
            />
          )}
        </Cluster>
        {problem ? <Problem>{problem}</Problem> : null}
      </Td>
    </tr>
  );
}

export function AdminUsersView({
  users,
  trialBudgetUsd,
  appUrl,
  callUrl,
}: {
  users: AdminUserRow[];
  // What a first grant caps an account at, and what switching a cap on adds.
  trialBudgetUsd: number;
  appUrl: string;
  callUrl: string | null;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [capped, setCapped] = useState(true);
  const [budgetText, setBudgetText] = useState(trialBudgetUsd.toFixed(2));
  const [pending, startTransition] = useTransition();

  const matches =
    FILTERS.find((f) => f.key === filter)?.matches ?? (() => true);
  const visible = users.filter(matches);
  // Only accounts without access can be granted it.
  const selectable = visible.filter((u) => !u.canUseServerKey);
  // A selection outlives a filter change and a grant, so count what's still
  // both selected and grantable.
  const selected = users.filter(
    (u) => selectedIds.has(u.id) && !u.canUseServerKey,
  );
  const allSelected =
    selectable.length > 0 && selectable.every((u) => selectedIds.has(u.id));
  const budgetUsd = capped ? parseBudget(budgetText) : null;
  const budgetInvalid = capped && budgetUsd === null;

  function toggle(id: string) {
    const next = new Set(selectedIds);
    if (!next.delete(id)) next.add(id);
    setSelectedIds(next);
  }

  function toggleAll() {
    const next = new Set(selectedIds);
    for (const u of selectable) {
      if (allSelected) next.delete(u.id);
      else next.add(u.id);
    }
    setSelectedIds(next);
  }

  function grantSelected() {
    startTransition(async () => {
      await grantServerKey(
        selected.map((u) => u.id),
        budgetUsd,
      );
      setSelectedIds(new Set());
    });
  }

  return (
    <Page>
      <Container>
        <Header>
          <H1>Users</H1>
          <BackLink href="/admin">← Back to Admin</BackLink>
        </Header>
        <Toolbar>
          {selected.length === 0 ? (
            FILTERS.map((f) => (
              <Button
                key={f.key}
                type="button"
                $size="sm"
                $variant={f.key === filter ? "primary" : "ghost"}
                aria-pressed={f.key === filter}
                onClick={() => setFilter(f.key)}
              >
                {f.label} {users.filter(f.matches).length}
              </Button>
            ))
          ) : (
            <>
              <SelectedCount>{selected.length} selected</SelectedCount>
              <Switch on={capped} label="Cap" onChange={setCapped} />
              {capped ? (
                <Dollar>
                  $
                  <Amount
                    value={budgetText}
                    inputMode="decimal"
                    aria-label="Trial budget in dollars"
                    onChange={(e) => setBudgetText(e.target.value)}
                  />
                </Dollar>
              ) : null}
              <Spacer />
              <Button
                type="button"
                $variant="ghost"
                onClick={() => setSelectedIds(new Set())}
              >
                Clear
              </Button>
              <Button
                type="button"
                $variant="primary"
                disabled={pending || budgetInvalid}
                onClick={grantSelected}
              >
                {pending ? "Granting…" : "Grant access"}
              </Button>
            </>
          )}
        </Toolbar>
        <TableFrame>
          <Table>
            <thead>
              <tr>
                <Th>
                  {selectable.length > 0 ? (
                    <SuggestionCheckbox
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleAll}
                      aria-label="Select everyone here who doesn't have access"
                    />
                  ) : null}
                </Th>
                <Th>User</Th>
                <Th>Server key</Th>
                <Th>Spend</Th>
                <Th>Last active</Th>
                <Th>Email</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {visible.map((u) => (
                <UserRow
                  key={u.id}
                  user={u}
                  selected={selectedIds.has(u.id)}
                  onToggleSelected={() => toggle(u.id)}
                  trialBudgetUsd={trialBudgetUsd}
                  appUrl={appUrl}
                  callUrl={callUrl}
                />
              ))}
            </tbody>
          </Table>
        </TableFrame>
      </Container>
    </Page>
  );
}
