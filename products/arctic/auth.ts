import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import authConfig, { basePathAuthConfig } from "@/auth.config";
import { signInProviders } from "@/lib/signin-providers";
import { authorizePassword } from "@/lib/password-accounts";
import { clientIp } from "@/lib/password-lockout";
import { addressAdmitted } from "@/lib/email-domains";
import { createAuth } from "@codefox/shared/auth";
import { policyFromEnv } from "@codefox/shared/tenancy";
import { dbTenancyStore } from "@/lib/tenancy-store";
import { reportIdentityLink } from "@/lib/access";
import { refreshSessionToken } from "@/lib/session-refresh";
import { admitIdentity } from "@/lib/admission";
import { admissionMode } from "@/lib/deployment";
import { EXTERNAL_DIRECTORY_SESSION_MAX_AGE_SECONDS, sessionPastExternalDirectoryLimit } from "@/lib/directory";
import { currentExternalDirectory } from "@/lib/directory-server";

/**
 * `RECALL_AUTH_IMPL=shared` signs in through `@codefox/shared/auth`; anything else runs the callbacks here.
 * Invite-only admission always runs these: `shared` never calls `admitIdentity`, so it would let a sign-in
 * past the invitation and deactivation checks. The domain allowlist is skipped there too, or it would refuse a
 * teammate invited from another domain.
 */
/** Registered here and not in the edge-safe `auth.config.ts`, because `authorize` reads the database. */
function passwordProvider() {
  return Credentials({
    id: "credentials",
    name: "Email and password",
    credentials: { email: { type: "email" }, password: { type: "password" } },
    async authorize(credentials, request) {
      const result = await authorizePassword({
        email: String(credentials?.email ?? ""),
        password: String(credentials?.password ?? ""),
        ip: clientIp(request.headers),
      });
      if (!result.ok) return null;
      const u = result.user;
      return { id: u.id, email: u.email, name: u.name ?? null, image: u.image ?? null };
    },
  });
}

function legacyAuth() {
  return NextAuth({
    ...authConfig,
    providers: [...authConfig.providers, ...(signInProviders().password ? [passwordProvider()] : [])],
    session: {
      strategy: "jwt",
      // A day under an external directory, so the renewal goes back through the identity provider's own gate
      // (`lib/directory.ts`).
      ...(currentExternalDirectory() ? { maxAge: EXTERNAL_DIRECTORY_SESSION_MAX_AGE_SECONDS } : {}),
    },
    callbacks: {
      ...authConfig.callbacks,
      async signIn({ profile, account, user }) {
        // `authorizePassword` already applied the domain allowlist, the console's revocation and the org's
        // deactivation.
        if (account?.provider === "credentials") return Boolean(user?.email);
        const email = profile?.email;
        if (!email) return false;
        if (!addressAdmitted(email)) return false;
        // The tenancy model trusts the address, so an unproven one never reaches provisioning.
        if ((profile as { email_verified?: boolean }).email_verified === false) return false;
        const picture = (profile as { picture?: string | null }).picture ?? null;
        // Denied here as well as in `jwt` only so the person sees why: a `jwt` that returns null bounces to /signin
        // with no error. `jwt` keeps its own check, which is what revokes a live session.
        const subject = profile?.sub ?? "";
        const admission = await admitIdentity(
          { email, name: profile.name ?? null, image: picture },
          (userId) => reportIdentityLink(subject, userId),
        );
        return admission.ok;
      },
      async jwt({ token, account }) {
        const refreshed = await refreshSessionToken(token, { signingIn: Boolean(account) });
        // The same absolute day the proxy applies. After the refresh, which stamps `authedAt` on the sign-in itself.
        if (refreshed && currentExternalDirectory() && sessionPastExternalDirectoryLimit(refreshed.authedAt)) return null;
        return refreshed;
      },
      async session({ session, token }) {
        if (session.user) {
          session.user.id = (token.userId as string) ?? "";
          session.user.orgId = (token.orgId as string) ?? "";
          session.user.role = (token.role as "admin" | "member") ?? "member";
        }
        if (typeof token.authedAt === "number") session.authedAt = token.authedAt;
        return session;
      },
    },
  });
}

function sharedAuth() {
  const policy = policyFromEnv();
  return createAuth({
    store: dbTenancyStore(policy),
    policy,
    // The same literal as auth.config.ts: @auth/core needs a secret even when sign-in is off.
    dormantSecret: "recall-dev-dormant-secret",
    ...(Object.keys(basePathAuthConfig).length ? { extend: basePathAuthConfig } : {}),
    // The person sees only a generic sign-in failure, on purpose, so the operator must be told here.
    onLinkBlocked: (email) => {
      console.warn(
        `[auth] refused sign-in for ${email}: the account or its domain belongs to a different organization`,
      );
    },
  });
}

export const { handlers, auth } =
  process.env.RECALL_AUTH_IMPL === "shared" && admissionMode() !== "members" ? sharedAuth() : legacyAuth();
