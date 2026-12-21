// Everything the pre-scan job-batch sub-agent needs to bucket one board's
// not-yet-judged roles: the candidate's profile + resume summary, the roles as
// lean metadata rows, and the companies behind them — what each one is (its
// one-line description) and the user's companies/{slug}.md note, the evidence
// the domain skip reads. A company's board has one company; a role search's has
// many, so they are loaded together here rather than once per chunk.
//
// Split out from the procedure so the sub-agent never reads the DB itself — its
// input IS this context, which is what lets a fixture stand alone.

import { prisma } from "@/server/db/prisma";
import {
  ROLE_ATTR_SELECT,
  toRoleAttrs,
} from "@/server/entities/jobs/roleAttrs";
import { boardScopeWhere } from "@/server/entities/jobs/shortlistPool";
import { readMemories, readMemory } from "@/server/entities/memory/store";
import { readResumeBackground } from "@/server/entities/profile/resume";
import type {
  PreScanCompany,
  PreScanLeanJob,
} from "@/server/subagents/registry/preScanJobBatch";
import type { BoardScope } from "@/shared/shortlistBoardScope";

import { preScanPoolWhere } from "./pool";

// A lean row plus the jobId the caller maps verdicts back onto. The jobId is
// deliberately NOT part of `PreScanLeanJob` — the model never sees it.
export type PreScanCandidateJob = PreScanLeanJob & { id: string };

export type PreScanContext = {
  companies: PreScanCompany[];
  profile: string | null;
  resume: string;
  jobs: PreScanCandidateJob[];
};

export async function loadPreScanContext(args: {
  userId: string;
  scope: BoardScope;
}): Promise<PreScanContext> {
  const [profile, resume, rows] = await Promise.all([
    readMemory(args.userId, "profile.md"),
    readResumeBackground(args.userId),
    prisma.jobInteraction.findMany({
      where: {
        userId: args.userId,
        ...boardScopeWhere(args.scope),
        ...preScanPoolWhere(),
      },
      select: {
        job: {
          select: {
            id: true,
            title: true,
            companyName: true,
            ...ROLE_ATTR_SELECT,
            attributes: true,
            enrichedAttributes: true,
            company: {
              select: { name: true, slug: true, description: true },
            },
          },
        },
      },
    }),
  ]);

  // A role names its company by the company's name; a job with no company row
  // (none reach a board today) falls back to the name it was scraped with.
  const jobs: PreScanCandidateJob[] = rows.map(({ job }) => ({
    id: job.id,
    title: job.title,
    company: job.company?.name ?? job.companyName ?? "Unknown company",
    ...toRoleAttrs(job),
    attributes: job.attributes,
    enrichedAttributes: job.enrichedAttributes,
  }));

  const companyRows = new Map(
    rows.flatMap(({ job }) =>
      job.company ? [[job.company.name, job.company]] : [],
    ),
  );
  const notePathByName = new Map(
    [...companyRows.values()].map((c) => [c.name, `companies/${c.slug}.md`]),
  );
  const notes = await readMemories(args.userId, [...notePathByName.values()]);

  const companies: PreScanCompany[] = [
    ...new Set(jobs.map((j) => j.company)),
  ].map((name) => {
    const notePath = notePathByName.get(name) ?? null;
    return {
      name,
      description: companyRows.get(name)?.description ?? null,
      note: notePath ? (notes.get(notePath) ?? null) : null,
      notePath,
    };
  });

  return { companies, profile, resume, jobs };
}
