# Self-hosting Hank

There are two very different situations here, and almost everything on this page
depends on which one you're in:

1. **You're running Hank for yourself.** Your data, your machine, your API key.
   Nothing below is an obligation — read the first section and stop.
2. **You're running Hank for other people**, even a handful of friends. You are
   now storing personal information on their behalf, and the rest of this page
   is the list of things to know before you do.

Hank ships configured for case 1.

## Running it for yourself

The defaults are single-user shaped: you sign in by typing an email (no password,
no OAuth app to register), and every account shares the API key in your `.env`.
That's the fastest path to a working install and it assumes the only person who
can reach the app is you.

It also means the door is open to anyone who can load the page, so those defaults
stop being appropriate the moment the app has a public URL.

If you deploy to a public URL and don't want strangers signing in, see
[Keeping a public deployment closed](#keeping-a-public-deployment-closed).

## What Hank stores about a user

Hank is a job-search assistant, so it accumulates an unusually complete picture
of someone's working life. Even a user who never uploads a résumé will tell it
about compensation expectations, location constraints, visa status, and why they
left their last job — because it asks.

| Data                    | Where it lives                                                    |
| ----------------------- | ----------------------------------------------------------------- |
| Résumé / attachment file bytes | `Resume` and `Attachment` tables — raw bytes in Postgres    |
| Full chat transcripts   | `ChatMessage`                                                      |
| A distilled personal profile | `MemoryNote` — `profile.md`, `resume.md`, `frequent_questions.md`, plus per-company and per-job notes |
| Job-search activity     | `JobInteraction`, `CompanyInteraction`, `JobEvent`, `CompanyEvent` — where they applied and what happened |
| Recruiter contacts       | `Contact`, `Opportunity`                                          |
| LLM API keys            | `User.deepseekKeyEncrypted` / `anthropicKeyEncrypted` — AES-256-GCM encrypted at rest, bound to the owning user (see [SECURITY.md](../SECURITY.md)) |
| OAuth identity          | `User`, `Account` — email, display name, avatar URL               |
| Prompt captures         | `SubAgentRun.input` stores the prompt **as sent to the model**, which includes résumé text and profile details |

That last row is the one people miss: the sub-agent capture table is a debugging
aid that happens to retain a copy of personal content. It's worth knowing about
before you decide how long to keep rows.

## Who can read it

**Admin users can read everything.** `/admin/*` includes a view-session mode that
loads any user's chat session read-only ([docs/admin.md](admin.md)). This is
deliberate — it's how you debug what the agent actually did — but it means the
admin account is a privileged position over every other user's data. Grant
`isAdmin` accordingly.

## Where the data goes

Hank sends user content to third-party APIs. If you run it for other people, this
is the part your users most need told to them:

- **DeepSeek** receives every chat message, and the assembled prompts — which
  include résumé content and profile notes — because it runs the main agent and
  every sub-agent but the PDF reader. It also receives company logo images,
  which are public files fetched from the web.
- **Anthropic** receives the PDFs a user uploads — a résumé, a chat attachment —
  because it reads them.

Which provider runs which call is fixed in code, not configurable — see
[docs/llm-providers.md](llm-providers.md). Consult each provider's current terms
for how they handle API data; don't rely on this page for that.

## What Hank does not have

Stated plainly, because you'd otherwise find out later:

- **No self-serve account deletion.** A user can't delete their own account.
  You can: the **Delete** button on `/admin/users` removes an account and
  everything recorded about its owner in one step, which is how you honour a
  deletion request.
- **No data export.**
- **No retention policy.** Nothing ages out. Transcripts, prompt captures, and
  résumé bytes persist until someone deletes them.
- **No terms of service or privacy policy.** An invite-gated instance shows
  each person a short plain-language notice once, before they can start (see
  below) — that is a disclosure, not a legal document, and an open instance
  shows nothing at all.

None of this matters for a single-user deployment. All of it matters the moment
someone else's data is in your database.

## Keeping a public deployment closed

Three environment variables decide this, and **the defaults are wrong for a
public deployment on purpose** — they're tuned for someone who just cloned the
repo to use it themselves:

| Variable                | Default | What the default means                             |
| ----------------------- | ------- | -------------------------------------------------- |
| `AUTH_MODE`             | `local` | Anyone who loads the page can sign in as any account |
| `SERVER_KEY_BY_DEFAULT` | `true`  | Every account may spend your API key                 |
| `ALLOW_USER_API_KEYS`   | `false` | Users can't bring their own key                      |

Deploy that combination to a public URL and you have an open door with your
credit card behind it. A public instance wants:

```bash
AUTH_MODE="oauth"               # a real identity, not a typed email
SERVER_KEY_BY_DEFAULT="false"   # nobody spends your key until you say so
ALLOW_USER_API_KEYS="false"     # and nobody bypasses that with their own key
```

With `SERVER_KEY_BY_DEFAULT=false`, the per-user `canUseServerKey` column
becomes the invite gate (`pnpm db:seed` grants it to the admin account, so
closing the instance never locks you out of your own deployment):

1. Someone signs in. Their `User` row is created — email, name, avatar.
2. They can't run the agent, so they generate no transcripts, no profile notes,
   and no résumé upload. That's a much smaller footprint than an active account.
3. Signing up was the ask: you get one push notification per new account, the
   blocked chat tells them they're on the waitlist, and there is nothing for
   them to press. (With `ALLOW_USER_API_KEYS=true` a new account might only
   want to use its own key, so there the blocked chat offers a **Request
   access** button instead, and only accounts that press it count as waiting.)
4. You grant it at `/admin/users` — one at a time or a checked batch — where
   the Waiting filter lists everyone you haven't answered and how long each has
   waited.
5. The next time they open the app they're shown what they're agreeing to — it's
   early, usage is limited, you can read their conversations, which AI providers
   see their data, and that you'll delete it on request — and can't start until
   they click **I agree**. The wording lives in
   [src/shared/terms.ts](../src/shared/terms.ts); **read it and make it true for
   your deployment**, and bump `TERMS_VERSION` when you change it so everyone is
   asked again. Admin accounts are never asked.

**A grant comes with a spending limit.** A newly granted account may spend $2 of
your key; after that it can still read everything it made but can't send
another message, and it's asked for feedback instead. Work already running may
go up to $1 past the limit rather than being cut off mid-reply, and nothing
goes further. `/admin/users` shows each account's spend, and lets you change
the limit or switch it off per account. Accounts granted before the limit
existed have none. See [docs/cost.md](cost.md#per-account-budget-on-the-server-key).

**Hank sends no email.** The Invite and Follow up buttons on `/admin/users` open
a draft in your own mail client and note that you sent it. Set
`FEEDBACK_CALL_URL` to a booking link if you want the follow-up draft to offer
a call.

**Setting `ALLOW_USER_API_KEYS=true` opts out of all of that.** Anyone who can
sign in can then use Hank on their own dime without your approval, which means
their personal data lands in your database without you ever deciding to accept
it. That is the configuration that needs a privacy policy and terms of service
of your own.

## If you run Hank for other people

A short list, not legal advice — talk to someone qualified if the stakes warrant
it:

- Publish your own privacy policy and terms. **Don't reuse another deployment's**
  — it names a different operator, a different database, and a different
  retention practice.
- Disclose the third-party processors above by name.
- Decide, and write down, how someone asks you to delete their data — and be
  aware you'll be doing it with SQL.
- Restrict `isAdmin` to people who should be able to read every user's job
  search.
- Read the known limitations in [SECURITY.md](../SECURITY.md), especially the
  outbound-fetch (SSRF) section, before exposing the app to untrusted users.
