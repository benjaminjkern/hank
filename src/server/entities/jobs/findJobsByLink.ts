// Which roles on file these posting links belong to, and where this user stands
// on each. Keyed by the link as given; a link with no role behind it is absent.

import { prisma } from "@/server/db/prisma";
import type {
  JobInteractionStatus,
  ProposedVerdict,
} from "@/server/generated/prisma/client";
import { linkVariants } from "@/shared/utils/url";

import { liveVerdict, STANCE_WORDS } from "./boardStance";

export type LinkedJob = {
  jobId: string;
  slug: string | null;
  title: string;
  companyName: string | null;
  // Null when the role is on file but not on this user's list.
  interaction: {
    status: JobInteractionStatus;
    // Set while the role is on an open shortlist board.
    verdict: ProposedVerdict | null;
    // Why it was passed on, held or closed, when that was written down.
    reason: string | null;
  } | null;
};

export async function findJobsByLink(
  userId: string,
  links: string[],
): Promise<Map<string, LinkedJob>> {
  const found = new Map<string, LinkedJob>();
  if (links.length === 0) return found;

  const variantsByLink = new Map(
    links.map((link) => [link, linkVariants(link)]),
  );
  const rows = await prisma.job.findMany({
    where: { sourceUrl: { in: [...variantsByLink.values()].flat() } },
    select: {
      id: true,
      slug: true,
      title: true,
      sourceUrl: true,
      companyName: true,
      company: { select: { name: true } },
      jobInteractions: {
        where: { userId },
        select: {
          status: true,
          agentVerdict: true,
          agentReason: true,
          userVerdict: true,
          closeNote: true,
          deferNote: true,
        },
        take: 1,
      },
    },
  });
  const rowByUrl = new Map(rows.map((r) => [r.sourceUrl, r]));

  for (const [link, variants] of variantsByLink) {
    const row = variants.flatMap((v) => rowByUrl.get(v) ?? [])[0];
    if (!row) continue;
    const interaction = row.jobInteractions[0];
    found.set(link, {
      jobId: row.id,
      slug: row.slug,
      title: row.title,
      companyName: row.company?.name ?? row.companyName,
      interaction: interaction
        ? {
            status: interaction.status,
            verdict: liveVerdict(interaction),
            reason:
              interaction.agentReason ??
              interaction.closeNote ??
              interaction.deferNote,
          }
        : null,
    });
  }
  return found;
}

// One role per line, as the agent reads it.
export function formatLinkedJob(job: LinkedJob): string {
  const { interaction } = job;
  const standing = interaction
    ? [
        interaction.status,
        ...(interaction.verdict
          ? [`marked ${STANCE_WORDS[interaction.verdict]} on the open board`]
          : []),
      ].join(", ")
    : "on file, but not on this user's list";
  const reason = interaction?.reason ? ` — ${interaction.reason}` : "";
  return `- ${job.slug ?? job.jobId} "${job.title}"${job.companyName ? ` at ${job.companyName}` : ""}: ${standing}${reason}`;
}
