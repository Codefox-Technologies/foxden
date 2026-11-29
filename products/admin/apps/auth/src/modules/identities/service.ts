import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { newId } from "@/common/ids";
import type { Db, DbOrTx, Tx } from "@/db/client";
import { authSessions, identities, orgs, ssoLinks } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { lockManagementOwners, revokeAllForIdentity } from "@/modules/grants/service";
import { allowedDomains } from "@/modules/signin/policy";

/**
 * Identities — people, and how the providers know them.
 *
 * **The subject is the identity; the email is a display attribute.** Every
 * lookup on the sign-in path goes through {@link findBySsoSubject} first. An
 * address can be changed by its owner, reassigned by an IdP to a new hire, or
 * asserted by a provider that never verified it, so an email match is evidence
 * of nothing — it may still *block* a sign-in (an address whose domain now
 * resolves elsewhere), never grant one.
 */

export class IdentityRefused extends Error {
  constructor(
    readonly code:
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
    this.name = "IdentityRefused";
  }
}

export interface IdentityRow {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  /** True once the name was set on purpose; a provider sign-in then leaves it. Read where a sign-in needs it. */
  nameChosen?: boolean;
  status: "active" | "suspended";
  /** `agent` never signs in — see {@link createAgentIdentity}. */
  kind: "person" | "agent";
  /** The person answerable for an agent; null for every person. */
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
  // A blank subject must never match a row. Google will not send one, but the
  // cost of the guard is a branch and the cost of its absence is every identity
  // with a NULL-ish link becoming reachable by an empty credential.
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

export interface IdentityListRow extends IdentityWithOrg {
  apps: Array<{ app: AppId; role: string }>;
  /** An agent's owner, by name (or address when unnamed); null for a person. */
  ownerName: string | null;
  directorySource: "google" | "entra" | null;
}

/**
 * The console's people list, with each person's live grants folded in.
 *
 * The grants arrive as an aggregated JSON array from one correlated subquery
 * rather than a second round trip per row — the N+1 version renders identically
 * and turns a 200-person list into 201 queries.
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
      // Raw, fully-qualified SQL rather than interpolated table objects — the
      // interpolation renders `identities.id` as a bare `"id"`, which this
      // query's join to `orgs` makes ambiguous (Postgres 42702, at runtime, so
      // a typecheck never sees it). See the same note in orgs/service.ts.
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
      // The live directory of their org that knows them — its provider's
      // subject is bound to them — or null.
      directorySource: sql<"google" | "entra" | null>`(
        select c.provider
        from directory_connections c
        join sso_links s on s.provider = c.provider and s.identity_id = identities.id
        where c.org_id = identities.org_id and c.disconnected_at is null
        limit 1
      )`,
    })
    .from(identities)
    .innerJoin(orgs, eq(identities.orgId, orgs.id))
    .orderBy(asc(orgs.name), asc(identities.email))
    .limit(Math.min(options.limit ?? 200, 1000));

  // Email is matched case-insensitively: the column holds whatever case the
  // provider sent, and a caller typing an address should not have to guess it.
  // `query` is free text: any part of the name or the address, any case, with
  // LIKE's own wildcards taken literally.
  const words = options.query?.trim();
  const pattern = words ? `%${words.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : undefined;
  const filters = [
    options.orgId ? eq(identities.orgId, options.orgId) : undefined,
    options.email ? sql`lower(identities.email) = ${options.email.toLowerCase()}` : undefined,
    pattern ? sql`(identities.email ilike ${pattern} or identities.name ilike ${pattern})` : undefined,
  ].filter((f) => f !== undefined);
  return filters.length > 0 ? query.where(and(...filters)) : query;
}

export interface ProvisionIdentityInput {
  email: string;
  name: string | null;
  image: string | null;
  orgId: string;
  provider: string;
  subject: string;
}

/**
 * Create-or-update the identity behind a verified provider subject, and bind
 * the subject to it.
 *
 * Idempotent — it runs on every sign-in, not only the first. The three cases:
 *
 *  1. **Subject known.** That row is the person, whatever the address says now;
 *     the address follows the subject, because the subject is the identity.
 *  2. **Subject unknown, address unknown.** A new identity, bound to the
 *     subject as it is created.
 *  3. **Subject unknown, address known.** Refused. A pre-existing row with this
 *     address belongs to a different subject or to none, and the address is the
 *     only thing connecting them — which is exactly the evidence that is not
 *     good enough. A human links it deliberately with {@link linkSsoSubject}.
 */
export async function provisionFromSso(
  db: Db,
  input: ProvisionIdentityInput,
): Promise<IdentityRow> {
  const email = input.email.trim().toLowerCase();

  return db.transaction(async (tx) => {
    const bySubject = await findBySsoSubject(tx, input.provider, input.subject);

    if (bySubject) {
      // Case 1. The org is NOT rewritten from the address: an identity that
      // moved organizations is a decision, not a side effect of a rename, and
      // the sign-in path refuses the mismatch rather than following it.
      const patch: Record<string, unknown> = { lastLoginAt: sql`now()` };
      if (bySubject.email !== email) patch.email = email;
      // A name set on purpose (on /profile, or by an owner) is kept; only an unchosen one follows the provider.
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
      // Case 3.
      throw new IdentityRefused(
        "email_taken",
        `an identity already exists for ${email} and it is not bound to this ` +
          "provider subject. Link it deliberately rather than signing in as it.",
      );
    }

    // Case 2. Self-provisioned: there is no administrator to attribute this
    // to, and inventing one would put a name on an act nobody performed.
    return insertIdentity(tx, { ...input, email, signedIn: true, actorIdentityId: null });
  });
}

/**
 * Create a person who has not signed in yet, bound to a provider subject — a
 * directory sync's `create` (`modules/directory`).
 *
 * **One person per email**, and one per subject: an existing row with either
 * is refused rather than reused or renamed. `provisionFromSso` follows a known
 * subject to its row and rewrites the address, which is right at sign-in and
 * wrong here — a directory must never rename somebody in another org.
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

export interface CreateAgentInput {
  name: string;
  email: string;
  /** The person answerable for the agent: an active person in the home org. */
  ownerIdentityId: string;
  actorIdentityId: string;
}

/**
 * Create an agent: a non-human principal that reaches the products through the
 * `codefox` suite MCP under its own name.
 *
 * It lives in the home org (its owner's), is active, and has **no
 * `sso_links` row** — and unlike every other unlinked identity, none can ever
 * be added: `linkSsoSubject` and both sign-in paths refuse an agent. Its
 * address is a name, not a mailbox, so it must sit on no domain this console
 * admits by sign-in (the home org's own, or `SIGNIN_ALLOWED_DOMAINS`): a Google
 * account on an admitted domain could otherwise arrive at the door with it.
 * `<slug>@agents.<home-domain>` is the shape the console suggests.
 */
export async function createAgentIdentity(db: Db, input: CreateAgentInput): Promise<IdentityRow> {
  const name = input.name.trim();
  if (!name) throw new IdentityRefused("agent_name_required", "An agent needs a name.");
  if (name.length > 200) throw new IdentityRefused("agent_name_required", "A name is at most 200 characters.");

  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) {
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

/** `<slug>@agents.<home-domain>`, the address the console suggests for an agent. */
export function agentEmailSuggestion(name: string, homeDomain: string | null): string | null {
  if (!homeDomain) return null;
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${slug || "agent"}@agents.${homeDomain.toLowerCase()}`;
}

/** The identity row, its subject link and the audit row, in the caller's transaction. */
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
 * Bind a provider subject to an existing identity — the deliberate link that
 * case 3 above refuses to perform automatically.
 *
 * Refuses when the identity already carries a *different* subject for this
 * provider: that is two people on one account, and failing loudly is correct.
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
    // An agent never signs in, so it never holds a provider subject: a link
    // here would be the one row that lets a Google or Microsoft account become
    // it. Refused for every caller — a first sign-in's claim, a directory
    // sync, an administrator.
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
      // `sso_links_provider_subject_uq` — the subject belongs to somebody else.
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
 * Suspend or reinstate a person.
 *
 * Suspending revokes every grant they hold **and** kills every console session
 * they have, in that order. The order matters: revoking first means that even
 * if the session deletion fails, the feed has already told every product to
 * drop them.
 *
 * Reinstating restores nothing. Grants are re-granted deliberately, because
 * "give them back exactly what they had" is a decision that should be made by
 * someone looking at what that was.
 */
export async function setIdentityStatus(
  db: Db,
  identityId: string,
  status: "active" | "suspended",
  actorIdentityId: string | null,
  options: {
    /**
     * The suspension is a directory sync's, so a later sync may lift it. Any
     * other status change — by hand, or a reinstatement — clears the mark.
     */
    byDirectory?: boolean;
  } = {},
): Promise<{ revokedApps: AppId[] }> {
  if (status === "suspended" && identityId === actorIdentityId) {
    // Not paternalism: an admin who suspends themselves revokes their own
    // `management` grant, and the console has no other way back in.
    throw new IdentityRefused(
      "cannot_suspend_self",
      "You cannot suspend yourself: you would lose Admin with no way back in. Ask another Owner to do it.",
    );
  }

  const before = await getIdentity(db, identityId);
  if (!before) throw new IdentityRefused("identity_not_found", `no identity ${identityId}`);

  let revokedApps: AppId[] = [];
  await db.transaction(async (tx) => {
    await lockManagementOwners(tx);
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
    await writeAudit(tx, {
      actorIdentityId,
      action: status === "suspended" ? "identity.suspended" : "identity.reinstated",
      entityType: "identity",
      entityId: identityId,
      before: { status: before.status },
      after: { status, revokedApps, ...(byDirectory ? { byDirectory } : {}) },
    });
  });

  return { revokedApps };
}

/** The longest name kept for a person: the column has no bound of its own, and a name is drawn in every list. */
export const IDENTITY_NAME_MAX = 120;

/**
 * Set the name a person is shown by, in every product (the person on `/profile`, or an owner on People). For
 * somebody who signed in with an emailed link there is no provider to supply one, so until this they are their
 * address everywhere. The name is then chosen (`name_chosen`, 0048): a later Google or Microsoft sign-in leaves it,
 * until the person asks to follow their account again (`followSignInName`).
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

/** Move a person to a different org, revoking everything on the way.
 *
 *  A grant is scoped by the org that held it — `fennec` is grantable only in
 *  the home org — so carrying grants across would be exactly the privilege
 *  escalation invariant 4 exists to prevent. */
export async function moveIdentityToOrg(
  db: Db,
  identityId: string,
  orgId: string,
  actorIdentityId: string | null,
): Promise<void> {
  const before = await getIdentity(db, identityId);
  if (!before) throw new IdentityRefused("identity_not_found", `no identity ${identityId}`);
  // An agent lives in the home org, beside the person who owns it; a move
  // would also leave its suite keys live in an org it was never made for.
  if (before.kind === "agent") {
    throw new IdentityRefused("identity_is_agent", "an agent lives in the home organization and cannot be moved.");
  }
  if (before.orgId === orgId) return;

  const target = await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.id, orgId)).limit(1);
  if (!target[0]) throw new IdentityRefused("org_not_found", `no organization ${orgId}`);

  await db.transaction(async (tx) => {
    await lockManagementOwners(tx);
    await revokeAllForIdentity(tx, identityId, "identity_suspended", actorIdentityId);
    await tx.update(identities).set({ orgId }).where(eq(identities.id, identityId));
    await writeAudit(tx, {
      actorIdentityId,
      action: "identity.moved",
      entityType: "identity",
      entityId: identityId,
      before: { orgId: before.orgId },
      after: { orgId },
    });
  });
}

/** Recent sign-ins, for the dashboard's activity strip. */
export async function recentLogins(db: DbOrTx, limit = 8): Promise<IdentityWithOrg[]> {
  return db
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
    .where(sql`${identities.lastLoginAt} is not null`)
    .orderBy(desc(identities.lastLoginAt))
    .limit(limit);
}
