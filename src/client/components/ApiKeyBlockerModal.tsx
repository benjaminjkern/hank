"use client";

import { useState, useTransition } from "react";
import styled from "styled-components";

import { saveApiKey, saveDeepseekKey } from "@/app/settings/actions";
import { requestAccessAction } from "@/app/settings/requestAccess";
import { useChatStore, type ApiKeyBlockerReason } from "@/client/chatStore";
import { TermsGate } from "@/client/components/Terms/TermsGate";
import { Button, ButtonLink } from "@/client/components/ui/Button";
import {
  DialogActions,
  DialogBackdrop,
  DialogBody,
  DialogCard,
  DialogNote,
  DialogTitle,
} from "@/client/components/ui/Dialog";
import { TextInput } from "@/client/components/ui/Field";

// Full-viewport hard-blocking modal. Six key-fault reasons across two providers
// map to their own headline + body copy; the inline paste form saves to the
// matching provider (DeepSeek for the three deepseek reasons — the primary chat
// key — Anthropic for the three PDF-reading reasons that arrive via the résumé
// route). On a successful save the chat session is refetched (so the server-side
// hasKey flags flip too) and the blocker is cleared, which unmounts this overlay.
//
// Where an account could bring its own key but doesn't have the server's,
// asking an admin for the server's is the PRIMARY way out and pasting a key is
// the disclosed fallback — most people blocked here have no API key and no
// intention of getting one, so leading with "paste a key" is a dead end for
// them. Which controls appear:
//
//   no server access, own keys off  → none: signing up was the ask, so they're waiting
//   no server access, own keys on   → Request access, with "use your own" beneath it
//   has server access, own keys on  → the paste form (their key, or the server's, failed)
//   has server access, own keys off → none; the instance's key is broken
//
// The two reasons that aren't a key fault go elsewhere: `terms_pending` is the
// TermsGate, and `budget_spent` puts up no modal at all — the chat panel shows
// its notice where the composer was, and the rest of the app stays usable.
const Form = styled.form`
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.space.sm};
`;

const Label = styled.label`
  font-size: 12px;
  font-weight: 600;
  color: ${({ theme }) => theme.colors.textMuted};
`;

const Input = styled(TextInput)`
  font-family: ${({ theme }) => theme.font.mono};
`;

const Submit = styled(Button).attrs({ $variant: "primary" })``;

// Reveals the paste-a-key form. Quiet until hovered, so it reads as the lesser
// of the two ways out next to the filled Request-access control.
const OwnKeyButton = styled(Button).attrs({ $variant: "ghost", $size: "xs" })`
  align-self: flex-start;
  margin-left: -9px;
`;

const SettingsLink = styled(ButtonLink).attrs({
  $variant: "ghost",
  $size: "xs",
})`
  align-self: flex-start;
  margin-left: -9px;
`;

type Copy = { title: string; body: React.ReactNode };

type KeyFaultReason = Exclude<
  ApiKeyBlockerReason,
  "terms_pending" | "budget_spent"
>;

const WAITLIST_COPY: Copy = {
  title: "You're on the waitlist",
  body: (
    <>
      Hank is in private beta, and we&apos;re letting people in a few at a time.
      We&apos;ll email you when you&apos;re in — there&apos;s nothing else you
      need to do.
    </>
  ),
};

const SERVER_KEY_FAULTY_COPY: Copy = {
  title: "Hank is temporarily unavailable",
  body: (
    <>
      The API key this instance runs on isn&apos;t working right now — it may
      have been revoked or run out of credit. Nothing to do on your end; we need
      to sort it out.
    </>
  ),
};

// `rejectedKeyProvider` names the provider whose saved key was found and
// turned down rather than simply absent — otherwise "request access" reads as
// if nothing was tried.
function requestAccessCopy(rejectedKeyProvider: string | null): Copy {
  return {
    title: "Request access to get started",
    body: (
      <>
        {rejectedKeyProvider
          ? `Your saved ${rejectedKeyProvider} key was rejected. `
          : ""}
        Hank is invite-only right now. Request access to join the waitlist, and
        you&apos;ll be able to start the moment you&apos;re let in.
      </>
    ),
  };
}

function copyFor(reason: KeyFaultReason): Copy {
  switch (reason) {
    case "missing":
      return {
        title: "Add your Anthropic API key",
        body: (
          <>
            Hank needs an Anthropic API key to run. Paste yours below — get one
            at{" "}
            <a
              href="https://console.anthropic.com/settings/keys"
              target="_blank"
              rel="noreferrer"
            >
              console.anthropic.com
            </a>
            . The key is encrypted at rest and never logged.
          </>
        ),
      };
    case "invalid":
      return {
        title: "Anthropic rejected your API key",
        body: (
          <>
            The saved key didn&apos;t authenticate — it may have been revoked or
            rotated. Paste a current one to keep chatting.
          </>
        ),
      };
    case "no_credit":
      return {
        title: "Anthropic credit balance is too low",
        body: (
          <>
            Anthropic rejected the request because the account tied to this key
            is out of credit. Top up at{" "}
            <a
              href="https://console.anthropic.com/settings/billing"
              target="_blank"
              rel="noreferrer"
            >
              console.anthropic.com → Billing
            </a>{" "}
            and retry, or paste a key from a funded account below.
          </>
        ),
      };
    case "missing_deepseek":
      return {
        title: "Add your DeepSeek API key",
        body: (
          <>
            Hank runs on DeepSeek. Paste your DeepSeek key below — get one at{" "}
            <a
              href="https://platform.deepseek.com/api_keys"
              target="_blank"
              rel="noreferrer"
            >
              platform.deepseek.com
            </a>
            . The key is encrypted at rest and never logged.
          </>
        ),
      };
    case "invalid_deepseek":
      return {
        title: "DeepSeek rejected your API key",
        body: (
          <>
            The saved key didn&apos;t authenticate — it may have been revoked or
            rotated. Paste a current one to keep chatting.
          </>
        ),
      };
    case "deepseek_no_credit":
      return {
        title: "DeepSeek balance is too low",
        body: (
          <>
            DeepSeek rejected the request because the account tied to this key
            is out of balance. Top up at{" "}
            <a
              href="https://platform.deepseek.com/top_up"
              target="_blank"
              rel="noreferrer"
            >
              platform.deepseek.com
            </a>{" "}
            and retry, or paste a key from a funded account below.
          </>
        ),
      };
  }
}

export function ApiKeyBlockerModal({
  allowUserApiKeys,
  hasServerKeyAccess,
}: {
  allowUserApiKeys: boolean;
  hasServerKeyAccess: boolean;
}) {
  const reason = useChatStore((s) => s.apiKeyBlocker);
  const setApiKeyBlocker = useChatStore((s) => s.setApiKeyBlocker);
  const refetchSession = useChatStore((s) => s.refetchSession);

  const [pasted, setPasted] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [requestState, setRequestState] = useState<"idle" | "sent" | "pending">(
    "idle",
  );
  const [showKeyForm, setShowKeyForm] = useState(false);
  const [pending, startTransition] = useTransition();

  if (!reason || reason === "budget_spent") return null;
  if (reason === "terms_pending") return <TermsGate />;
  // Which provider this block belongs to. The three deepseek reasons save the
  // DeepSeek key (the primary chat credential); the three Anthropic reasons
  // (PDF reading, surfaced via the résumé route) save the Anthropic key. Both are
  // paste-fixable in-modal.
  const isDeepseek =
    reason === "missing_deepseek" ||
    reason === "invalid_deepseek" ||
    reason === "deepseek_no_credit";
  const providerLabel = isDeepseek ? "DeepSeek" : "Anthropic";

  // No server key and no way to bring one: the account is waiting to be let
  // in, and signing up already asked.
  const waitlisted = !hasServerKeyAccess && !allowUserApiKeys;
  // Asking an admin for the server key is the primary way out for an account
  // that could also paste its own — whichever reason fired. Bringing a key is
  // the fallback for people who have one.
  const canRequestAccess = !hasServerKeyAccess && allowUserApiKeys;
  // Nothing the user can do: they already have the server key, it's the one
  // that failed, and this instance won't take a personal one.
  const serverKeyFaulty = hasServerKeyAccess && !allowUserApiKeys;
  const ownKeyRejected = reason !== "missing" && reason !== "missing_deepseek";
  const { title, body } = waitlisted
    ? WAITLIST_COPY
    : serverKeyFaulty
      ? SERVER_KEY_FAULTY_COPY
      : canRequestAccess
        ? requestAccessCopy(ownKeyRejected ? providerLabel : null)
        : copyFor(reason);

  async function onRequestAccess() {
    setError(null);
    const result = await requestAccessAction();
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setRequestState(result.alreadyPending ? "pending" : "sent");
  }

  async function onSubmit(formData: FormData) {
    setError(null);
    const result = isDeepseek
      ? await saveDeepseekKey(formData)
      : await saveApiKey(formData);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    // Pull the fresh session (so the hasKey flags flip server-side too) before
    // dismissing — avoids a one-render flash where the modal closes but the
    // composer is still flagged !canChat.
    await refetchSession();
    setPasted("");
    setApiKeyBlocker(null);
  }

  return (
    <DialogBackdrop
      role="dialog"
      aria-modal="true"
      aria-labelledby="api-key-modal-title"
    >
      <DialogCard>
        <DialogTitle id="api-key-modal-title">{title}</DialogTitle>
        <DialogBody>{body}</DialogBody>

        {canRequestAccess ? (
          requestState === "idle" ? (
            <DialogActions>
              <Submit
                type="button"
                disabled={pending}
                onClick={() => startTransition(() => void onRequestAccess())}
              >
                {pending ? "Sending…" : "Request access"}
              </Submit>
            </DialogActions>
          ) : (
            <DialogNote>
              {requestState === "sent"
                ? "You're on the waitlist. You'll be able to chat as soon as you're approved — no need to ask again."
                : "You're already on the waitlist from an earlier request. You'll be able to chat as soon as you're approved."}
            </DialogNote>
          )
        ) : null}

        {/* The paste form: the whole modal when the user already has server
            access, a disclosed fallback when asking is the primary path. */}
        {allowUserApiKeys && !(canRequestAccess && !showKeyForm) ? (
          <Form action={(fd) => startTransition(() => void onSubmit(fd))}>
            <Label htmlFor="api-key-modal-input">{providerLabel} API key</Label>
            <Input
              id="api-key-modal-input"
              name="apiKey"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={isDeepseek ? "sk-..." : "sk-ant-..."}
              value={pasted}
              onChange={(e) => setPasted(e.target.value)}
              disabled={pending}
              autoFocus
            />
            <DialogNote>
              Validated against {providerLabel} before saving.
            </DialogNote>
            <DialogActions>
              <Submit type="submit" disabled={pending || !pasted.trim()}>
                {pending ? "Validating…" : "Save and continue"}
              </Submit>
            </DialogActions>
            <SettingsLink href="/settings">
              Manage keys in Settings
            </SettingsLink>
          </Form>
        ) : null}

        {allowUserApiKeys && canRequestAccess && !showKeyForm ? (
          <OwnKeyButton type="button" onClick={() => setShowKeyForm(true)}>
            Or use your own {providerLabel} API key
          </OwnKeyButton>
        ) : null}

        {error && <DialogNote $tone="danger">{error}</DialogNote>}
      </DialogCard>
    </DialogBackdrop>
  );
}
