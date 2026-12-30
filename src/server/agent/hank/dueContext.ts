// Per-turn note of what has come due: reminders, interviews and lead next steps
// whose date is here. Dates arrive without anyone sending a message, so this is
// the only way Hank learns about one — and being told is all that happens: he
// raises it in the reply he was already writing.
//
// It's told again every turn until the item is settled. Whether he has already
// raised it is answered by the conversation he can read, not by a stored flag.

import { loadDueItems } from "@/server/entities/attention";
import {
  dueRoleLabel,
  type DueItem,
  type DueLead,
  type DueRole,
  type ReminderSubject,
} from "@/shared/dueItems";
import { formatEventStamp } from "@/shared/utils/localTime";

export async function loadHankDueContext(
  userId: string,
  timeZone: string | undefined,
): Promise<string | undefined> {
  const items = await loadDueItems(userId);
  if (items.length === 0) return undefined;
  return [
    "# What's come due",
    "These reached their date on their own, and the user may not have noticed. Times are the user's local time.",
    ...items.map((item) => `- ${renderDueItem(item, timeZone)}`),
    "",
    "Raise each one ONCE. If you haven't brought it up yet in this conversation, answer what the user actually said first, then mention it in a sentence as part of the same reply. If you already have, leave it alone unless they pick it up. When a reminder is for something you can do yourself and they asked you to do it, do it. Otherwise say it's time and offer to help, without starting on it. Several at once go in one short mention, not a list of questions. These are already on their dashboard, so don't draw them up as a list there either.",
    "Settle each one when it's dealt with, or it keeps coming up: a reminder with `update_reminder` (`done`, or a new `dueAt` when they want it later); a lead's next step by logging what happened (`log_opportunity_events`) or moving its date; an interview by talking through how it went and logging the outcome (`log_job_events`).",
  ].join("\n");
}

function renderDueItem(item: DueItem, timeZone: string | undefined): string {
  const at = formatEventStamp(new Date(item.at), timeZone);
  switch (item.kind) {
    case "reminder":
      return `Reminder (id=${item.reminderId}), due ${at}: "${item.note}"${item.about ? ` — about ${renderSubject(item.about)}` : ""}`;
    case "next_step":
      return item.passed
        ? `Next step on ${renderLead(item.lead)} was set for ${at}, and nothing has been logged since`
        : `Next step on ${renderLead(item.lead)} is coming up: ${at}`;
    case "interview":
      return `Interview coming up for ${renderRole(item.role)}: ${at}. Offer to help them prepare`;
    case "debrief":
      return `Interview for ${renderRole(item.role)} has happened (${at}) and they haven't told you how it went`;
  }
}

function renderSubject(about: ReminderSubject): string {
  switch (about.kind) {
    case "company":
      return `the company ${about.company.name} (\`${about.company.slug}\`)`;
    case "role":
      return renderRole(about.role);
    case "lead":
      return renderLead(about.lead);
  }
}

function renderRole(role: DueRole): string {
  return `the role ${dueRoleLabel(role)} (\`${role.slug ?? role.jobId}\`, ${role.status})`;
}

function renderLead(lead: DueLead): string {
  return `the lead "${lead.label}" (\`${lead.slug ?? lead.opportunityId}\`, ${lead.status})`;
}
