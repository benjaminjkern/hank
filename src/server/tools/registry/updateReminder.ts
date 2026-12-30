import { z } from "zod";

import { updateReminder } from "@/server/entities/reminders/updateReminder";
import { toolError } from "@/server/platform/agent/toolError";
import { formatEventStamp, parseEventDateTime } from "@/shared/utils/localTime";

import type { ToolDef } from "../lib/types";

export const updateReminderTool: ToolDef<{
  reminderId: string;
  note?: string;
  dueAt?: string;
  done?: true;
}> = {
  name: "update_reminder",
  affectsViewedState: true,
  description:
    "Finish, move or reword a reminder, by its id (from list_reminders, or the # What's come due block). `done: true` takes it off their dashboard for good: use it when the thing is handled, and just as much when it no longer matters. `dueAt` moves it to another day ('push it to Monday').",
  parser: z
    .object({
      reminderId: z.string().min(1),
      note: z.string().trim().min(1).optional().describe("The new wording."),
      dueAt: z
        .string()
        .optional()
        .describe(
          "The new date, ISO 8601 in the user's local time. A bare date unless they gave a clock time.",
        ),
      done: z
        .literal(true)
        .optional()
        .describe("Handled, or no longer needed."),
    })
    .refine((v) => v.note ?? v.dueAt ?? v.done, {
      message: "provide note, dueAt and/or done",
    })
    .refine((v) => !(v.done && v.dueAt), {
      message: "a reminder is either done or moved to a new date, not both",
    }),
  async handle({ reminderId, note, dueAt, done }, ctx) {
    const due = parseEventDateTime(dueAt, ctx.timeZone);
    if (dueAt && !due) {
      return toolError(
        "INVALID_INPUT",
        `dueAt is not a valid ISO date: ${dueAt}`,
        "update_reminder:invalid:bad_date",
      );
    }
    const updated = await updateReminder({
      userId: ctx.userId,
      reminderId,
      patch: { note, dueAt: due ?? undefined, done },
    });
    if (!updated) {
      return toolError(
        "ENTITY_NOT_FOUND",
        `no reminder with id "${reminderId}" — get a current id from list_reminders.`,
        "update_reminder:not_found:reminder",
      );
    }
    return {
      content: done
        ? `done: "${updated.note}" is off their list.`
        : `updated: "${updated.note}" — due ${formatEventStamp(updated.dueAt, ctx.timeZone)}.`,
    };
  },
};
