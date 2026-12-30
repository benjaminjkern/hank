// Domain core for creating Job records manually (referrals, email-only postings,
// historical applications, recruiter-pitch batches) — the scrape path is
// upsertScrapedJobs. Shared behind the create_jobs tool: creates each Job + its
// JobInteraction (NEW, or PITCHED when linked to a lead) + the SURFACED seed
// event in one transaction, then mints slugs. Mirror of
// entities/opportunities/createOpportunities.
//
// A posting is one global Job row whoever brought it in, so an item whose link
// is already on file never makes a second one: the user is put on the existing
// role, or, if it is on their list already, told where it stands.
//
// Works purely in ids — resolving the agent's company/opportunity slugs → ids
// and the focused-company fallback are the tool layer's job.

import { prisma } from "@/server/db/prisma";
import {
  EventSource,
  JobEventType,
  JobInteractionStatus,
} from "@/server/generated/prisma/client";

import { findJobsByLink, type LinkedJob } from "./findJobsByLink";
import { mintJobSlugs } from "./jobSlug";
import { roleAttrColumns, type RoleAttrs } from "./roleAttrs";

// One job to create, with the agent's slugs already resolved to ids. `isPitched`
// is derived from opportunityId (a lead-linked role starts PITCHED with no
// SURFACED event). companySlug/companyName ride along for the slug mint + label.
export type CreateJobInput = Partial<RoleAttrs> & {
  companyId: string | null;
  companyName: string | null;
  companySlug: string | null;
  opportunityId: string | null;
  title: string;
  sourceUrl?: string | null;
  rawContent?: string | null;
};

export type CreatedJob = {
  jobId: string;
  slug: string | null;
  title: string;
  companyLabel: string;
  isPitched: boolean;
  opportunityId: string | null;
};

// createManyAndReturn hands rows back in input order — Postgres returns a plain
// multi-row INSERT's RETURNING rows in VALUES order, and that is what every
// `[i]` below relies on to pair a job with its interaction and its slug. Getting
// it wrong would silently attach the wrong role to the wrong row, so the
// assumption is checked rather than trusted: this compares a field we round-trip
// anyway and throws before anything downstream reads a mismatched pair.
function assertAligned(got: string[], want: string[], what: string): void {
  const misaligned =
    got.length !== want.length || got.some((v, i) => v !== want[i]);
  if (misaligned) {
    throw new Error(
      `${what} createManyAndReturn came back out of input order — refusing to pair rows by index`,
    );
  }
}

export async function createJobs(args: {
  userId: string;
  items: CreateJobInput[];
}): Promise<{ created: CreatedJob[]; alreadyOnList: LinkedJob[] }> {
  const { userId } = args;
  const onFile = await findJobsByLink(
    userId,
    args.items.flatMap((item) => (item.sourceUrl ? [item.sourceUrl] : [])),
  );
  const alreadyOnList = [
    ...new Map(
      [...onFile.values()]
        .filter((job) => job.interaction !== null)
        .map((job) => [job.jobId, job]),
    ).values(),
  ];

  // What's left, one item per posting: new roles, and roles on file that this
  // user isn't on yet.
  const seen = new Set(alreadyOnList.map((job) => job.jobId));
  const items: CreateJobInput[] = [];
  const joining: { item: CreateJobInput; job: LinkedJob }[] = [];
  for (const item of args.items) {
    const job = item.sourceUrl ? onFile.get(item.sourceUrl) : undefined;
    const key = job?.jobId ?? item.sourceUrl;
    if (key) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    if (job) joining.push({ item, job });
    else items.push(item);
  }
  if (items.length + joining.length === 0) {
    return { created: [], alreadyOnList };
  }

  const now = new Date();

  // Three statements for any number of jobs, not three per job. Jobs first
  // (their ids are what the interactions reference), then interactions (whose
  // ids the seed events reference) — createManyAndReturn hands both back in
  // input order, so nothing needs a round trip per row to learn an id.
  const created = await prisma.$transaction(async (tx) => {
    const jobs = await tx.job.createManyAndReturn({
      data: items.map((item) => ({
        companyId: item.companyId ?? null,
        companyName: item.companyId ? null : (item.companyName ?? null),
        title: item.title,
        sourceUrl: item.sourceUrl ?? null,
        rawContent: item.rawContent ?? null,
        ...roleAttrColumns(item),
      })),
      select: { id: true, title: true },
    });
    assertAligned(
      jobs.map((j) => j.title),
      items.map((i) => i.title),
      "job",
    );

    const added = [
      ...jobs.map((job, i) => ({
        jobId: job.id,
        title: job.title,
        slug: null as string | null,
        item: items[i],
      })),
      ...joining.map(({ item, job }) => ({
        jobId: job.jobId,
        title: job.title,
        slug: job.slug,
        item,
      })),
    ];
    const jobInteractions = await tx.jobInteraction.createManyAndReturn({
      data: added.map(({ jobId, item }) => ({
        userId,
        jobId,
        status: item.opportunityId
          ? JobInteractionStatus.PITCHED
          : JobInteractionStatus.NEW,
        opportunityId: item.opportunityId,
      })),
      select: { id: true, jobId: true },
    });
    assertAligned(
      jobInteractions.map((ji) => ji.jobId),
      added.map((a) => a.jobId),
      "jobInteraction",
    );

    // Scan-flow / referral roles get a SURFACED seed event; pitched lead roles
    // don't (they enter via the lead, not a board surfacing).
    const seedEvents = jobInteractions
      .filter((_, i) => !added[i].item.opportunityId)
      .map((ji) => ({
        jobInteractionId: ji.id,
        type: JobEventType.SURFACED,
        occurredAt: now,
        source: EventSource.CHAT_EXTRACTED,
      }));
    if (seedEvents.length > 0) {
      await tx.jobEvent.createMany({ data: seedEvents });
    }

    return added.map(({ jobId, title, slug, item }) => ({
      jobId,
      slug,
      title,
      companyLabel: item.companyName ?? "(no company yet)",
      isPitched: !!item.opportunityId,
      opportunityId: item.opportunityId,
    }));
  });

  // Mint slugs AFTER the transaction commits — a collision falls through to the
  // next candidate by attempting the write, which would abort an enclosing
  // transaction. Two statements for the batch; mintJobSlugs owns the race
  // (the unique index still arbitrates, and a lost race drops back to minting
  // one row at a time).
  const slugs = await mintJobSlugs(
    items.map((item, i) => ({
      jobId: created[i].jobId,
      parts: {
        companySlug: item.companySlug,
        companyName: item.companyName,
        title: item.title,
        location: item.location ?? null,
        department: item.department ?? null,
      },
    })),
  );
  created.forEach((c) => (c.slug ??= slugs.get(c.jobId) ?? null));

  return { created, alreadyOnList };
}
