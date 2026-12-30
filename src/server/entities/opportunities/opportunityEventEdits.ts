// By-id targeting + single-row edit/delete for OpportunityEvents — the domain
// core behind the edit_opportunity_event and delete_opportunity_event tools.
// Parallel to jobEventEdits: the lookup returns the lead's cached status so
// delete can flag (not auto-recompute) a now-stale status, exactly like the job
// path. Ownership is enforced via the parent Opportunity's userId.
//
// The one cached thing they do keep in step is the lead's next-step date, when
// the event is the booked call it came from: a call moved to Friday that stayed
// due on Tuesday would be asked about before it happened.

import { prisma } from "@/server/db/prisma";
import {
  OpportunityEventType,
  type OpportunityStatus,
} from "@/server/generated/prisma/client";

export type TargetOpportunityEvent = {
  id: string;
  type: OpportunityEventType;
  occurredAt: Date;
  notes: string | null;
  opportunityId: string;
  // This is the booked call the lead's next-step date came from.
  isNextStep: boolean;
};

export type GetOpportunityEventResult =
  | {
      kind: "ok";
      opportunityStatus: OpportunityStatus;
      event: TargetOpportunityEvent;
    }
  | { kind: "not_found" };

// Resolve an OpportunityEvent by its id, scoped to the user (via the parent
// opportunity). A stray / other-user id resolves to not_found.
export async function getOpportunityEventById(
  userId: string,
  eventId: string,
): Promise<GetOpportunityEventResult> {
  const ev = await prisma.opportunityEvent.findFirst({
    where: { id: eventId, opportunity: { userId } },
    select: {
      id: true,
      type: true,
      occurredAt: true,
      notes: true,
      opportunityId: true,
      opportunity: { select: { status: true, nextStepAt: true } },
    },
  });
  if (!ev) return { kind: "not_found" };
  return {
    kind: "ok",
    opportunityStatus: ev.opportunity.status,
    event: {
      id: ev.id,
      type: ev.type,
      occurredAt: ev.occurredAt,
      notes: ev.notes,
      opportunityId: ev.opportunityId,
      isNextStep:
        ev.type === OpportunityEventType.CALL_SCHEDULED &&
        ev.opportunity.nextStepAt?.getTime() === ev.occurredAt.getTime(),
    },
  };
}

export async function editOpportunityEvent(
  event: TargetOpportunityEvent,
  data: { occurredAt?: Date; notes?: string },
): Promise<void> {
  await prisma.$transaction([
    prisma.opportunityEvent.update({
      where: { id: event.id },
      data,
      select: { id: true },
    }),
    ...(event.isNextStep && data.occurredAt
      ? [setNextStep(event.opportunityId, data.occurredAt)]
      : []),
  ]);
}

export async function deleteOpportunityEvent(
  event: TargetOpportunityEvent,
): Promise<void> {
  await prisma.$transaction([
    prisma.opportunityEvent.delete({
      where: { id: event.id },
      select: { id: true },
    }),
    ...(event.isNextStep ? [setNextStep(event.opportunityId, null)] : []),
  ]);
}

function setNextStep(opportunityId: string, nextStepAt: Date | null) {
  return prisma.opportunity.update({
    where: { id: opportunityId },
    data: { nextStepAt },
    select: { id: true },
  });
}
