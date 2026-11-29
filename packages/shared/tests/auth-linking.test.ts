/**
 * The sign-in decision, exercised through the real `createAuth` callback.
 *
 * NextAuth itself is mocked to a config recorder: the factory is the only way
 * to get at the callbacks, and none of what is under test here needs an HTTP
 * handler. The config passed to it is the config Auth.js would run.
 */

import { describe, expect, it, vi } from "vitest";
import type { NextAuthConfig } from "next-auth";
import { createAuth, type CreateAuthOptions, type LinkPolicy } from "../src/auth/next-auth.js";
import {
  domainOf,
  isDomainAllowed,
  normalizeEmail,
  orgNameForDomain,
  resolveOrgId,
  roleForEmail,
  type OrgUser,
  type TenancyPolicy,
} from "../src/tenancy/domains.js";
import type { ProvisionInput, TenancyStore } from "../src/tenancy/store.js";

const recorder = vi.hoisted(() => ({ config: null as NextAuthConfig | null }));

vi.mock("next-auth", () => ({
  default: (config: NextAuthConfig) => {
    recorder.config = config;
    return {};
  },
}));

const policy = (over: Partial<TenancyPolicy> = {}): TenancyPolicy => ({
  // gmail.com is allowlisted on purpose: allowed to sign in, never
  // auto-provisionable, which is the `onOrgUnresolved` branch.
  allowedDomains: ["codefox.ai", "gmail.com"],
  adminEmails: [],
  ...over,
});

const CODEFOX_ORG = "org_codefox_ai";

interface SignInArgs {
  profile?: { email?: string; email_verified?: boolean; name?: string; picture?: string };
  account?: { provider: string; providerAccountId: string } | null;
}

/** Build the auth config and hand back its `signIn` callback. */
function signInOf(options: Omit<CreateAuthOptions, "env">) {
  recorder.config = null;
  createAuth({ ...options, env: {} as NodeJS.ProcessEnv });
  // Cast past the narrowing from the reset above — the recorder is written by
  // the mocked NextAuth inside that call, which TS cannot see.
  const config = recorder.config as NextAuthConfig | null;
  const callback = config?.callbacks?.signIn;
  if (!callback) throw new Error("createAuth did not install a signIn callback");
  return async (args: SignInArgs): Promise<boolean | string> => callback(args as never);
}

const googleAccount = (subject: string) => ({ provider: "google", providerAccountId: subject });

// Stores

/**
 * A store from before this change: `getUserByEmail` + `provision`, optionally
 * `isSsoLinked`. Never learns about subjects.
 */
function legacyStore(existing: OrgUser | null, isSsoLinked?: boolean) {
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
  if (isSsoLinked !== undefined) store.isSsoLinked = async () => isSsoLinked;
  return { store, provision };
}

interface Seed {
  user: OrgUser;
  subject?: string;
}

/** A store that persists subjects — a stand-in for Fennec's `sso_links`. */
function subjectStore(seeds: Seed[] = []) {
  const users = new Map<string, OrgUser>();
  const links = new Map<string, string>(); // `${provider}:${subject}` -> userId
  for (const seed of seeds) {
    users.set(seed.user.id, { ...seed.user });
    if (seed.subject) links.set(`google:${seed.subject}`, seed.user.id);
  }
  let nextId = 1;

  const provision = vi.fn(async (input: ProvisionInput): Promise<OrgUser> => {
    const existing = input.userId
      ? users.get(input.userId)
      : [...users.values()].find((u) => u.email === input.email);
    const user: OrgUser = {
      id: existing?.id ?? `usr_${nextId++}`,
      email: input.email,
      name: input.name ?? null,
      image: input.image ?? null,
      orgId: input.orgId,
      role: input.role,
    };
    users.set(user.id, user);
    return user;
  });

  const linkSsoSubject = vi.fn(async (userId: string, provider: string, subject: string) => {
    const bound = [...links.entries()].find(([, id]) => id === userId);
    if (bound && bound[0] !== `${provider}:${subject}`) {
      throw new Error("sso_subject_conflict");
    }
    links.set(`${provider}:${subject}`, userId);
  });

  const store: TenancyStore = {
    async getUserByEmail(email) {
      return [...users.values()].find((u) => u.email === email) ?? null;
    },
    async getUserBySsoSubject(provider, subject) {
      const id = links.get(`${provider}:${subject}`);
      return (id && users.get(id)) || null;
    },
    provision,
    linkSsoSubject,
  };

  return { store, provision, linkSsoSubject, users, links };
}

// Named attacks

describe("subject-authoritative sign-in", () => {
  it("IdP reassigns an email address to a new person -> old account is not granted", async () => {
    // alice@codefox.ai left; the IdP handed her address to a new hire, who has
    // a subject of their own. Nothing about the address proves they are her.
    const alice: OrgUser = {
      id: "usr_alice",
      email: "alice@codefox.ai",
      orgId: CODEFOX_ORG,
      role: "admin",
    };
    const { store, provision, users } = subjectStore([{ user: alice, subject: "sub_alice" }]);
    const onLinkBlocked = vi.fn();
    const signIn = signInOf({ store, policy: policy(), onLinkBlocked });

    const decision = await signIn({
      profile: { email: "alice@codefox.ai", email_verified: true, name: "New Hire" },
      account: googleAccount("sub_newhire"),
    });

    expect(decision).toBe(false);
    expect(onLinkBlocked).toHaveBeenCalledWith("alice@codefox.ai");
    expect(provision).not.toHaveBeenCalled();
    // Alice's row is untouched — not renamed, not re-roled, not re-bound.
    expect(users.get("usr_alice")).toEqual(alice);
  });

  it("same email, different provider subject -> sign-in refused, onLinkBlocked called", async () => {
    // The Fennec case: a pre-existing password account with no subject bound.
    // An email match is the only evidence, and it is not evidence.
    const local: OrgUser = {
      id: "usr_local",
      email: "sam@codefox.ai",
      orgId: CODEFOX_ORG,
      role: "member",
    };
    const { store, provision, linkSsoSubject } = subjectStore([{ user: local }]);
    const onLinkBlocked = vi.fn();
    const signIn = signInOf({ store, policy: policy(), onLinkBlocked });

    const decision = await signIn({
      profile: { email: "sam@codefox.ai", email_verified: true },
      account: googleAccount("sub_someone"),
    });

    expect(decision).toBe(false);
    expect(onLinkBlocked).toHaveBeenCalledWith("sam@codefox.ai");
    expect(provision).not.toHaveBeenCalled();
    expect(linkSsoSubject).not.toHaveBeenCalled();
  });

  it("same subject, email changed at the IdP -> sign-in succeeds and resolves the original account", async () => {
    const before: OrgUser = {
      id: "usr_1",
      email: "old.name@codefox.ai",
      orgId: CODEFOX_ORG,
      role: "member",
    };
    const { store, provision, users } = subjectStore([{ user: before, subject: "sub_1" }]);
    const onLinkBlocked = vi.fn();
    const signIn = signInOf({ store, policy: policy(), onLinkBlocked });

    const decision = await signIn({
      profile: { email: "New.Name@codefox.ai", email_verified: true },
      account: googleAccount("sub_1"),
    });

    expect(decision).toBe(true);
    expect(onLinkBlocked).not.toHaveBeenCalled();
    expect(provision).toHaveBeenCalledWith(expect.objectContaining({ userId: "usr_1" }));
    // One account, renamed — not a second one forked off the new address.
    expect([...users.values()]).toEqual([
      expect.objectContaining({ id: "usr_1", email: "new.name@codefox.ai" }),
    ]);
  });

  it("subject hit whose address now resolves to another org -> refused, no cross-tenant carry", async () => {
    const user: OrgUser = {
      id: "usr_1",
      email: "p@codefox.ai",
      orgId: CODEFOX_ORG,
      role: "member",
    };
    const { store, provision } = subjectStore([{ user, subject: "sub_1" }]);
    const onLinkBlocked = vi.fn();
    const signIn = signInOf({
      store,
      policy: policy({ allowedDomains: ["codefox.ai", "acme.com"] }),
      onLinkBlocked,
    });

    const decision = await signIn({
      profile: { email: "p@acme.com", email_verified: true },
      account: googleAccount("sub_1"),
    });

    expect(decision).toBe(false);
    expect(onLinkBlocked).toHaveBeenCalledWith("p@acme.com");
    expect(provision).not.toHaveBeenCalled();
  });

  it("an unverified address is refused even on a subject hit — email can block, never link", async () => {
    const user: OrgUser = {
      id: "usr_1",
      email: "p@codefox.ai",
      orgId: CODEFOX_ORG,
      role: "member",
    };
    const { store, provision } = subjectStore([{ user, subject: "sub_1" }]);
    const signIn = signInOf({ store, policy: policy() });

    expect(
      await signIn({
        profile: { email: "p@codefox.ai", email_verified: false },
        account: googleAccount("sub_1"),
      }),
    ).toBe(false);
    expect(provision).not.toHaveBeenCalled();
  });

  it("first sign-in with no account at all binds the subject for next time", async () => {
    const { store, provision, linkSsoSubject, links } = subjectStore();
    const signIn = signInOf({ store, policy: policy() });

    expect(
      await signIn({
        profile: { email: "fresh@codefox.ai", email_verified: true },
        account: googleAccount("sub_fresh"),
      }),
    ).toBe(true);
    expect(provision.mock.calls[0]?.[0]).not.toHaveProperty("userId");
    expect(linkSsoSubject).toHaveBeenCalledWith("usr_1", "google", "sub_fresh");
    expect(links.get("google:sub_fresh")).toBe("usr_1");

    // And the second sign-in resolves by subject, not by address.
    provision.mockClear();
    expect(
      await signIn({
        profile: { email: "fresh@codefox.ai", email_verified: true },
        account: googleAccount("sub_fresh"),
      }),
    ).toBe(true);
    expect(provision).toHaveBeenCalledWith(expect.objectContaining({ userId: "usr_1" }));
  });

  it("subject-aware store with an OIDC-less sign-in falls through to the email path", async () => {
    // No `account` means no subject to look up; the store is still subject-aware,
    // so an existing row it cannot vouch for is refused rather than linked.
    const user: OrgUser = {
      id: "usr_1",
      email: "p@codefox.ai",
      orgId: CODEFOX_ORG,
      role: "member",
    };
    const { store, linkSsoSubject } = subjectStore([{ user }]);
    const onLinkBlocked = vi.fn();
    const signIn = signInOf({ store, policy: policy(), onLinkBlocked });

    expect(await signIn({ profile: { email: "p@codefox.ai", email_verified: true } })).toBe(false);
    expect(onLinkBlocked).toHaveBeenCalledWith("p@codefox.ai");
    expect(linkSsoSubject).not.toHaveBeenCalled();
  });

  it("trust-email is still the operator's own escape hatch, and binds the subject", async () => {
    const user: OrgUser = {
      id: "usr_1",
      email: "p@codefox.ai",
      orgId: CODEFOX_ORG,
      role: "member",
    };
    const { store, linkSsoSubject } = subjectStore([{ user }]);
    const signIn = signInOf({ store, policy: policy(), linkPolicy: "trust-email" });

    expect(
      await signIn({
        profile: { email: "p@codefox.ai", email_verified: true },
        account: googleAccount("sub_x"),
      }),
    ).toBe(true);
    expect(linkSsoSubject).toHaveBeenCalledWith("usr_1", "google", "sub_x");
  });
});

// Byte-identical behaviour for a store that implements neither new method

/**
 * The sign-in callback exactly as it was before subjects existed, run against
 * the same fixture as the real one. Any divergence is a regression in a
 * deployed product (Arctic ships a store of precisely this shape).
 */
async function legacyOracle(
  args: SignInArgs,
  store: TenancyStore,
  tenancy: TenancyPolicy,
  linkPolicy: LinkPolicy,
  hooks: { onLinkBlocked: (e: string) => void; onOrgUnresolved: (e: string) => void },
): Promise<boolean> {
  const profile = args.profile;
  const rawEmail = profile?.email;
  if (!rawEmail) return false;
  const email = normalizeEmail(rawEmail);

  if (profile?.email_verified === false) return false;
  if (!isDomainAllowed(email, tenancy)) return false;

  const orgId = resolveOrgId(email, tenancy);
  if (!orgId) {
    hooks.onOrgUnresolved(email);
    return false;
  }

  const existing = await store.getUserByEmail(email);
  if (existing && linkPolicy !== "trust-email") {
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
    role: roleForEmail(email, tenancy),
  });
  return true;
}

describe("a store implementing neither subject method decides exactly as before", () => {
  const emails = [
    undefined,
    "user@codefox.ai",
    "USER@Codefox.ai",
    "user@evil.com",
    "user@gmail.com",
  ];
  const verifieds: (boolean | undefined)[] = [undefined, true, false];
  const existings: Record<string, OrgUser | null> = {
    none: null,
    "same-org": { id: "usr_e", email: "user@codefox.ai", orgId: CODEFOX_ORG, role: "member" },
    "other-org": { id: "usr_e", email: "user@codefox.ai", orgId: "org_other", role: "member" },
  };
  const linkPolicies: LinkPolicy[] = ["deny", "require-approval", "trust-email"];
  const ssoLinkeds: (boolean | undefined)[] = [undefined, true, false];
  const accounts = [undefined, googleAccount("sub_any")];

  it("matches the pre-change decision, hooks and provision input across the fixture matrix", async () => {
    const tenancy = policy();
    let cases = 0;

    for (const email of emails) {
      for (const verified of verifieds) {
        for (const [label, existing] of Object.entries(existings)) {
          for (const linkPolicy of linkPolicies) {
            for (const isSsoLinked of ssoLinkeds) {
              for (const account of accounts) {
                const args: SignInArgs = {
                  profile:
                    email === undefined
                      ? { name: "No Email" }
                      : { email, email_verified: verified, name: "N", picture: "pic" },
                  account,
                };
                const where = `${email}/${verified}/${label}/${linkPolicy}/${isSsoLinked}/${account ? "acct" : "no-acct"}`;

                const actual = legacyStore(existing, isSsoLinked);
                const actualHooks = { onLinkBlocked: vi.fn(), onOrgUnresolved: vi.fn() };
                const decision = await signInOf({
                  store: actual.store,
                  policy: tenancy,
                  linkPolicy,
                  ...actualHooks,
                })(args);

                const oracle = legacyStore(existing, isSsoLinked);
                const oracleHooks = { onLinkBlocked: vi.fn(), onOrgUnresolved: vi.fn() };
                const expected = await legacyOracle(
                  args,
                  oracle.store,
                  tenancy,
                  linkPolicy,
                  oracleHooks,
                );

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
      }
    }

    expect(cases).toBe(
      emails.length *
        verifieds.length *
        Object.keys(existings).length *
        linkPolicies.length *
        ssoLinkeds.length *
        accounts.length,
    );
  });

  it("never passes a userId to provision, so a legacy store sees the same input shape", async () => {
    const { store, provision } = legacyStore(null);
    const signIn = signInOf({ store, policy: policy() });

    expect(
      await signIn({
        profile: { email: "user@codefox.ai", email_verified: true },
        account: googleAccount("sub_1"),
      }),
    ).toBe(true);
    expect(provision.mock.calls[0]?.[0]).not.toHaveProperty("userId");
  });
});
