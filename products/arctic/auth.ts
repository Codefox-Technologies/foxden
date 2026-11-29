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
 * Full Auth.js (NextAuth v5) config — Google SSO, domain-locked, JWT sessions
 * (no session table).
 *
 * `RECALL_AUTH_IMPL` switches between two independent implementations:
 *
 * - `legacy` (default, and anything unrecognised — same fail-safe rule as the
 *   dormant-secret fallback below): this file's own hand-rolled callbacks,
 *   unchanged from before this switch existed. Spreads the edge-safe
 *   `authConfig` and adds the DB-backed callbacks via `lib/tenancy.ts`.
 * - `shared`: the `@codefox/shared/auth` factory, fed Arctic's own
 *   `dbTenancyStore` (lib/tenancy-store.ts) and a policy built from the
 *   same env vars `lib/tenancy.ts` reads. Exists so Arctic's sign-in can be
 *   proven identical to (and eventually replaced by) the shared
 *   implementation.
 *
 * Nothing here changes for existing deployments: they don't set
 * `RECALL_AUTH_IMPL`, so they stay on `legacy`.
 *
 * Invite-only admission (`ARCTIC_ADMISSION=members`) always runs `legacy`,
 * whatever `RECALL_AUTH_IMPL` says: `shared` never calls `admitIdentity`, so
 * it would let a Google or OIDC sign-in past the invitation check and the
 * deactivation check alike. Under it the domain allowlist is skipped too:
 * membership is the stricter rule, and an allowlist would refuse a teammate
 * invited from another domain before their invitation could be claimed.
 */
/**
 * The built-in email + password door, when `passwordConfigured()` draws it.
 * Registered here and not in the Edge-safe `auth.config.ts`, because
 * `authorize` reads the database. The sign-in screen's own form posts to
 * `/api/auth/password/signin`, which runs the same `authorizePassword`; this
 * provider is the Auth.js-native door to it (`signIn("credentials", …)`).
 */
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
      // A day instead of Auth.js's 30 when the directory is external: the
      // renewal goes back through the identity provider, where the
      // directory's gate runs again — see `lib/directory.ts`.
      ...(currentExternalDirectory() ? { maxAge: EXTERNAL_DIRECTORY_SESSION_MAX_AGE_SECONDS } : {}),
    },
    callbacks: {
      ...authConfig.callbacks,
      async signIn({ profile, account, user }) {
        // The password door: `authorizePassword` already applied the domain
        // allowlist, the console's revocation and the org's deactivation, and
        // there is no identity-provider profile to provision from.
        if (account?.provider === "credentials") return Boolean(user?.email);
        const email = profile?.email;
        if (!email) return false;
        if (!addressAdmitted(email)) return false;
        // The whole tenancy model trusts the address, so an unproven one never
        // reaches provisioning — the same rule as the shared path's signIn.
        if ((profile as { email_verified?: boolean }).email_verified === false) return false;
        const picture = (profile as { picture?: string | null }).picture ?? null;
        // Provision, report the identity link, then apply the console's
        // revocation and the org's own deactivation — `lib/admission.ts`, the
        // same decision the Codefox Auth leg makes.
        //
        // Deny *here* as well as in `jwt`, purely so the person sees why. A
        // `jwt` that returns null destroys the session silently: middleware
        // bounces to /signin with no `error` param, the page re-renders
        // untouched, and the sign-in looks like it did nothing at all.
        // Returning false from `signIn` sends `?error=AccessDenied`, which the
        // sign-in page already has copy for. Same decision, same enforcement
        // mode, same allow/deny set — the only change is that a refusal is
        // legible. `jwt` keeps its own check: that one is what revokes a live
        // session mid-flight, which this never runs again for.
        const subject = profile?.sub ?? "";
        const admission = await admitIdentity(
          { email, name: profile.name ?? null, image: picture },
          (userId) => reportIdentityLink(subject, userId),
        );
        return admission.ok;
      },
      async jwt({ token, account }) {
        // Revocation, deactivation and password changes: `lib/session-refresh.ts`.
        const refreshed = await refreshSessionToken(token, { signingIn: Boolean(account) });
        // A day from sign-in, absolute, under an external directory: the same
        // rule the middleware applies, so auth() and /api/auth/session agree.
        // After the refresh, which stamps `authedAt` on the sign-in itself.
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
    // @auth/core asserts a secret before the `authorized` callback runs, so
    // even dormant middleware needs one. Same literal as auth.config.ts, so
    // switching RECALL_AUTH_IMPL doesn't change dormant-mode behaviour.
    dormantSecret: "recall-dev-dormant-secret",
    // Auth.js's base path and sign-in page under NEXT_PUBLIC_BASE_PATH (auth.config.ts); nothing without one.
    ...(Object.keys(basePathAuthConfig).length ? { extend: basePathAuthConfig } : {}),
    // Arctic is SSO-only (no local accounts), so `createAuth` refuses a linking
    // attempt in two ways: a stored user whose org no longer matches the org
    // their address resolves to (see dbTenancyStore.isSsoLinked), or a domain
    // whose derived org id already belongs to another domain (OrgDomainMismatch).
    // Silent to the signed-in user by design (a generic sign-in failure), so
    // it must not be silent to the operator.
    onLinkBlocked: (email) => {
      console.warn(
        `[auth] refused sign-in for ${email}: the account or its domain belongs to a different organization`,
      );
    },
  });
}

export const { handlers, auth } =
  process.env.RECALL_AUTH_IMPL === "shared" && admissionMode() !== "members" ? sharedAuth() : legacyAuth();
