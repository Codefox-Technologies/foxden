/**
 * The per-sign-in policy hook (amendments G4).
 *
 * Two things are under test and they pull in opposite directions:
 *
 *  1. Omitting the hook must decide *exactly* as a factory-frozen policy did.
 *     Arctic and Fennec both ship `createAuth` calls that pass neither new
 *     option, so any divergence here is a production regression.
 *  2. Using the hook must not open the allow-all hole. `isDomainAllowed` reads
 *     an empty `allowedDomains` as "single-tenant, accept anything", so a
 *     DB-backed resolver that returns a blank policy on a lookup miss would
 *     admit the entire internet while appearing to have run a check.
 *
 * As in `auth-linking.test.ts`, NextAuth is mocked to a config recorder: the
 * factory is the only way to reach the callbacks, and none of this needs HTTP.
 */

import { describe, expect, it, vi } from "vitest";
import type { NextAuthConfig } from "next-auth";
import { createAuth, type CreateAuthOptions } from "../src/auth/next-auth.ts";
import {
  domainOf,
  isDomainAllowed,
  normalizeEmail,
  orgNameForDomain,
  resolveOrgId,
  roleForEmail,
  type OrgUser,
  type TenancyPolicy,
} from "../src/tenancy/domains.ts";
import type { ProvisionInput, TenancyStore } from "../src/tenancy/store.ts";

const recorder = vi.hoisted(() => ({ config: null as NextAuthConfig | null }));

vi.mock("next-auth", () => ({
  default: (config: NextAuthConfig) => {
    recorder.config = config;
    return {};
  },
}));

interface SignInArgs {
  profile?: { email?: string; email_verified?: boolean; name?: string; picture?: string };
  account?: { provider: string; providerAccountId: string } | null;
}

function signInOf(options: Omit<CreateAuthOptions, "env">) {
  recorder.config = null;
  createAuth({ ...options, env: {} as NodeJS.ProcessEnv });
  const config = recorder.config as NextAuthConfig | null;
  const callback = config?.callbacks?.signIn;
  if (!callback) throw new Error("createAuth did not install a signIn callback");
  return async (args: SignInArgs): Promise<boolean | string> => callback(args as never);
}

/** A store of the shape both deployed products ship: no subject methods. */
function plainStore(existing: OrgUser | null) {
  const provision = vi.fn(
    async (input: ProvisionInput): Promise<OrgUser> => ({
      id: existing?.id ?? "usr_new",
      email: input.email,
      name: input.name ?? null,
      image: input.image ?? null,
      orgId: input.orgId,
      role: input.role,
    }),
  );
  const store: TenancyStore = { getUserByEmail: async () => existing, provision };
  return { store, provision };
}

// 1. Omitting both options is byte-identical to a factory-frozen policy

/**
 * `signIn` exactly as it was before the hook existed: one policy, captured at
 * factory time, read at all three sites. Any disagreement with the real
 * callback is a behaviour change in a deployed product.
 */
async function frozenPolicyOracle(
  args: SignInArgs,
  store: TenancyStore,
  policy: TenancyPolicy,
  hooks: { onLinkBlocked: (e: string) => void; onOrgUnresolved: (e: string) => void },
): Promise<boolean> {
  const profile = args.profile;
  const rawEmail = profile?.email;
  if (!rawEmail) return false;
  const email = normalizeEmail(rawEmail);

  if (profile?.email_verified === false) return false;
  if (!isDomainAllowed(email, policy)) return false;

  const orgId = resolveOrgId(email, policy);
  if (!orgId) {
    hooks.onOrgUnresolved(email);
    return false;
  }

  const existing = await store.getUserByEmail(email);
  if (existing) {
    const alreadyLinked = (await store.isSsoLinked?.(existing)) ?? true;
    if (!alreadyLinked || existing.orgId !== orgId) {
      hooks.onLinkBlocked(email);
      return false;
    }
  }

  await store.provision({
    email,
    name: profile.name ?? null,
    image: profile.picture ?? null,
    orgId,
    orgDomain: domainOf(email),
    orgName: orgNameForDomain(domainOf(email)),
    role: roleForEmail(email, policy),
  });
  return true;
}

const CODEFOX_ORG = "org_codefox_ai";

const policies: Record<string, TenancyPolicy> = {
  // The single-tenant fallback — the shape the fail-open trap hides in.
  "empty-allowlist": { allowedDomains: [], adminEmails: [] },
  "one-domain": { allowedDomains: ["codefox.ai"], adminEmails: [] },
  "with-admins": { allowedDomains: ["codefox.ai"], adminEmails: ["boss@codefox.ai"] },
  "with-freemail": { allowedDomains: ["codefox.ai", "gmail.com"], adminEmails: [] },
  "with-explicit": {
    allowedDomains: ["codefox.ai", "acme.com"],
    adminEmails: [],
    explicitOrgs: { "acme.com": "org_acme_legacy" },
  },
};

const emails = [
  undefined,
  "user@codefox.ai",
  "BOSS@Codefox.ai",
  "user@acme.com",
  "user@gmail.com",
  "user@evil.com",
];

const verifieds: (boolean | undefined)[] = [undefined, true, false];

const existings: Record<string, OrgUser | null> = {
  none: null,
  "same-org": { id: "usr_e", email: "user@codefox.ai", orgId: CODEFOX_ORG, role: "member" },
  "other-org": { id: "usr_e", email: "user@codefox.ai", orgId: "org_other", role: "member" },
};

describe("omitting resolvePolicy and denyWhenUnresolved", () => {
  it("decides, hooks and provisions exactly as the factory-frozen policy did", async () => {
    let cases = 0;

    for (const [policyLabel, policy] of Object.entries(policies)) {
      for (const email of emails) {
        for (const verified of verifieds) {
          for (const [existingLabel, existing] of Object.entries(existings)) {
            const args: SignInArgs = {
              profile:
                email === undefined
                  ? { name: "No Email" }
                  : { email, email_verified: verified, name: "N", picture: "pic" },
              account: { provider: "google", providerAccountId: "sub_1" },
            };
            const where = `${policyLabel}/${email}/${verified}/${existingLabel}`;

            const actual = plainStore(existing);
            const actualHooks = { onLinkBlocked: vi.fn(), onOrgUnresolved: vi.fn() };
            // Neither new option passed — the call shape both products ship.
            const decision = await signInOf({ store: actual.store, policy, ...actualHooks })(args);

            const oracle = plainStore(existing);
            const oracleHooks = { onLinkBlocked: vi.fn(), onOrgUnresolved: vi.fn() };
            const expected = await frozenPolicyOracle(args, oracle.store, policy, oracleHooks);

            expect(decision, where).toBe(expected);
            expect(actualHooks.onLinkBlocked.mock.calls, where).toEqual(
              oracleHooks.onLinkBlocked.mock.calls,
            );
            expect(actualHooks.onOrgUnresolved.mock.calls, where).toEqual(
              oracleHooks.onOrgUnresolved.mock.calls,
            );
            expect(actual.provision.mock.calls, where).toEqual(oracle.provision.mock.calls);
            cases++;
          }
        }
      }
    }

    expect(cases).toBe(
      Object.keys(policies).length *
        emails.length *
        verifieds.length *
        Object.keys(existings).length,
    );
  });

  it("a resolver that returns the static policy decides identically, at all three sites", async () => {
    // Proves the substitution is faithful: if `p` were used at only some of
    // isDomainAllowed / resolveOrgId / roleForEmail, these would diverge on the
    // admin-role and explicit-org fixtures.
    for (const [policyLabel, policy] of Object.entries(policies)) {
      for (const email of emails.filter((e): e is string => e !== undefined)) {
        const frozen = plainStore(null);
        const frozenDecision = await signInOf({ store: frozen.store, policy })({
          profile: { email, email_verified: true, name: "N", picture: "pic" },
        });

        const resolved = plainStore(null);
        const resolvedDecision = await signInOf({
          store: resolved.store,
          policy,
          resolvePolicy: () => policy,
        })({ profile: { email, email_verified: true, name: "N", picture: "pic" } });

        const where = `${policyLabel}/${email}`;
        expect(resolvedDecision, where).toBe(frozenDecision);
        expect(resolved.provision.mock.calls, where).toEqual(frozen.provision.mock.calls);
      }
    }
  });
});

// 2. Named attack: the empty-policy lookup miss that fails open

describe("denyWhenUnresolved", () => {
  const allowAll: TenancyPolicy = { allowedDomains: [], adminEmails: [] };
  const stranger = { profile: { email: "attacker@anywhere.example", email_verified: true } };

  it("a per-sign-in resolver that finds no org denies, and does not fall through to the allow-all empty-allowlist path", async () => {
    const { store, provision } = plainStore(null);
    const onOrgUnresolved = vi.fn();
    const signIn = signInOf({
      store,
      // The static policy is the single-tenant fallback: it allows everything.
      policy: allowAll,
      // The DB knows nothing about this address.
      resolvePolicy: () => null,
      denyWhenUnresolved: true,
      onOrgUnresolved,
    });

    expect(await signIn(stranger)).toBe(false);
    expect(provision).not.toHaveBeenCalled();
    expect(onOrgUnresolved).toHaveBeenCalledWith("attacker@anywhere.example");
  });

  it("an empty policy from the resolver is a miss, not a licence to allow every domain", async () => {
    // The exact shape a naive DB-backed resolver returns when the row is absent:
    // a well-formed TenancyPolicy with nothing in it. `isDomainAllowed` would
    // read that as "no allowlist configured" and accept anyone.
    const { store, provision } = plainStore(null);
    const signIn = signInOf({
      store,
      policy: { allowedDomains: ["codefox.ai"], adminEmails: [] },
      resolvePolicy: () => ({ allowedDomains: [], adminEmails: [] }),
      denyWhenUnresolved: true,
    });

    expect(await signIn(stranger)).toBe(false);
    expect(await signIn({ profile: { email: "real@codefox.ai", email_verified: true } })).toBe(
      false,
    );
    expect(provision).not.toHaveBeenCalled();
  });

  it("without the flag the same resolver falls back to the static policy — the hole it exists to close", async () => {
    // Not an endorsement: this documents that the fallback is the fail-open
    // path, so the flag's absence is a decision and not an oversight.
    const { store } = plainStore(null);
    const signIn = signInOf({ store, policy: allowAll, resolvePolicy: () => null });

    expect(await signIn(stranger)).toBe(true);
  });

  it("is inert without a resolver, so it cannot brick a login by itself", async () => {
    const { store, provision } = plainStore(null);
    const signIn = signInOf({
      store,
      policy: { allowedDomains: ["codefox.ai"], adminEmails: [] },
      denyWhenUnresolved: true,
    });

    expect(await signIn({ profile: { email: "user@codefox.ai", email_verified: true } })).toBe(
      true,
    );
    expect(provision).toHaveBeenCalledTimes(1);
  });

  it("a resolved tenant still signs in — deny-on-miss is not deny-on-everything", async () => {
    const { store, provision } = plainStore(null);
    const signIn = signInOf({
      store,
      policy: { allowedDomains: ["codefox.ai"], adminEmails: [] },
      resolvePolicy: (email) =>
        email === "contractor@acme.com"
          ? {
              allowedDomains: ["acme.com"],
              adminEmails: ["contractor@acme.com"],
              explicitOrgs: { "acme.com": "org_acme_client" },
            }
          : null,
      denyWhenUnresolved: true,
    });

    expect(await signIn({ profile: { email: "Contractor@Acme.com", email_verified: true } })).toBe(
      true,
    );
    // All three sites read the resolved policy: the domain was allowed by it,
    // the org came from its explicit mapping, and the role from its admin list —
    // none of which the static policy would have produced.
    expect(provision).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "org_acme_client", role: "admin" }),
    );
    // And the address the static policy allows is now refused, because the
    // resolver is authoritative once configured.
    expect(await signIn({ profile: { email: "user@codefox.ai", email_verified: true } })).toBe(
      false,
    );
  });
});

describe("the resolver's own contract", () => {
  it("is not consulted for an address that never gets past the verification gate", async () => {
    // The cheap local checks stay first: an unverified address must not cost a
    // database read, and must not be able to trigger one.
    const { store } = plainStore(null);
    const resolvePolicy = vi.fn(() => ({ allowedDomains: ["codefox.ai"], adminEmails: [] }));
    const signIn = signInOf({ store, policy: { allowedDomains: [], adminEmails: [] }, resolvePolicy });

    expect(await signIn({ profile: { email: "user@codefox.ai", email_verified: false } })).toBe(
      false,
    );
    expect(await signIn({ profile: { name: "no address" } })).toBe(false);
    expect(resolvePolicy).not.toHaveBeenCalled();
  });

  it("a resolver that throws fails the sign-in loudly rather than falling back", async () => {
    // A policy read that failed is not a policy that said yes. Swallowing this
    // would turn a database outage into an open door.
    const { store, provision } = plainStore(null);
    const signIn = signInOf({
      store,
      policy: { allowedDomains: [], adminEmails: [] },
      resolvePolicy: () => {
        throw new Error("db_unavailable");
      },
    });

    await expect(signIn({ profile: { email: "user@codefox.ai", email_verified: true } })).rejects.toThrow(
      "db_unavailable",
    );
    expect(provision).not.toHaveBeenCalled();
  });
});
