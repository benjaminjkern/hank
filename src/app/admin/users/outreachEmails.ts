import type { FollowUpKind } from "./followUp";

// The emails the admin sends by hand from /admin/users. Each opens in the
// admin's own mail client, addressed and written: coming from a person's own
// address is the point, so nothing here goes through a mail service.
//
// The invite restates shared/terms.ts in the sender's voice. Keep the two in
// step — what the email says is what the account is then asked to agree to.

export type EmailDraft = { subject: string; body: string };

const INVITE_SUBJECT = "You're in: Hank private beta";

function greeting(name: string | null): string {
  const firstName = name?.trim().split(/\s+/)[0];
  return firstName ? `Hi ${firstName},` : "Hi,";
}

export function inviteEmail(to: {
  name: string | null;
  appUrl: string;
}): EmailDraft {
  return {
    subject: INVITE_SUBJECT,
    body: `${greeting(to.name)}

Thanks for signing up for Hank. I've taken you off the waitlist, so you can sign in at ${to.appUrl} and start.

A few things to know, since this is a private beta:

- It's early. Things will break, and I may change things without much notice.
- You get a limited amount of free usage: enough to set up, add some companies, and draft your first applications.
- I use what happens in the beta to make Hank better. That means I can read your conversations with it, and I do. Your résumé and messages are stored on my server and processed by two AI providers, DeepSeek and Anthropic.
- If you want your data deleted, reply to this email and I'll delete it.

You'll be asked to agree to these when you first sign in.

The fastest way to see what it does: upload your résumé, add five companies you'd like to work at, and ask it to draft one application.

In return I'd love your honest feedback. Just reply here; this is my real inbox.
`,
  };
}

export function followUpEmail(
  kind: FollowUpKind,
  to: { name: string | null; callUrl: string | null },
): EmailDraft {
  const subject = `Re: ${INVITE_SUBJECT}`;
  if (kind === "never_used") {
    return {
      subject,
      body: `${greeting(to.name)}

Checking in. If you haven't had a chance to try Hank yet, no pressure. If something got in the way (sign-in, not sure where to start, changed your mind), a one-line reply would help me a lot.
`,
    };
  }
  const call = to.callUrl
    ? `\nIf you'd rather talk it through, here's 20 minutes on my calendar: ${to.callUrl}\n`
    : "";
  return {
    subject,
    body: `${greeting(to.name)}

Thanks for trying Hank. One question: what were you hoping it would do that it didn't? One line is plenty.
${call}`,
  };
}

export function mailtoHref(address: string, draft: EmailDraft): string {
  // Mail clients want CRLF line breaks in a mailto body.
  const body = encodeURIComponent(draft.body.replace(/\n/g, "\r\n"));
  return `mailto:${encodeURIComponent(address)}?subject=${encodeURIComponent(draft.subject)}&body=${body}`;
}
