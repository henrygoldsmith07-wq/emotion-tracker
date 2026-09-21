import "server-only";

/**
 * Auth.js (NextAuth v5) — Google sign-in for Reflect.
 *
 * Reflect had no accounts at all before this. Google is the only provider:
 * there is no legacy password login to preserve, and adding one would mean
 * storing a credential this app has never needed.
 *
 * Sign-in is what makes a device recognisable across sessions. It is NOT what
 * makes reflection content readable: the content is encrypted on the device
 * with the user's vault passphrase before it is ever sent, and this server
 * only ever holds ciphertext. Signing in identifies whose ciphertext a row is.
 *
 * The token carries this app's OWN user id (`token.uid`), never Google's
 * subject, so the sealed snapshot has exactly one owner.
 */
import NextAuth, { type NextAuthConfig } from "next-auth";
import Google from "next-auth/providers/google";
import { findUserById, isDatabaseConfigured, upsertGoogleUser } from "./db";

export const SESSION_MAX_AGE = 30 * 24 * 60 * 60;

/** HTTPS-only cookies except in local development. */
const useSecureCookies = process.env.NODE_ENV === "production";

/**
 * Accounts need both a Google client and somewhere to put the user row. With
 * either missing the app runs exactly as before: local-first, no sign-in
 * button, nothing server-side.
 */
export const googleEnabled =
  Boolean(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET) && isDatabaseConfigured();

export const authConfig: NextAuthConfig = {
  providers: googleEnabled
    ? [
        Google({
          clientId: process.env.AUTH_GOOGLE_ID,
          clientSecret: process.env.AUTH_GOOGLE_SECRET,
          // Identity only. Reflect never calls a Google API for the user, so
          // it asks for no refresh token and no extra scope.
          authorization: {
            params: { scope: "openid email profile", prompt: "select_account" },
          },
        }),
      ]
    : [],
  session: { strategy: "jwt", maxAge: SESSION_MAX_AGE },
  trustHost: true,
  /**
   * Auth.js's own defaults, written out so the session cookie's security
   * properties are visible here rather than implicit in a dependency.
   */
  cookies: {
    sessionToken: {
      // The __Secure- prefix is only legal on an HTTPS cookie, so it is applied
      // exactly when the Secure attribute is.
      name: useSecureCookies ? "__Secure-authjs.session-token" : "authjs.session-token",
      options: { httpOnly: true, sameSite: "lax", path: "/", secure: useSecureCookies },
    },
  },
  callbacks: {
    /**
     * An unverified Google address must never be accepted: accounts link by
     * email, so honouring one would let anyone able to create a Google account
     * with someone else's address claim that person's sealed snapshot. They
     * still could not read it without the passphrase — but they could overwrite
     * it, which is destruction rather than disclosure and just as unacceptable.
     */
    async signIn({ account, profile }) {
      if (account?.provider !== "google") return false;
      return Boolean(profile?.email) && profile?.email_verified === true;
    },

    async jwt({ token, account, profile }) {
      if (account?.provider === "google" && profile?.email) {
        const row = await upsertGoogleUser({
          sub: profile.sub ?? account.providerAccountId,
          email: profile.email,
          name: typeof profile.name === "string" ? profile.name : null,
          image: typeof profile.picture === "string" ? profile.picture : null,
        });
        token.uid = row.id;
        token.email = row.email;
      }
      return token;
    },

    async session({ session, token }) {
      if (session.user && typeof token.uid === "string") session.user.id = token.uid;
      return session;
    },
  },
};

export const { handlers, auth, signIn, signOut } = NextAuth(authConfig);

/**
 * The signed-in user, or null. A JWT outlives the row it names, so the id is
 * resolved every time rather than trusted alone — a deleted account must stop
 * working at once.
 */
export async function sessionUser() {
  const session = await auth();
  const id = session?.user?.id;
  if (!id) return null;
  return findUserById(id);
}
