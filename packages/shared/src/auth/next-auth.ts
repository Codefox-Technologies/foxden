/**
 * The shared Google-SSO identity layer (Arctic's one-org-per-domain model, ONE-ROOF §1)
 * as a factory; the store and link policy are the product's arguments.
 */

import NextAuth, { type NextAuthConfig, type NextAuthResult } from "next-auth";
import { createEdgeAuthConfig, type EdgeAuthOptions } from "./edge-config.ts";
import {
  domainOf,
  isDomainAllowed,
  normalizeEmail,
  orgNameForDomain,
  resolveOrgId,
  roleForEmail,
  type TenancyPolicy,
} from "../tenancy/domains.ts";
import { provisionOrRefuse, type TenancyStore } from "../tenancy/store.ts";

/**
 * On an email match with an existing local account: `deny` (default), `require-approval`
 * (deny + `onLinkBlocked`), or `trust-email` (links; turns any email-verification bug into
 * account takeover). A subject-aware store is asked first and is authoritative.
 */
export type LinkPolicy = "deny" | "require-approval" | "trust-email";

export interface CreateAuthOptions extends EdgeAuthOptions {
  store: TenancyStore;
  policy: TenancyPolicy;
  /** Per-sign-in policy; return nullish for a miss, throw only for real failures (a failed read is not a yes). */
  resolvePolicy?: (
    email: string,
  ) => TenancyPolicy | null | undefined | Promise<TenancyPolicy | null | undefined>;
  /**
   * Refuse when the resolver finds no tenant (nullish, or empty `allowedDomains`). Needed
   * because `isDomainAllowed` reads empty as allow-all, so a miss would admit everyone.
   */
  denyWhenUnresolved?: boolean;
  linkPolicy?: LinkPolicy;
  onLinkBlocked?: (email: string) => void | Promise<void>;
  onOrgUnresolved?: (email: string) => void | Promise<void>;
  extend?: Partial<NextAuthConfig>;
}

export function createAuth(options: CreateAuthOptions): NextAuthResult {
  const {
    store,
    policy,
    resolvePolicy,
    denyWhenUnresolved = false,
    linkPolicy = "deny",
    onLinkBlocked,
    onOrgUnresolved,
    extend,
    ...edgeOptions
  } = options;
  const edge = createEdgeAuthConfig(edgeOptions);

  return NextAuth({
    ...edge,
    ...extend,
    session: { strategy: "jwt" },
    callbacks: {
      ...edge.callbacks,
      ...extend?.callbacks,

      async signIn({ account, profile }) {
        const rawEmail = profile?.email;
        if (!rawEmail) return false;
        const email = normalizeEmail(rawEmail);

        // Unverified never reaches provisioning. Runs for a subject hit too: email can block, never grant.
        if (profile?.email_verified === false) return false;

        const resolved = resolvePolicy ? await resolvePolicy(email) : undefined;
        if (resolvePolicy && denyWhenUnresolved && !resolvesATenant(resolved)) {
          await onOrgUnresolved?.(email);
          return false;
        }
        const p = resolved ?? policy;

        if (!isDomainAllowed(email, p)) return false;

        const orgId = resolveOrgId(email, p);
        if (!orgId) {
          // Freemail or unmapped domain: needs a real invite.
          await onOrgUnresolved?.(email);
          return false;
        }

        const provisionInput = {
          email,
          name: profile.name ?? null,
          image: (profile as { picture?: string | null }).picture ?? null,
          orgId,
          orgDomain: domainOf(email),
          orgName: orgNameForDomain(domainOf(email)),
          role: roleForEmail(email, p),
        };

        // Identity resolves from `(provider, subject)` first; the address is not stable.
        const provider = account?.provider;
        const subject = account?.providerAccountId;
        const subjectAware = typeof store.getUserBySsoSubject === "function";
        const bySubject =
          provider && subject
            ? ((await store.getUserBySsoSubject?.(provider, subject)) ?? null)
            : null;

        if (bySubject) {
          // Org moved: following the email would carry the old org's data across.
          if (bySubject.orgId !== orgId) {
            await onLinkBlocked?.(email);
            return false;
          }
          const linked = await provisionOrRefuse(store, { ...provisionInput, userId: bySubject.id });
          if (!linked) await onLinkBlocked?.(email);
          return Boolean(linked);
        }

        const existing = await store.getUserByEmail(email);
        if (existing && linkPolicy !== "trust-email") {
          // An email match alone is not enough to attach an SSO identity (takeover risk).
          // A subject-aware store already missed, so this row is not the SSO one.
          const alreadyLinked = subjectAware
            ? false
            : ((await store.isSsoLinked?.(existing)) ?? true);
          if (!alreadyLinked || existing.orgId !== orgId) {
            await onLinkBlocked?.(email);
            return false;
          }
        }

        const user = await provisionOrRefuse(store, provisionInput);
        if (!user) {
          await onLinkBlocked?.(email);
          return false;
        }
        if (provider && subject) await store.linkSsoSubject?.(user.id, provider, subject);
        return true;
      },

      async jwt({ token }) {
        if (token.email) {
          const user = await store.getUserByEmail(normalizeEmail(token.email));
          if (user) {
            token.userId = user.id;
            token.orgId = user.orgId;
            token.role = user.role;
          }
        }
        return token;
      },

      async session({ session, token }) {
        if (session.user) {
          session.user.id = (token.userId as string) ?? "";
          session.user.orgId = (token.orgId as string) ?? "";
          session.user.role = (token.role as "admin" | "member") ?? "member";
        }
        return session;
      },
    },
  });
}

/** Under a resolver, empty `allowedDomains` means "no tenant found", not allow-all. */
function resolvesATenant(policy: TenancyPolicy | null | undefined): boolean {
  return !!policy && policy.allowedDomains.length > 0;
}
