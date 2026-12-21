import { redirect } from "next/navigation";

import { signIn, auth } from "@/server/platform/auth/config";
import { signInLocally } from "@/server/platform/auth/localSignIn";
import {
  authMode,
  inviteOnly,
  oauthProviders,
} from "@/server/platform/deployment";

import { SignInPanel } from "./SignInPanel";

type SearchParams = Promise<{
  callbackUrl?: string;
  error?: string;
  deleted?: string;
}>;

export default async function SignInPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const session = await auth();
  const params = await searchParams;
  if (session?.user?.id) {
    redirect(params.callbackUrl || "/");
  }

  const callbackUrl = params.callbackUrl || "/";

  async function googleAction() {
    "use server";
    await signIn("google", { redirectTo: callbackUrl });
  }
  async function githubAction() {
    "use server";
    await signIn("github", { redirectTo: callbackUrl });
  }
  // Returns an error string to render rather than throwing: a bad email is a
  // normal outcome here, not an exception. On success it redirects, so the
  // caller never sees a return value.
  async function localAction(formData: FormData): Promise<string | null> {
    "use server";
    const raw = formData.get("email");
    const result = await signInLocally(typeof raw === "string" ? raw : "");
    if (!result.ok) return result.error;
    redirect(callbackUrl);
  }

  return (
    <SignInPanel
      error={params.error}
      // Set by the Settings page's account deletion, which lands here.
      deleted={params.deleted === "1"}
      mode={authMode}
      providers={oauthProviders}
      // A new account can do nothing until an admin lets it in — say so
      // before they sign in, not after.
      inviteOnly={inviteOnly}
      googleAction={googleAction}
      githubAction={githubAction}
      localAction={localAction}
    />
  );
}
