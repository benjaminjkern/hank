"use server";

// App-wide server actions — the ones not owned by a single route (route-owned
// actions sit beside their page, e.g. settings/actions.ts). Client components
// import server actions from src/app, never from src/server.

import { acceptTerms } from "@/server/platform/auth/acceptTerms";
import { signOut } from "@/server/platform/auth/config";
import { getCurrentUser } from "@/server/platform/auth/currentUser";
import {
  submitFeedback,
  type SubmitFeedbackResult,
} from "@/server/platform/feedback/submitFeedback";
import type { FeedbackSource } from "@/shared/generated/enums";

export async function signOutAction() {
  await signOut({ redirectTo: "/signin" });
}

export async function acceptTermsAction(): Promise<void> {
  const user = await getCurrentUser();
  await acceptTerms(user.id);
}

export async function submitFeedbackAction(
  body: string,
  source: FeedbackSource,
): Promise<SubmitFeedbackResult> {
  const user = await getCurrentUser();
  return await submitFeedback(user.id, { body, source });
}
