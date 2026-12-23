import { isEmailAddress } from "@codefox/shared/email/address.ts";
import { slugify } from "@codefox/shared/format/slug.ts";
import { and, asc, eq, sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { newId } from "@/common/ids";
import type { Db, DbOrTx, Tx } from "@/db/client";
import { authSessions, identities, orgs, ssoLinks } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { grantApp, GrantRefused, lockManagementOwners, revokeAllForIdentity, takenBySuspension } from "@/modules/grants/service";
import { allowedDomains } from "@/modules/signin/policy";

/**
 * **The subject is the identity; the email is a display attribute.** Every sign-in lookup goes through {@link
 * findBySsoSubject} first. An address can be changed, reassigned or never verified, so an email match may
 * *block* a sign-in but never grant one.
 */

export class IdentityRefused extends Error {
  readonly code: | "identity_not_found"
      | "email_taken"
      | "subject_taken"
      | "org_not_found"
      | "cannot_suspend_self"
      | "identity_is_agent"
      | "agent_name_required"
      | "agent_email_invalid"
      | "agent_email_on_signin_domain"
      | "agent_owner_invalid"
      | "invalid_name";
  constructor(
    code:
      | "identity_not_found"
      | "email_taken"
      | "subject_taken"
      | "org_not_found"
      | "cannot_suspend_self"
      | "identity_is_agent"
      | "agent_name_required"
      | "agent_email_invalid"
      | "agent_email_on_signin_domain"
      | "agent_owner_invalid"
      | "invalid_name",
    message: string,
  ) {
    super(message);
    this.code = code;
    this.name = "IdentityRefused";
  }
}

export interface IdentityRow {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  /** True once the name was set on purpose; a provider sign-in then leaves it. */
  nameChosen?: boolean;
  status: "active" | "suspended";
  /** `agent` never signs in (see {@link createAgentIdentity}). */
  kind: "person" | "agent";
  /** Null for every person. */
  ownerIdentityId: string | null;
  orgId: string;
  createdAt: Date;
  lastLoginAt: Date | null;
}

export interface IdentityWithOrg extends IdentityRow {
  orgName: string;
  orgKind: "home" | "client";
  orgStatus: "active" | "suspended" | "offboarded";
}

export async function findBySsoSubject(
  db: DbOrTx,
  provider: string,
  subject: string,
): Promise<IdentityRow | null> {
  // A blank subject must never match a row, or an empty credential would reach every identity with a NULL-ish
  // link.
  if (!provider || !subject) return null;

  const rows = await db
    .select({
      id: identities.id,
      email: identities.email,
      name: identities.name,
      image: identities.image,
      nameChosen: identities.nameChosen,
      status: identities.status,
      kind: identities.kind,
      ownerIdentityId: identities.ownerIdentityId,
      orgId: identities.orgId,
      createdAt: identities.createdAt,
      lastLoginAt: identities.lastLoginAt,
    })
    .from(identities)
    .innerJoin(ssoLinks, eq(ssoLinks.identityId, identities.id))
    .where(and(eq(ssoLinks.provider, provider), eq(ssoLinks.subject, subject)))
    .limit(1);

  return rows[0] ?? null;
}

export async function findByEmail(db: DbOrTx, email: string): Promise<IdentityRow | null> {
  const rows = await db
    .select()
    .from(identities)
    .where(eq(identities.email, email.trim().toLowerCase()))
    .limit(1);
  return (rows[0] as IdentityRow | undefined) ?? null;
}

export async function getIdentity(db: DbOrTx, id: string): Promise<IdentityWithOrg | null> {
  const rows = await db
    .select({
      id: identities.id,
      email: identities.email,
      name: identities.name,
      image: identities.image,
      status: identities.status,
      kind: identities.kind,
      ownerIdentityId: identities.ownerIdentityId,
      orgId: identities.orgId,
      createdAt: identities.createdAt,
      lastLoginAt: identities.lastLoginAt,
      orgName: orgs.name,
      orgKind: orgs.kind,
      orgStatus: orgs.status,
    })
    .from(identities)
    .innerJoin(orgs, eq(identities.orgId, orgs.id))
    .where(eq(identities.id, id))
    .limit(1);
  return rows[0] ?? null;
}

interface IdentityListRow extends IdentityWithOrg {
  apps: Array<{ app: AppId; role: string }>;
  /** An agent's owner, by name (or address when unnamed); null for a person. */
  ownerName: string | null;
}

/**
 * The grants come from one correlated subquery, not a query per row. Everybody unless the caller names a
 * `limit`: a screen that lists people must not lose the last of them.
 */
export async function listIdentities(
  db: DbOrTx,
  options: { orgId?: string; email?: string; query?: string; limit?: number } = {},
): Promise<IdentityListRow[]> {
  const query = db
    .select({
      id: identities.id,
      email: identities.email,
      name: identities.name,
      image: identities.image,
      status: identities.status,
      kind: identities.kind,
      ownerIdentityId: identities.ownerIdentityId,
      orgId: identities.orgId,
      createdAt: identities.createdAt,
      lastLoginAt: identities.lastLoginAt,
      orgName: orgs.name,
      orgKind: orgs.kind,
      orgStatus: orgs.status,
      // Raw, fully qualified SQL: interpolating the table renders `identities.id` as a bare `"id"`, which the join
      // to `orgs` makes ambiguous (Postgres 42702, only at runtime).
      apps: sql<Array<{ app: AppId; role: string }>>`(
        select coalesce(
          jsonb_agg(jsonb_build_object('app', g.app, 'role', g.role) order by g.app),
          '[]'::jsonb
        )
        from app_grants g
        where g.identity_id = identities.id and g.revoked_at is null
      )`,
      ownerName: sql<string | null>`(
        select coalesce(o.name, o.email) from identities o
        where o.id = identities.owner_identity_id
      )`,
    })
    .from(identities)
    .innerJoin(orgs, eq(identities.orgId, orgs.id))
    .orderBy(asc(orgs.name), asc(identities.email))
    .$dynamic();
  if (options.limit !== undefined) query.limit(options.limit);

  // Case-insensitive: the column holds whatever case the provider sent. LIKE's own wildcards in `query` are
  // taken literally.
  const words = options.query?.trim();
  const pattern = words ? `%${words.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : undefined;
  const filters = [
    options.orgId ? eq(identities.orgId, options.orgId) : undefined,
    options.email ? sql`lower(identities.email) = ${options.email.toLowerCase()}` : undefined,
    pattern ? sql`(identities.email ilike ${pattern} or identities.name ilike ${pattern})` : undefined,
  ].filter((f) => f !== undefined);
  return filters.length > 0 ? query.where(and(...filters)) : query;
}

interface ProvisionIdentityInput {
  email: string;
  name: string | null;
  image: string | null;
  orgId: string;
  provider: string;
  subject: string;
}

/**
 * Runs on every sign-in.
 * 1. **Subject known.** That row is the person; the address follows the subject.
 * 2. **Subject and address unknown.** A new identity.
 * 3. **Subject unknown, address known.** Refused: the address alone is not good enough evidence. A person
 * links it deliberately with {@link linkSsoSubject}.
 */
export async function provisionFromSso(
  db: Db,
  input: ProvisionIdentityInput,
): Promise<IdentityRow> {
  const email = input.email.trim().toLowerCase();

  return db.transaction(async (tx) => {
    const bySubject = await findBySsoSubject(tx, input.provider, input.subject);

    if (bySubject) {
      // Case 1. The org is NOT rewritten from the address: moving organizations is a decision, and the sign-in path
      // refuses the mismatch.
      const patch: Record<string, unknown> = { lastLoginAt: sql`now()` };
      // When another identity holds the new address, this one keeps its own (one person per email) and still signs
      // in.
      if (bySubject.email !== email && !(await findByEmail(tx, email))) patch.email = email;
      // A name set on purpose is kept; only an unchosen one follows the provider.
      if (input.name && !bySubject.nameChosen && bySubject.name !== input.name) patch.name = input.name;
      if (input.image && bySubject.image !== input.image) patch.image = input.image;

      const updated = await tx
        .update(identities)
        .set(patch)
        .where(eq(identities.id, bySubject.id))
        .returning();
      return updated[0] as IdentityRow;
    }

    const byEmail = await findByEmail(tx, email);
    if (byEmail) {
      throw new IdentityRefused(
        "email_taken",
        `an identity already exists for ${email} and it is not bound to this ` +
          "provider subject. Link it deliberately rather than signing in as it.",
      );
    }

    // Case 2. Self-provisioned: never put an administrator's name on an act nobody performed.
    return insertIdentity(tx, { ...input, email, signedIn: true, actorIdentityId: null });
  });
}

/**
 * For a directory sync's `create`. An existing row with either the email or the subject is refused, never
 * reused or renamed: a directory must never rename somebody in another org.
 */
export async function createIdentity(
  db: Db,
  input: Omit<ProvisionIdentityInput, "image"> & { actorIdentityId: string | null },
): Promise<IdentityRow> {
  const email = input.email.trim().toLowerCase();
  return db.transaction(async (tx) => {
    if (await findByEmail(tx, email)) {
      throw new IdentityRefused("email_taken", `Someone here already has the address ${email}.`);
    }
    if (await findBySsoSubject(tx, input.provider, input.subject)) {
      throw new IdentityRefused(
        "subject_taken",
        `that ${input.provider} account is already linked to another identity.`,
      );
    }
    return insertIdentity(tx, { ...input, email, image: null, signedIn: false });
  });
}

interface CreateAgentInput {
  name: string;
  email: string;
  ownerIdentityId: string;
  actorIdentityId: string;
}

/**
 * An agent has **no `sso_links` row and none can ever be added**: `linkSsoSubject` and both sign-in paths
 * refuse one. Its address must sit on no domain this console admits by sign-in, or a Google account there
 * could arrive with it.
 */
export async function createAgentIdentity(db: Db, input: CreateAgentInput): Promise<IdentityRow> {
  const name = input.name.trim();
  if (!name) throw new IdentityRefused("agent_name_required", "An agent needs a name.");
  if (name.length > 200) throw new IdentityRefused("agent_name_required", "A name is at most 200 characters.");

  const email = input.email.trim().toLowerCase();
  if (!isEmailAddress(email)) {
    throw new IdentityRefused("agent_email_invalid", `That is not an email address: ${input.email}.`);
  }

  const owner = await getIdentity(db, input.ownerIdentityId);
  if (!owner || owner.kind !== "person" || owner.orgKind !== "home" || owner.status !== "active") {
    throw new IdentityRefused(
      "agent_owner_invalid",
      "An agent's owner must be an active person in your company.",
    );
  }

  const [home] = await db
    .select({ domain: orgs.domain })
    .from(orgs)
    .where(eq(orgs.id, owner.orgId))
    .limit(1);
  const signInDomains = new Set(
    [...(await allowedDomains(db)), home?.domain ?? ""].map((d) => d.toLowerCase()).filter(Boolean),
  );
  const domain = email.slice(email.lastIndexOf("@") + 1);
  if (signInDomains.has(domain)) {
    throw new IdentityRefused(
      "agent_email_on_signin_domain",
      `@${domain} is a domain this console admits by sign-in, so a Google or Microsoft account ` +
        `could arrive at the door with ${email}. Use an address on a domain nobody signs in with, ` +
        `such as ${agentEmailSuggestion(name, home?.domain ?? null) ?? `agent@agents.${domain}`}.`,
    );
  }

  return db.transaction(async (tx) => {
    if (await findByEmail(tx, email)) {
      throw new IdentityRefused("email_taken", `Someone here already has the address ${email}.`);
    }
    const id = newId("idn");
    const created = await tx
      .insert(identities)
      .values({ id, email, name, orgId: owner.orgId, kind: "agent", ownerIdentityId: owner.id })
      .returning();
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "identity.agent_created",
      entityType: "identity",
      entityId: id,
      after: { email, name, orgId: owner.orgId, ownerIdentityId: owner.id },
    });
    return created[0] as IdentityRow;
  });
}

export function agentEmailSuggestion(name: string, homeDomain: string | null): string | null {
  if (!homeDomain) return null;
  return `${slugify(name, { fallback: "agent" })}@agents.${homeDomain.toLowerCase()}`;
}

async function insertIdentity(
  tx: Tx,
  input: ProvisionIdentityInput & { signedIn: boolean; actorIdentityId: string | null },
): Promise<IdentityRow> {
  const id = newId("idn");
  const created = await tx
    .insert(identities)
    .values({
      id,
      email: input.email,
      name: input.name,
      image: input.image,
      orgId: input.orgId,
      lastLoginAt: input.signedIn ? sql`now()` : null,
    })
    .returning();

  await tx.insert(ssoLinks).values({
    id: newId("sso"),
    identityId: id,
    provider: input.provider,
    subject: input.subject,
  });

  await writeAudit(tx, {
    actorIdentityId: input.actorIdentityId,
    action: "identity.provisioned",
    entityType: "identity",
    entityId: id,
    after: { email: input.email, orgId: input.orgId, provider: input.provider },
  });

  return created[0] as IdentityRow;
}

/**
 * The deliberate link that case 3 above refuses to make by itself. Refuses when the identity already carries a
 * *different* subject for this provider: that is two people on one account.
 */
export async function linkSsoSubject(
  db: Db,
  identityId: string,
  provider: string,
  subject: string,
  actorIdentityId: string | null,
): Promise<void> {
  if (!subject) throw new IdentityRefused("subject_taken", "a subject must be non-empty");

  await db.transaction(async (tx) => {
    // An agent never holds a provider subject: a link would let a Google or Microsoft account become it. Refused
    // for every caller.
    const [target] = await tx
      .select({ kind: identities.kind })
      .from(identities)
      .where(eq(identities.id, identityId))
      .limit(1);
    if (target?.kind === "agent") {
      throw new IdentityRefused(
        "identity_is_agent",
        `identity ${identityId} is an agent; an agent never signs in, so it is never linked to a ${provider} account.`,
      );
    }

    const existing = await tx
      .select({ subject: ssoLinks.subject })
      .from(ssoLinks)
      .where(and(eq(ssoLinks.identityId, identityId), eq(ssoLinks.provider, provider)))
      .limit(1);

    if (existing[0] && existing[0].subject !== subject) {
      throw new IdentityRefused(
        "subject_taken",
        `identity ${identityId} is already linked to a different ${provider} subject.`,
      );
    }
    if (existing[0]) return;

    try {
      await tx
        .insert(ssoLinks)
        .values({ id: newId("sso"), identityId, provider, subject });
    } catch (error) {
      // The subject belongs to somebody else.
      if (isUniqueViolation(error)) {
        throw new IdentityRefused(
          "subject_taken",
          `that ${provider} account is already linked to another identity.`,
        );
      }
      throw error;
    }

    await writeAudit(tx, {
      actorIdentityId,
      action: "identity.sso_linked",
      entityType: "identity",
      entityId: identityId,
      after: { provider },
    });
  });
}

/**
 * Suspending revokes every grant **and** then kills every console session, in that order: if the session
 * deletion fails, the feed has already told every product.
 * Reinstating restores nothing by itself. With `giveBack`, the grants that suspension revoked are granted
 * again, each through `grantApp` and its checks.
 */
export async function setIdentityStatus(
  db: Db,
  identityId: string,
  status: "active" | "suspended",
  actorIdentityId: string | null,
  options: {
    /** A later sync may lift it. Any other status change clears the mark. */
    byDirectory?: boolean;
    giveBack?: boolean;
  } = {},
): Promise<{ revokedApps: AppId[]; givenBack: AppId[]; notGivenBack: AppId[] }> {
  if (status === "suspended" && identityId === actorIdentityId) {
    // An admin who suspends themselves revokes their own `management` grant, and the console has no other way back
    // in.
    throw new IdentityRefused(
      "cannot_suspend_self",
      "You cannot suspend yourself: you would lose Admin with no way back in. Ask another Owner to do it.",
    );
  }

  const before = await getIdentity(db, identityId);
  if (!before) throw new IdentityRefused("identity_not_found", `no identity ${identityId}`);

  let revokedApps: AppId[] = [];
  const givenBack: AppId[] = [];
  const notGivenBack: AppId[] = [];
  await db.transaction(async (tx) => {
    await lockManagementOwners(tx);
    // The identity's row first: a grant in flight holds a shared lock on it (`loadIdentityWithOrg`), so this waits
    // for it and the revocation below sees it.
    await tx.select({ id: identities.id }).from(identities).where(eq(identities.id, identityId)).for("update");
    if (status === "suspended") {
      revokedApps = await revokeAllForIdentity(tx, identityId, "identity_suspended", actorIdentityId);
    }
    const byDirectory = status === "suspended" && options.byDirectory === true;
    await tx
      .update(identities)
      .set({ status, suspendedByDirectory: byDirectory })
      .where(eq(identities.id, identityId));
    if (status === "suspended") {
      await tx.delete(authSessions).where(eq(authSessions.identityId, identityId));
    }
    if (status === "active" && before.status === "suspended" && options.giveBack) {
      for (const taken of await takenBySuspension(tx, identityId)) {
        try {
          await grantApp(tx, { identityId, app: taken.app, role: taken.role, actorIdentityId, directoryRuleId: taken.directoryRuleId });
          givenBack.push(taken.app);
        } catch (error) {
          if (!(error instanceof GrantRefused)) throw error;
          // `already_granted`: granted again by hand since.
          if (error.code !== "already_granted") notGivenBack.push(taken.app);
        }
      }
    }
    await writeAudit(tx, {
      actorIdentityId,
      action: status === "suspended" ? "identity.suspended" : "identity.reinstated",
      entityType: "identity",
      entityId: identityId,
      before: { status: before.status },
      after: { status, revokedApps, ...(byDirectory ? { byDirectory } : {}), ...(givenBack.length ? { givenBack } : {}) },
    });
  });

  return { revokedApps, givenBack, notGivenBack };
}

/** The column has no bound of its own, and a name is drawn in every list. */
export const IDENTITY_NAME_MAX = 120;

/**
 * The name is then chosen (`name_chosen`): a later Google or Microsoft sign-in leaves it, until the person
 * asks to follow their account again (`followSignInName`).
 */
export async function setIdentityName(db: Db, identityId: string, name: string, actorIdentityId: string | null): Promise<void> {
  const next = name.replace(/\s+/g, " ").trim();
  if (!next || next.length > IDENTITY_NAME_MAX) {
    throw new IdentityRefused("invalid_name", `a name is between 1 and ${IDENTITY_NAME_MAX} characters.`);
  }
  await db.transaction(async (tx) => {
    const rows = await tx.select({ name: identities.name }).from(identities).where(eq(identities.id, identityId)).limit(1);
    if (!rows[0]) throw new IdentityRefused("identity_not_found", `no identity ${identityId}`);
    if (rows[0].name === next) {
      await tx.update(identities).set({ nameChosen: true }).where(eq(identities.id, identityId));
      return;
    }
    await tx.update(identities).set({ name: next, nameChosen: true }).where(eq(identities.id, identityId));
    await writeAudit(tx, {
      actorIdentityId,
      action: "identity.renamed",
      entityType: "identity",
      entityId: identityId,
      before: { name: rows[0].name },
      after: { name: next },
    });
  });
}
