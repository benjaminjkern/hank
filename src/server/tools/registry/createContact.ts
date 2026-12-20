import { z } from "zod";

import {
  createContact,
  type CreatedContact,
} from "@/server/entities/contacts/createContact";
import { resolveCompanyBySlug } from "@/server/entities/resolveBySlug";

import { slugLookupError } from "../lib/slugLookupError";

import type { ToolDef } from "../lib/types";

// The create_contact input shape.
const CONTACT_FIELDS = {
  name: z.string().min(1),
  role: z.string().optional().describe("e.g. 'Recruiter', 'Hiring Manager'."),
  agency: z
    .string()
    .optional()
    .describe(
      "Recruiting agency name (e.g. 'McKenley Talent'). Use for external recruiters; leave empty for in-house.",
    ),
  company: z
    .string()
    .optional()
    .describe(
      "Optional company slug — set only if the contact is in-house at a Company on the watchlist.",
    ),
  email: z.string().optional(),
  phone: z.string().optional(),
  linkedinUrl: z.string().optional(),
  channel: z.string().optional(),
  notes: z.string().optional(),
};

function describe(c: CreatedContact): string {
  const where = c.agency
    ? ` (agency: ${c.agency})`
    : c.companySlug
      ? ` (in-house at ${c.companySlug})`
      : "";
  return `${c.slug ?? c.id} "${c.name}"${where}`;
}

export const createContactTool: ToolDef<{
  name: string;
  role?: string;
  agency?: string;
  company?: string;
  email?: string;
  phone?: string;
  linkedinUrl?: string;
  channel?: string;
  notes?: string;
}> = {
  name: "create_contact",
  affectsViewedState: true,
  description:
    "Create a Contact (recruiter, hiring manager, referrer). `name` is required; everything else is optional. For external recruiters at agencies, store the agency name in `agency` — DO NOT create a Company row for the agency (we only model hiring companies on the watchlist, not the agencies that pitch them). For in-house recruiters at a Company we already track, set `company` (its slug) and leave `agency` empty. `channel` records how they reached you (e.g. 'LinkedIn DM', 'cold email', 'referral via Alex'). Returns the new contact's slug — pass it to create_opportunities or attach_contact_to_opportunity. Check list_contacts first if they may already be saved: a contact with the same full name, email or LinkedIn URL comes back as the existing one rather than a second copy.",
  parser: z.object(CONTACT_FIELDS),
  async handle(input, ctx) {
    const { name, company, ...rest } = input;
    // Resolve the optional company slug to a FK id before writing.
    let companyId: string | undefined;
    if (company) {
      const companyResolved = await resolveCompanyBySlug(ctx.userId, company);
      if (!companyResolved.ok) {
        return slugLookupError(companyResolved);
      }
      companyId = companyResolved.value.id;
    }
    const result = await createContact({
      userId: ctx.userId,
      name,
      companyId,
      ...rest,
    });
    if (result.kind === "existing") {
      return {
        content: `${describe(result.contact)} is already saved (same ${result.matchedOn === "linkedin" ? "LinkedIn URL" : result.matchedOn}), so no new contact was created — use that slug. To add what's new about them, call update_contact on it.`,
      };
    }
    const lines = [`created contact ${describe(result.contact)}`];
    if (result.sameFirstName.length > 0) {
      lines.push(
        `Already saved with the same first name: ${result.sameFirstName.map(describe).join("; ")}. If one of them is this same person, tell the user — contacts can't be merged yet, so use that one from here on.`,
      );
    }
    return { content: lines.join("\n") };
  },
};
