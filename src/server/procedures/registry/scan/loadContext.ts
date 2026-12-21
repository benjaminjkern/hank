import { prisma } from "@/server/db/prisma";
import { readMemories, readMemory } from "@/server/entities/memory/store";
import { readResumeBackground } from "@/server/entities/profile/resume";

// What the match pass weighs every role against: the user, once, and each
// company in the pool. A company's board has one company; a job search's has
// many, so the fan-out loads them all here in one query rather than once per
// sub-agent call.
export type ScanContext = {
  profile: string;
  resume: string;
  companies: Map<string, CompanyScanContext>;
};

export type CompanyScanContext = {
  description: string | null;
  note: string | null;
  notePath: string | null;
};

export async function loadScanContext(
  userId: string,
  companyIds: string[],
): Promise<ScanContext> {
  const companies = await prisma.company.findMany({
    where: { id: { in: [...new Set(companyIds)] } },
    select: { id: true, slug: true, description: true },
  });
  const notePathById = new Map(
    companies.map((c) => [c.id, `companies/${c.slug}.md`]),
  );

  const [profile, resume, notes] = await Promise.all([
    readMemory(userId, "profile.md"),
    readResumeBackground(userId),
    readMemories(userId, [...notePathById.values()]),
  ]);

  return {
    profile: (profile ?? "").trim(),
    resume,
    companies: new Map(
      companies.map((c) => {
        const notePath = notePathById.get(c.id) ?? null;
        return [
          c.id,
          {
            description: c.description,
            note: notePath ? (notes.get(notePath) ?? null) : null,
            notePath,
          },
        ];
      }),
    ),
  };
}
