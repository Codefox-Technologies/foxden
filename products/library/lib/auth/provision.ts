import { and, eq, sql } from "drizzle-orm";
import type { ProvisionRefusal } from "@codefox/shared/auth/codefox-callback.ts";
import { FIRST_ADMIN_LOCK_KEY, setupTokenMissing as tokenMissing, setupTokenOk as tokenOk } from "@codefox/shared/auth/first-admin.ts";
import { SETUP_REQUIRED, firstSignIn, type SetupRequired } from "@codefox/shared/auth/first-owner.ts";
import { assertPasswordPolicy, hashPassword } from "@codefox/shared/auth/password.ts";
import { domainOf, orgIdForDomain, orgNameForDomain } from "@codefox/shared/tenancy/domains.ts";
import { env, fennecPeer, type Env } from "@/lib/config/env";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { organisations, spaceMembers, spaces, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { slugify, uniqueSlug } from "@/lib/spaces/slug";
import { ensureDefaultSpaceTypes } from "@/lib/spaces/types";
import { seedFreshOrganisation } from "@/lib/templates/starters";
import type { User } from "./session";

/**
 * Who a signed-in identity is in Library: the first admin of a fresh install, an existing person, or a
 * new one in their organisation. The first-boot rule is `@codefox/shared/auth/first-owner`'s, as in
 * every product: before anybody exists, only `SEED_OWNER_EMAIL` (through a door that proves the
 * address) or `/setup`'s password form makes the first admin, under the one first-admin lock.
 *
 * An organisation is the tenant (`org_<domain>`, `orgIdForDomain`). A fresh install's first admin
 * makes theirs; after that a direct door (Google, Microsoft) admits a new address only into the
 * organisation that already holds its domain, and Foxden Admin's assertion names the organisation
 * outright (never re-derived from the address).
 */

/** True while nobody exists: the install is waiting for its first admin. */
export async function needsSetup(db: DbOrTx): Promise<boolean> {
  const rows = await db.select({ id: users.id }).from(users).limit(1);
  return rows.length === 0;
}

type SetupEnv = Pick<Env, "LIBRARY_SETUP_TOKEN" | "NODE_ENV">;

/**
 * Whether `given` opens the password first boot (Cape's and Corsac's rule). With a token, only the
 * same string, compared in constant time; without one, anything on a dev box or in a test and nothing
 * in production, where a live vhost must not hand the first admin to whoever posts first.
 */
export function setupTokenOk(given: unknown, e: SetupEnv = env()): boolean {
  return tokenOk(given, e.LIBRARY_SETUP_TOKEN, e.NODE_ENV);
}

/** Production with no `LIBRARY_SETUP_TOKEN`: the password first boot cannot open, and `/setup` says how to give it one. */
export function setupTokenMissing(e: SetupEnv = env()): boolean {
  return tokenMissing(e.LIBRARY_SETUP_TOKEN, e.NODE_ENV);
}

/**
 * The organisation `email`'s domain makes, created if absent (or the one `orgId` names, from Admin). A new one
 * starts with the default space types (0043, `ensureDefaultSpaceTypes`); one already here keeps its own. Answers
 * whether it made it, so its first person can be given what a fresh organisation starts with (`firstPersonIn`).
 */
async function ensureOrganisation(tx: Tx, email: string, orgId?: string): Promise<{ id: string; made: boolean }> {
  const domain = domainOf(email);
  const id = orgId ?? orgIdForDomain(domain);
  const made = await tx.insert(organisations).values({ id, domain, name: orgNameForDomain(domain) }).onConflictDoNothing({ target: organisations.id }).returning({ id: organisations.id });
  // The Clients type links to Fennec companies only where Fennec is paired; otherwise it waits for Fennec's first event.
  if (made.length) await ensureDefaultSpaceTypes(tx, id, { fennecPaired: fennecPeer() !== null });
  return { id, made: made.length > 0 };
}

/**
 * What a fresh organisation starts with once it has a person to manage it (release 5, ruling D5): the starter templates,
 * in a space of their own, a first space, "Wiki", with its instructions for agents, and a "Company" space named for the
 * brain's calls with no client (H7; lib/templates/starters.ts). Only for an organisation made in this transaction: an
 * upgrade, or an organisation already here, never gets them unasked.
 */
async function firstPersonIn(tx: Tx, org: { id: string; made: boolean }, personId: string): Promise<void> {
  if (org.made) await seedFreshOrganisation(tx, org.id, personId);
}

/** The first admin, with their organisation. Runs inside the first-admin lock. */
async function claimFirstAdmin(tx: Tx, input: { email: string; name: string; passwordHash?: string; orgId?: string }): Promise<User> {
  const org = await ensureOrganisation(tx, input.email, input.orgId);
  const [admin] = await tx
    .insert(users)
    .values({ id: newId("usr"), organisationId: org.id, email: input.email, name: input.name, role: "admin", passwordHash: input.passwordHash ?? null })
    .returning();
  await firstPersonIn(tx, org, admin!.id);
  return admin!;
}

/**
 * The password first boot (`/setup`, only when no door proves an address): the first admin, or null
 * once anybody exists. The hash is made before the lock, so two first boots do not queue behind it.
 */
export async function bootstrapAdmin(db: DbOrTx, input: { email: string; name: string; password: string }): Promise<User | null> {
  assertPasswordPolicy(input.password);
  const passwordHash = await hashPassword(input.password);
  const email = input.email.trim().toLowerCase();
  return db.transaction(async (tx) => {
    // The lock `firstSignIn` takes too, before the check: the loser waits, then sees the winner.
    await tx.execute(sql`select pg_advisory_xact_lock(${FIRST_ADMIN_LOCK_KEY})`);
    if (!(await needsSetup(tx))) return null;
    return claimFirstAdmin(tx, { email, name: input.name.trim() || email.split("@")[0]!, passwordHash });
  });
}

export type SsoRefusal = SetupRequired | ProvisionRefusal<"refused">;
const REFUSED: ProvisionRefusal<"refused"> = Object.freeze({ refuse: "refused" });

/**
 * The local person behind an admitted identity: found by Admin's `app_user_id` first (Codefox only),
 * then by address, or made. Returned as found: a deactivated account comes back for the caller to
 * refuse, and a profile edited here is not overwritten by what the provider says today. An agent
 * never signs in, so an address that belongs to one is refused.
 */
export async function findOrCreateSsoUser(
  db: DbOrTx,
  identity: { email: string; name: string | null; appUserId?: string | null; orgId?: string },
): Promise<User | SsoRefusal> {
  const email = identity.email.trim().toLowerCase();
  const name = identity.name?.trim() || email.split("@")[0]!;
  const first = await firstSignIn<User>(db, {
    email,
    ownerEmail: env().SEED_OWNER_EMAIL,
    isSetUp: async (q: DbOrTx) => !(await needsSetup(q)),
    claim: (tx: Tx) => claimFirstAdmin(tx, { email, name, orgId: identity.orgId }),
  });
  if (first.kind === "first_admin") return first.user;
  if (first.kind === "not_owner") return SETUP_REQUIRED;

  const byId = identity.appUserId
    ? (await db.select().from(users).where(eq(users.id, identity.appUserId)).limit(1))[0]
    : undefined;
  const [existing] = byId ? [byId] : await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (existing) return existing.kind === "person" ? existing : REFUSED;

  // A new person joins the organisation Admin named, or the one that already holds their domain.
  const [org] = identity.orgId
    ? await db.select({ id: organisations.id }).from(organisations).where(eq(organisations.id, identity.orgId)).limit(1)
    : await db.select({ id: organisations.id }).from(organisations).where(eq(organisations.domain, domainOf(email))).limit(1);
  if (!org) {
    if (!identity.orgId) return REFUSED;
    return db.transaction(async (tx) => {
      const org = await ensureOrganisation(tx, email, identity.orgId);
      const [created] = await tx.insert(users).values({ id: newId("usr"), organisationId: org.id, email, name }).returning();
      await firstPersonIn(tx, org, created!.id);
      return created!;
    });
  }
  const [created] = await db
    .insert(users)
    .values({ id: newId("usr"), organisationId: org.id, email, name })
    .onConflictDoNothing({ target: users.email })
    .returning();
  // Two first sign-ins at once: the loser reads the winner's row.
  return created ?? (await db.select().from(users).where(eq(users.email, email)).limit(1))[0]!;
}

/**
 * A personal space (§8.1): private, its owner's, with them managing it. A person's is made the first
 * time they sign in, with them as its one manager, so a person an admin added gets theirs on their own
 * first sign-in. An agent's is made when Admin provisions it (lib/auth/members.ts), named after it,
 * with the person who answers for it (`beside`) managing it too: an
 * agent's own personal space is no exception to every space keeping an active person managing it. Made by
 * the system (`created_by` NULL), and idempotent.
 */
export async function ensurePersonalSpace(
  db: DbOrTx,
  user: Pick<User, "id" | "organisationId" | "email">,
  opts: { name?: string; beside?: string } = {},
): Promise<string> {
  const mine = and(eq(spaces.organisationId, user.organisationId), eq(spaces.ownerId, user.id), eq(spaces.kind, "personal"));
  const [found] = await db.select({ id: spaces.id }).from(spaces).where(mine).limit(1);
  if (found) return found.id;
  const run = async (tx: Tx) => {
    // Two sign-ins at once would both find the slug free and the second insert would clash on it,
    // which the owner conflict target cannot absorb. Holding the slug's lock serializes them (and two
    // people whose addresses share a local part), so the loser finds the winner's space here.
    const base = `personal-${slugify(user.email.split("@")[0]!)}`;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`space-slug:${user.organisationId}:${base}`}))`);
    const [raced] = await tx.select({ id: spaces.id }).from(spaces).where(mine).limit(1);
    if (raced) return raced.id;
    const id = newId("spc");
    const slug = await uniqueSlug(tx, user.organisationId, base);
    const [made] = await tx
      .insert(spaces)
      .values({ id, organisationId: user.organisationId, kind: "personal", slug, name: opts.name ?? "Personal", visibility: "private", ownerId: user.id, createdBy: null, createdChannel: "editor" })
      .onConflictDoNothing({ target: [spaces.organisationId, spaces.ownerId], where: sql`kind = 'personal'` })
      .returning({ id: spaces.id });
    if (!made) return (await tx.select({ id: spaces.id }).from(spaces).where(mine).limit(1))[0]!.id;
    const managers = opts.beside ? [user.id, opts.beside] : [user.id];
    await tx.insert(spaceMembers).values(managers.map((userId) => ({ organisationId: user.organisationId, spaceId: id, userId, spaceRight: "manage" as const })));
    return id;
  };
  return db.transaction(run);
}
