// What's on the user's plate because of a date: a reminder they set, a meeting
// coming up, an interview to talk through. One list, built by loadDueItems
// (server/entities/attention.ts) and read by the dashboard's Now section, the
// what's-next chooser and Hank's prompt, so none of the three can show something
// the others don't know about.

import type {
  JobInteractionStatus,
  OpportunityStatus,
} from "@/shared/generated/enums";

export type DueRole = {
  jobId: string;
  slug: string | null;
  title: string;
  status: JobInteractionStatus;
  companyName: string | null;
  logoUrl: string | null;
  sourceUrl: string | null;
};

export type DueLead = {
  opportunityId: string;
  slug: string | null;
  label: string;
  status: OpportunityStatus;
};

export type DueCompany = {
  companyId: string;
  slug: string;
  name: string;
  logoUrl: string | null;
  sourceUrl: string | null;
};

// `at` is the item's own moment as an ISO instant: when the reminder is due, or
// when the meeting is or was.
export type DueItem =
  | {
      kind: "reminder";
      at: string;
      reminderId: string;
      note: string;
      about: ReminderSubject | null;
    }
  // A lead's next step (usually a call), from a day ahead until it's settled.
  | { kind: "next_step"; at: string; passed: boolean; lead: DueLead }
  // An interview within the next day.
  | { kind: "interview"; at: string; role: DueRole }
  // An interview that happened and hasn't been talked through.
  | { kind: "debrief"; at: string; role: DueRole };

export type ReminderSubject =
  | { kind: "company"; company: DueCompany }
  | { kind: "role"; role: DueRole }
  | { kind: "lead"; lead: DueLead };

export function dueRoleLabel(role: DueRole): string {
  return role.companyName ? `${role.title} at ${role.companyName}` : role.title;
}

export function reminderSubjectLabel(about: ReminderSubject): string {
  switch (about.kind) {
    case "company":
      return about.company.name;
    case "role":
      return dueRoleLabel(about.role);
    case "lead":
      return about.lead.label;
  }
}

// What a dated item asks of the user, in their words. A reminder has none: its
// note already says it.
export function dueItemPrompt(
  item: Exclude<DueItem, { kind: "reminder" }>,
): string {
  switch (item.kind) {
    case "next_step":
      return item.passed ? "Next step is due" : "Next step coming up";
    case "interview":
      return "Interview coming up";
    case "debrief":
      return "Interview wrapped — how'd it go?";
  }
}
