// The profileEnrichmentCheck sub-agent's input: the two load-bearing profile
// slots, verbatim, and the bar they're judged against. Nothing countable is
// derived here — the judge only ever rules on substance, and the length
// pre-gate the caller applies is a rule over this same read (see
// entities/profile/profileInventory.ts).

import {
  readProfileSlots,
  type ProfileBar,
} from "@/server/entities/profile/profileInventory";
import type { ProfileEnrichmentCheckInput } from "@/server/subagents/registry/profileEnrichmentCheck";

export async function loadProfileEnrichmentCheckInput(
  userId: string,
  bar: ProfileBar,
): Promise<ProfileEnrichmentCheckInput> {
  return { inventory: await readProfileSlots(userId), bar };
}
