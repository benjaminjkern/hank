import { cookies, headers } from "next/headers";

// The cookie Auth.js reads a database session's token from. Written by local
// sign-in and cleared by account deletion, both of which go around Auth.js; if
// a future Auth.js version renames it, both stop working while OAuth sign-in
// keeps going.

// Auth.js picks the `__Secure-` variant when it believes it's on https, from
// the configured URL if there is one and the forwarded proto otherwise. Mirror
// that: guess wrong and the cookie we set is not the cookie auth() reads.
export async function sessionCookieName(): Promise<string> {
  const configuredUrl = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL;
  const secure = configuredUrl
    ? configuredUrl.startsWith("https://")
    : (await headers()).get("x-forwarded-proto") === "https";
  return secure ? "__Secure-authjs.session-token" : "authjs.session-token";
}

export async function setSessionCookie(
  sessionToken: string,
  expires: Date,
): Promise<void> {
  const name = await sessionCookieName();
  (await cookies()).set(name, sessionToken, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: name.startsWith("__Secure-"),
    expires,
  });
}

// For when the Session row is already gone, so Auth.js's signOut — which
// deletes the row first — would log a failure for a sign-out that worked.
export async function clearSessionCookie(): Promise<void> {
  const name = await sessionCookieName();
  (await cookies()).set(name, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: name.startsWith("__Secure-"),
    maxAge: 0,
  });
}
