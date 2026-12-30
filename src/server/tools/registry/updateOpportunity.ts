import { z } from "zod";

import { ALL_LEAD_STATUSES } from "@/server/entities/opportunities/leadInputs";
import {
  updateOpportunity,
  type UpdateOpportunityPatch,
} from "@/server/entities/opportunities/updateOpportunity";
import {
  resolveContactBySlug,
  resolveJobInteractionFromJobSlug,
  resolveOpportunityBySlug,
} from "@/server/entities/resolveBySlug";
import type { OpportunityStatus } from "@/server/generated/prisma/client";
import { toolError } from "@/server/platform/agent/toolError";
import { parseEventDateTime } from "@/shared/utils/localTime";

import { slugLookupError } from "../lib/slugLookupError";

import type { ToolDef } from "../lib/types";

export const updateOpportunityTool: ToolDef<{
  opportunity: string;
  label?: string;
  status?: OpportunityStatus;
  primaryContact?: string | null;
  nextStepAt?: string | null;
  notes?: string;
  closedReason?: string;
  sourceJob?: string | null;
}> = {
  name: "update_opportunity",
  affectsViewedState: true,
  description:
    "Update the **lead-level** fields of an Opportunity (identified by its slug) — label, conversation status, primary contact, nextStepAt, notes, closedReason, source link. Role-level edits (title, company, status) go through update_job / log_job_events on the linked role. Status changes that correspond to an event (call scheduled, next step received, closed) should go through log_opportunity_events so the timeline reflects them. Pass null to clear `primaryContact`, `nextStepAt`, or `sourceJob`. `primaryContact` takes a contact slug; `sourceJob` takes the slug of the role that triggered the inbound.",
  parser: z.object({
    opportunity: z.string().describe("The lead's slug."),
    label: z.string().min(1).optional(),
    status: z
      .enum(ALL_LEAD_STATUSES)
      .optional()
      .describe(
        "Direct status overwrite. Prefer log_opportunity_events for state transitions so the timeline records why.",
      ),
    primaryContact: z
      .string()
      .nullable()
      .optional()
      .describe("Contact slug, or null to clear."),
    nextStepAt: z
      .string()
      .nullable()
      .optional()
      .describe(
        "ISO datetime in the user's local time — include the clock time for a call (e.g. '2026-06-14T14:00'). Null to clear.",
      ),
    notes: z
      .string()
      .optional()
      .describe(
        "REPLACES the lead's whole notes field — it does not append. The result shows what was there before; if any of it should stay, call again with it included. For something that happened, log_opportunity_events is usually the better home.",
      ),
    closedReason: z.string().optional(),
    sourceJob: z
      .string()
      .nullable()
      .optional()
      .describe("Role slug that triggered the inbound, or null to clear."),
  }),
  async handle({ opportunity, ...patch }, ctx) {
    const opportunityResolved = await resolveOpportunityBySlug(
      ctx.userId,
      opportunity,
    );
    if (!opportunityResolved.ok) {
      return slugLookupError(opportunityResolved);
    }
    const opportunityId = opportunityResolved.value.id;

    // Translate the agent's slugs → ids before handing a plain-value patch to
    // the entity layer. Per-field: undefined = leave unchanged, null = clear.
    const resolved: UpdateOpportunityPatch = {
      label: patch.label,
      status: patch.status,
      notes: patch.notes,
      closedReason: patch.closedReason,
    };
    if (patch.nextStepAt !== undefined) {
      const nextStepAt = parseEventDateTime(patch.nextStepAt, ctx.timeZone);
      if (patch.nextStepAt && !nextStepAt) {
        return toolError(
          "INVALID_INPUT",
          `nextStepAt is not a valid ISO date: ${patch.nextStepAt}`,
          "update_opportunity:invalid:bad_date",
        );
      }
      resolved.nextStepAt = nextStepAt;
    }
    if (patch.primaryContact !== undefined) {
      if (patch.primaryContact === null) {
        resolved.primaryContactId = null;
      } else {
        const r = await resolveContactBySlug(ctx.userId, patch.primaryContact);
        if (!r.ok) return slugLookupError(r);
        resolved.primaryContactId = r.value.id;
      }
    }
    if (patch.sourceJob !== undefined) {
      if (patch.sourceJob === null) {
        resolved.sourceJobInteractionId = null;
      } else {
        const r = await resolveJobInteractionFromJobSlug(
          ctx.userId,
          patch.sourceJob,
        );
        if (!r.ok) return slugLookupError(r);
        resolved.sourceJobInteractionId = r.value.jobInteractionId;
      }
    }

    const result = await updateOpportunity({
      userId: ctx.userId,
      opportunityId,
      patch: resolved,
    });
    if (!result.ok) {
      return toolError(
        "ENTITY_NOT_FOUND",
        `(no opportunity found for "${opportunity}")`,
        "update_opportunity:not_found:opportunity",
      );
    }
    if (result.changedFields.length === 0) {
      return { content: "no fields to update" };
    }

    const updated = `updated ${opportunityResolved.value.slug ?? opportunityId} fields: ${result.changedFields.join(", ")}${result.nextStepCleared ? ". Its next-step date had passed, so that was cleared" : ""}`;
    return {
      content: result.replacedNotes
        ? `${updated}\nThe notes were replaced. They previously read:\n${result.replacedNotes}\nIf any of that should stay, call update_opportunity again with it included.`
        : updated,
    };
  },
};
