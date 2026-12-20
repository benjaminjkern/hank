// Domain core for creating a Contact (recruiter / hiring manager / referrer).
// Shared behind the create_contact tool: writes the row and mints its slug.
// Works purely in ids — the agent's company slug → FK id translation is the tool
// layer's job.
//
// A person is saved once. The same full name, email or LinkedIn URL as a
// contact already on file returns that contact instead of a second row — there
// is no way to merge or delete a contact afterwards, so the duplicate has to be
// stopped here. A shared first name alone is only reported back: two recruiters
// called Caleb are common enough that guessing would link the wrong person.

import { prisma } from "@/server/db/prisma";

import { mintContactSlug } from "./contactSlug";

export type CreateContactInput = {
  userId: string;
  name: string;
  // Already resolved from the agent's company slug (in-house contacts only).
  companyId?: string | null;
  role?: string;
  agency?: string;
  email?: string;
  phone?: string;
  linkedinUrl?: string;
  channel?: string;
  notes?: string;
};

export type CreatedContact = {
  id: string;
  name: string;
  slug: string | null;
  agency: string | null;
  companySlug: string | null;
};

export type CreateContactResult =
  | {
      kind: "created";
      contact: CreatedContact;
      // Contacts already on file with the same first name — possibly the same
      // person saved under a shorter or longer name.
      sameFirstName: CreatedContact[];
    }
  | {
      kind: "existing";
      contact: CreatedContact;
      matchedOn: "name" | "email" | "linkedin";
    };

const normalizeName = (s: string) =>
  s.trim().toLowerCase().replace(/\s+/g, " ");
const firstName = (s: string) => normalizeName(s).split(" ")[0];
const normalizeEmail = (s: string) => s.trim().toLowerCase();
const normalizeLinkedin = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, "")
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");

export async function createContact(
  input: CreateContactInput,
): Promise<CreateContactResult> {
  const onFile = await prisma.contact.findMany({
    where: {
      userId: input.userId,
      OR: [
        { name: { startsWith: firstName(input.name), mode: "insensitive" } },
        ...(input.email?.trim()
          ? [
              {
                email: {
                  equals: input.email.trim(),
                  mode: "insensitive" as const,
                },
              },
            ]
          : []),
        ...(input.linkedinUrl?.trim()
          ? [
              {
                linkedinUrl: {
                  contains: normalizeLinkedin(input.linkedinUrl),
                  mode: "insensitive" as const,
                },
              },
            ]
          : []),
      ],
    },
    select: CONTACT_SELECT,
  });
  const name = normalizeName(input.name);
  const email = input.email?.trim() ? normalizeEmail(input.email) : null;
  const linkedin = input.linkedinUrl?.trim()
    ? normalizeLinkedin(input.linkedinUrl)
    : null;
  for (const c of onFile) {
    const matchedOn =
      normalizeName(c.name) === name
        ? "name"
        : email && c.email && normalizeEmail(c.email) === email
          ? "email"
          : linkedin &&
              c.linkedinUrl &&
              normalizeLinkedin(c.linkedinUrl) === linkedin
            ? "linkedin"
            : null;
    if (matchedOn) {
      return { kind: "existing", contact: toCreatedContact(c), matchedOn };
    }
  }
  const sameFirstName = onFile
    .filter((c) => firstName(c.name) === firstName(input.name))
    .map(toCreatedContact);

  const contact = await prisma.contact.create({
    data: {
      userId: input.userId,
      name: input.name,
      role: input.role,
      agency: input.agency,
      email: input.email,
      phone: input.phone,
      linkedinUrl: input.linkedinUrl,
      channel: input.channel,
      notes: input.notes,
      ...(input.companyId ? { companyId: input.companyId } : {}),
    },
    select: {
      id: true,
      name: true,
      agency: true,
      company: { select: { slug: true } },
    },
  });
  // Mint the slug after the row exists (retry-on-collision, so outside any tx).
  const slug = await mintContactSlug(contact.id, contact.name);
  return {
    kind: "created",
    contact: {
      id: contact.id,
      name: contact.name,
      slug,
      agency: contact.agency,
      companySlug: contact.company?.slug ?? null,
    },
    sameFirstName,
  };
}

const CONTACT_SELECT = {
  id: true,
  name: true,
  slug: true,
  email: true,
  linkedinUrl: true,
  agency: true,
  company: { select: { slug: true } },
} as const;

function toCreatedContact(c: {
  id: string;
  name: string;
  slug: string | null;
  agency: string | null;
  company: { slug: string | null } | null;
}): CreatedContact {
  return {
    id: c.id,
    name: c.name,
    slug: c.slug,
    agency: c.agency,
    companySlug: c.company?.slug ?? null,
  };
}
