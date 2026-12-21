// The read model behind the profile gate: what has the user actually told Hank,
// and is it enough for the step they're about to take?
//
// There are two bars, because two steps need different things:
//   search — what they're looking for (the role, where they can work, a pay
//            floor). Enough to find and judge roles. This is what profile
//            intake ends on and what the what's-next chooser needs.
//   apply  — the search bar plus their background, because every application
//            draft is written from it. Checked when an application starts.
//
// The split of labor across this boundary is the point. Everything COUNTABLE
// about the profile — how long a slot is — is decided here, in Postgres, for
// free. The LLM verdict on the other side is handed slot CONTENTS and the bar,
// and nothing else, so it only ever rules on substance ("does this say where
// they can work?"), which is the one question a length check can't answer.
//
// The read, the rules, and the two composed are separate exports because the
// gate asks at two very different cadences — the chat runner runs the composed
// search predicate EVERY turn to pick Hank's prompt body, while the gate already
// holds the slots it loaded for the sub-agent and only needs a rule applied.

import { readMemory } from "@/server/entities/memory/store";

// Length floors for the deterministic pre-gate: "obviously enough", below
// which the LLM decides whether short ≠ missing. profile.md carries double,
// because it holds both what they're looking for and their constraints.
const SHALLOW_THRESHOLD = 80;
const PROFILE_SHALLOW_THRESHOLD = SHALLOW_THRESHOLD * 2;

// Which step the profile has to be ready for. See the header.
export type ProfileBar = "search" | "apply";

// What the gate's judge reads: the two load-bearing slots, verbatim. No
// lengths, no counts, no was-a-file-uploaded flag — see the header.
export type ProfileInventory = {
  profile: string | null;
  resume: string | null;
};

export async function readProfileSlots(
  userId: string,
): Promise<ProfileInventory> {
  const [profile, resume] = await Promise.all([
    readMemory(userId, "profile.md"),
    readMemory(userId, "resume.md"),
  ]);
  return { profile, resume };
}

// Conservative — true only for the obvious "yes"; anything else defers to the
// judge.
//
// An uploaded resume FILE is intentionally not part of either rule (nor of the
// judge's input). What's load-bearing is the written background in resume.md,
// which is populated either by merging an upload in OR by Hank writing what the
// user said in chat.
export function isReadyToSearchByLength(inventory: ProfileInventory): boolean {
  return (inventory.profile ?? "").trim().length >= PROFILE_SHALLOW_THRESHOLD;
}

export function isReadyToApplyByLength(inventory: ProfileInventory): boolean {
  return (
    isReadyToSearchByLength(inventory) &&
    (inventory.resume ?? "").trim().length >= SHALLOW_THRESHOLD
  );
}

export const READY_BY_LENGTH: Record<
  ProfileBar,
  (inventory: ProfileInventory) => boolean
> = {
  search: isReadyToSearchByLength,
  apply: isReadyToApplyByLength,
};

export async function isProfileObviouslyReadyToSearch(
  userId: string,
): Promise<boolean> {
  return isReadyToSearchByLength(await readProfileSlots(userId));
}
