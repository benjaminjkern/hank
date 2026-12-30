// Persist an enrichment onto the global `Job` row. Which columns the extracted
// scalars may fill is a domain rule: entities/jobs/enrichedRoleAttrs.ts.
//
// `enrichedAttributes.backfilled` records which columns the model wrote rather
// than the scraper, as of this enrichment.

import { prisma } from "@/server/db/prisma";
import { fillRoleAttrs } from "@/server/entities/jobs/enrichedRoleAttrs";
import type {
  RoleAttrColumn,
  RoleAttrColumns,
} from "@/server/entities/jobs/roleAttrs";
import type { EnrichScalars } from "@/server/subagents/registry/enrichJob";

export async function applyJobEnrichment(args: {
  job: { id: string } & RoleAttrColumns;
  summary: string;
  scalars: EnrichScalars;
}): Promise<{ backfilled: RoleAttrColumn[] }> {
  const { job, scalars } = args;
  const filled = fillRoleAttrs(job, scalars);
  const backfilled = (Object.keys(filled) as RoleAttrColumn[]).filter(
    (column) => filled[column] !== job[column],
  );

  await prisma.job.update({
    where: { id: job.id },
    data: {
      ...Object.fromEntries(
        backfilled.map((column) => [column, filled[column]]),
      ),
      enrichedSummary: args.summary,
      enrichedAttributes: { ...scalars, backfilled },
    },
  });

  return { backfilled };
}
