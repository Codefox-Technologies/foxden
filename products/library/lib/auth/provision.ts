import { and, eq, sql } from "drizzle-orm";
import type { ProvisionRefusal } from "@codefox/shared/auth/codefox-callback.ts";
import { FIRST_ADMIN_LOCK_KEY, setupTokenMissing as tokenMissing, setupTokenOk as tokenOk } from "@codefox/shared/auth/first-admin.ts";
import { SETUP_REQUIRED, firstSignIn, ownerNameToTake, type SetupRequired } from "@codefox/shared/auth/first-owner.ts";
import { assertPasswordPolicy, hashPassword } from "@codefox/shared/auth/password.ts";
import { domainOf, isFreeMailDomain, orgIdForDomain, orgNameForDomain } from "@codefox/shared/tenancy/domains.ts";
import { allowedEmailDomains, env, fennecPeer, type Env } from "@/lib/config/env";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { organisations, spaceMembers, spaces, users } from "@/lib/db/schema";
import { settleAccounts } from "@/lib/integrations/fennec/accounts";
import { newId } from "@/lib/ids";
import { slugify, uniqueSlug } from "@/lib/spaces/slug";
import { ensureDefaultSpaceTypes } from "@/lib/spaces/types";
import { seedFreshOrganisation } from "@/lib/templates/starters";
import type { User } from "./session";

/**
 * Who a signed-in identity is in Library. Before anybody exists, only `SEED_OWNER_EMAIL` through a door
 * that proves the address, or `/setup`'s password form, makes the first admin, under the one first-admin
 * lock. After that a direct door (Google, Microsoft) admits a new address only into the organisation that
 * already holds its domain. Foxden Admin's assertion names the organisation outright, never re-derived
 * from the address.
 */

export async function needsSetup(db: DbOrTx): Promise<boolean> {
  const rows = await db.select({ id: users.id }).from(users).limit(1);
  return rows.length === 0;
}

type SetupEnv = Pick<Env, "LIBRARY_SETUP_TOKEN" | "NODE_ENV">;

/**
 * With a token, only the same string, compared in constant time; without one, nothing in production, where
 * a live vhost must not hand the first admin to whoever posts first.
 */
export function setupTokenOk(given: unknown, e: SetupEnv = env()): boolean {
  return tokenOk(given, e.LIBRARY_SETUP_TOKEN, e.NODE_ENV);
}

/** Production with no `LIBRARY_SETUP_TOKEN`: the password first boot cannot open, and `/setup` says how to give it one. */
export function setupTokenMissing(e: SetupEnv = env()): boolean {
  return tokenMissing(e.LIBRARY_SETUP_TOKEN, e.NODE_ENV);
}

/**
 * The domain of the company somebody at `email` is in. A personal address (gmail.com) names no company, so theirs is
 * the one this install is for, unless Admin says they are in another.
 */
function companyDomain(email: string, orgId?: string): string {
  const domain = domainOf(email);
  const ours = isFreeMailDomain(domain) ? allowedEmailDomains()[0] : undefined;
  return ours !== undefined && (orgId === undefined || orgId === orgIdForDomain(ours)) ? ours : domain;
}

/**
 * The organisation of `email`'s company, or the one `orgId` names, from Admin. Answers whether it made it,
 * so its first person can be given what a fresh organisation starts with (`firstPersonIn`).
 */
async function ensureOrganisation(tx: Tx, email: string, orgId?: string): Promise<{ id: string; made: boolean }> {
  const domain = companyDomain(email, orgId);
  const id = orgId ?? orgIdForDomain(domain);
  const made = await tx.insert(organisations).values({ id, domain, name: orgNameForDomain(domain) }).onConflictDoNothing({ target: organisations.id }).returning({ id: organisations.id });
  // The Clients type links to Fennec companies only where Fennec is paired; otherwise it waits for Fennec's first event.
  if (made.length) await ensureDefaultSpaceTypes(tx, id, { fennecPaired: fennecPeer() !== null });
  return { id, made: made.length > 0 };
}

/** Only for an organisation made in this transaction: one already here never gets the starters unasked. */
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

/** Null once anybody exists. The hash is made before the lock, so two first boots do not queue behind it. */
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
 * Found by Admin's `app_user_id` first, then by address, or made. A deactivated account comes back for the
 * caller to refuse, and a profile edited here is not overwritten by the provider's. An agent's address is
 * refused. `admitted` is the Foxden Admin door's: an Owner gave this person the product, so they need not
 * wait for the owner to open it first.
 */
export async function findOrCreateSsoUser(
  db: DbOrTx,
  identity: { email: string; name: string | null; appUserId?: string | null; orgId?: string; admitted?: boolean },
): Promise<User | SsoRefusal> {
  const email = identity.email.trim().toLowerCase();
  const name = identity.name?.trim() || email.split("@")[0]!;
  const first = await firstSignIn<User>(db, {
    email,
    name: identity.name,
    admitted: identity.admitted,
    ownerEmail: env().SEED_OWNER_EMAIL,
    isSetUp: async (q: DbOrTx) => !(await needsSetup(q)),
    // The organisation Admin named is the person's: the owner's too only where they share a company's domain.
    claim: (tx: Tx, owner) => {
      const shared = owner.email === email || (domainOf(owner.email) === domainOf(email) && !isFreeMailDomain(domainOf(email)));
      return claimFirstAdmin(tx, { email: owner.email, name: owner.name?.trim() || owner.email.split("@")[0]!, orgId: shared ? identity.orgId : undefined });
    },
  });
  if (first.kind === "first_admin") return first.user;
  if (first.kind === "not_owner") return SETUP_REQUIRED;

  const byId = identity.appUserId
    ? (await db.select().from(users).where(eq(users.id, identity.appUserId)).limit(1))[0]
    : undefined;
  const [existing] = byId ? [byId] : await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (existing && existing.kind !== "person") return REFUSED;
  const ownName = existing && ownerNameToTake(existing, identity, env().SEED_OWNER_EMAIL);
  if (ownName) return (await db.update(users).set({ name: ownName }).where(eq(users.id, existing.id)).returning())[0]!;
  if (existing) return existing;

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
 * Private, its owner's, with them managing it. An agent's is managed by the person who answers for it too
 * (`beside`): every space keeps an active person managing it. Idempotent.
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
    // Their first sign-in: the clients Fennec already named them on are theirs to work in.
    await settleAccounts(tx, user.organisationId, { userId: user.id });
    return id;
  };
  return db.transaction(run);
}
