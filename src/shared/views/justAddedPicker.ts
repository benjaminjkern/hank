// The card that follows a commit which just added work: the roles a role search
// picked, or the companies a discovery round added. It suggests the first one to
// start on and lists the rest — the next step after an add, in place of the
// general what's-next picker. Loaded by server/views/justAddedPicker.ts.
//
// Every row leads with its company: a role search's titles repeat across
// companies, so the company is what tells two of them apart.

export type JustAddedRole = {
  jobId: string;
  title: string;
  companyId: string;
  companyName: string;
  // The company's logo override and board URL; the client derives the logo
  // from them (companyLogoUrl), the same as every other picker row.
  logoUrl: string | null;
  sourceUrl: string | null;
};

export type JustAddedCompany = {
  companyId: string;
  name: string;
  logoUrl: string | null;
  sourceUrl: string | null;
  // What the company does, when the lookup found it.
  description: string | null;
};

export type JustAddedPickerPayload =
  // Strongest pick first.
  | { source: "role_search"; roles: JustAddedRole[] }
  // In the order the discovery list ranked them. `passedCount` says whether the
  // round decided anything when nothing was added, which is what decides
  // whether leaving it files the round away.
  | {
      source: "discovery";
      companies: JustAddedCompany[];
      passedCount: number;
    };
