import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  isGrantable,
  isRoleValid,
  type OrgKind,
} from "@codefox/shared/auth/grants.ts";
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import type { AppId, RevocationReason } from "@codefox/shared/contracts/events.ts";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { newId } from "@/common/ids";
import { levelLabel } from "@/lib/access-words";
import type { Db, DbOrTx } from "@/db/client";
import { accessEvents, appGrants, appIdentities, identities, orgs } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { estateClients } from "@/modules/oidc/clients";
import { MANAGES, OWNER_MANAGES_ALL, ownerIsBehind, ownerManages } from "./owner-rule";

/**
 * These refusals are the enforcement of who may hold which product; the console only hides what is not
 * grantable. Every write does three things in one transaction: change `app_grants`, append to `access_events`
 * (or no app hears of it) and write `audit_log` (or nobody can attribute it).
 */

export class GrantRefused extends Error {
  readonly code: | "identity_not_found"
      | "org_not_found"
      | "app_not_grantable_to_org"
      | "role_not_in_app_vocabulary"
      | "identity_suspended"
      | "org_not_active"
      | "already_granted"
      | "grant_not_found"
      | "last_management_owner"
      | "agent_member_only"
      | "agent_no_management"
      | "agent_link_unconfirmed"
      | "owner_manages_every_product";
  constructor(
    code:
      | "identity_not_found"
      | "org_not_found"
      | "app_not_grantable_to_org"
      | "role_not_in_app_vocabulary"
      | "identity_suspended"
      | "org_not_active"
      | "already_granted"
      | "grant_not_found"
      | "last_management_owner"
      | "agent_member_only"
      | "agent_no_management"
      | "agent_link_unconfirmed"
      | "owner_manages_every_product",
    message: string,
  ) {
    super(message);
    this.code = code;
    this.name = "GrantRefused";
  }
}

/** Serializes changes that could remove Admin's final active human owner. */
export async function lockManagementOwners(tx: DbOrTx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('codefox-admin:management-owners'))`);
}

/** Called under the management lock, before any grant or identity is changed. */
async function assertOwnerRemains(tx: DbOrTx, identityId: string): Promise<void> {
  const owners = await tx.select({ id: identities.id }).from(appGrants)
    .innerJoin(identities, eq(identities.id, appGrants.identityId))
    .innerJoin(orgs, eq(orgs.id, identities.orgId))
    .where(and(
      eq(appGrants.app, "management"), eq(appGrants.role, "owner"), isNull(appGrants.revokedAt),
      eq(identities.status, "active"), eq(identities.kind, "person"),
      eq(orgs.status, "active"), eq(orgs.kind, "home"),
    ));
  if (owners.length === 1 && owners[0]!.id === identityId) {
    throw new GrantRefused("last_management_owner", "This is the last active workspace owner. Make someone else an owner first.");
  }
}

export async function activeOwnerExists(db: DbOrTx): Promise<boolean> {
  const [owner] = await db.select({ id: identities.id }).from(appGrants)
    .innerJoin(identities, eq(identities.id, appGrants.identityId))
    .innerJoin(orgs, eq(orgs.id, identities.orgId))
    .where(and(
      eq(appGrants.app, "management"), eq(appGrants.role, "owner"), isNull(appGrants.revokedAt),
      eq(identities.status, "active"), eq(identities.kind, "person"),
      eq(orgs.status, "active"), eq(orgs.kind, "home"),
    ))
    .limit(1);
  return Boolean(owner);
}

/**
 * The check and the grant share the management lock, so people signing in at the same moment cannot each see
 * "no Owner" and all become one. Null when an Owner already exists.
 */
export async function grantFirstOwner(db: Db, input: GrantInput): Promise<GrantRow | null> {
  return db.transaction(async (tx) => {
    await lockManagementOwners(tx);
    if (await activeOwnerExists(tx)) return null;
    return grantApp(tx, input);
  });
}

/**
 * A first grant comes before the product account it gives access to, and `access_events.external_user_id` is
 * NOT NULL, so the row carries a sentinel no product user id can equal. `linkAppIdentity` emits the grant
 * again with the real id. The colon is legal in `codeShapedId`.
 */
function unlinkedExternalId(identityId: string): string {
  return `unlinked:${identityId}`;
}

function ruleSource(input: GrantInput): { directoryRuleId?: string } {
  return input.directoryRuleId ? { directoryRuleId: input.directoryRuleId } : {};
}

async function resolveExternalUserId(
  db: DbOrTx,
  identityId: string,
  app: AppId,
): Promise<string> {
  const rows = await db
    .select({ externalUserId: appIdentities.externalUserId })
    .from(appIdentities)
    .where(and(eq(appIdentities.identityId, identityId), eq(appIdentities.app, app)))
    .limit(1);
  return rows[0]?.externalUserId ?? unlinkedExternalId(identityId);
}

interface GrantInput {
  identityId: string;
  app: AppId;
  /** The target app's own word. Never translated. */
  role: string;
  actorIdentityId: string | null;
  /** Absent for a grant made by hand. Only a rule-sourced grant is ever revoked or re-roled by a directory sync. */
  directoryRuleId?: string | null;
}

interface GrantRow {
  id: string;
  identityId: string;
  app: AppId;
  role: string;
  grantedAt: Date;
  revokedAt: Date | null;
}

/** The checks run in order of blast radius, largest first, so the refusal code names the most important reason. */
export async function grantApp(db: DbOrTx, input: GrantInput): Promise<GrantRow> {
  return db.transaction(async (tx) => {
    if (input.app === "management") await lockManagementOwners(tx);
    const subject = await loadIdentityWithOrg(tx, input.identityId);
    assertMayHold(subject, input.app, input.role);

    const externalUserId = await resolveExternalUserId(tx, input.identityId, input.app);
    const id = newId("grt");

    // `app_grants_live_uq` makes a double click idempotent; its violation becomes a readable refusal here.
    let inserted: { id: string; grantedAt: Date }[];
    try {
      inserted = await tx
        .insert(appGrants)
        .values({
          id,
          identityId: input.identityId,
          app: input.app,
          role: input.role,
          grantedBy: input.actorIdentityId,
          directoryRuleId: input.directoryRuleId ?? null,
        })
        .returning({ id: appGrants.id, grantedAt: appGrants.grantedAt });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new GrantRefused(
          "already_granted",
          `${input.app} is already granted to this identity; revoke it first to change the role.`,
        );
      }
      throw error;
    }

    const grantedAt = inserted[0]!.grantedAt;

    await tx.insert(accessEvents).values({
      id: newId("evt"),
      kind: "granted",
      identityId: input.identityId,
      app: input.app,
      externalUserId,
      // The DB check enforces NULL for a grant; a reason here would fail a consumer's schema.
      reason: null,
    });

    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "grant.created",
      entityType: "app_grant",
      entityId: id,
      after: { identityId: input.identityId, app: input.app, role: input.role, ...ruleSource(input) },
    });

    return {
      id,
      identityId: input.identityId,
      app: input.app,
      role: input.role,
      grantedAt,
      revokedAt: null,
    };
  });
}

/**
 * No live grant: a plain grant. Same role: nothing, so a double submit never puts a revoke and grant pair in
 * the feed. Different role: the old row is revoked and a new one inserted, in ONE transaction.
 * Never `UPDATE ... SET role`: that rewrites the audit trail and emits no event, so products would keep the
 * old role. The feed has no `role_changed` kind, and adding one would break the consumers.
 */
export async function setAppRole(
  db: Db,
  input: GrantInput,
): Promise<{ outcome: "granted" | "unchanged" | "role_changed"; previousRole: string | null }> {
  return db.transaction(async (tx) => {
    if (input.app === "management") await lockManagementOwners(tx);
    const subject = await loadIdentityWithOrg(tx, input.identityId);
    // A role change is a grant and must not be a way around its checks.
    assertMayHold(subject, input.app, input.role);

    const live = await tx
      .select({ id: appGrants.id, role: appGrants.role })
      .from(appGrants)
      .where(
        and(
          eq(appGrants.identityId, input.identityId),
          eq(appGrants.app, input.app),
          isNull(appGrants.revokedAt),
        ),
      )
      .limit(1);

    const current = live[0];
    if (current?.role === input.role) {
      return { outcome: "unchanged" as const, previousRole: current.role };
    }
    if (input.role !== MANAGES) await assertNotOwnersProduct(tx, input.identityId, input.app);

    if (input.app === "management" && current?.role === "owner" && input.role !== "owner") {
      await assertOwnerRemains(tx, input.identityId);
    }
    const externalUserId = await resolveExternalUserId(tx, input.identityId, input.app);

    if (current) {
      await tx
        .update(appGrants)
        .set({ revokedAt: sql`now()` })
        .where(eq(appGrants.id, current.id));

      await tx.insert(accessEvents).values({
        id: newId("evt"),
        kind: "revoked",
        identityId: input.identityId,
        app: input.app,
        externalUserId,
        // Not a new "role changed" reason: the reasons are a shared contract, and a consumer that does not know a
        // value rejects the whole feed page.
        reason: "grant_revoked",
      });
    }

    const id = newId("grt");
    await tx.insert(appGrants).values({
      id,
      identityId: input.identityId,
      app: input.app,
      role: input.role,
      grantedBy: input.actorIdentityId,
      directoryRuleId: input.directoryRuleId ?? null,
    });

    await tx.insert(accessEvents).values({
      id: newId("evt"),
      kind: "granted",
      identityId: input.identityId,
      app: input.app,
      externalUserId,
      reason: null,
    });

    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: current ? "grant.role_changed" : "grant.created",
      entityType: "app_grant",
      entityId: id,
      before: current ? { app: input.app, role: current.role } : undefined,
      after: { identityId: input.identityId, app: input.app, role: input.role, ...ruleSource(input) },
    });

    return {
      outcome: current ? ("role_changed" as const) : ("granted" as const),
      previousRole: current?.role ?? null,
    };
  });
}

interface RevokeInput {
  identityId: string;
  app: AppId;
  reason: RevocationReason;
  actorIdentityId: string | null;
}

/**
 * `revoked_at`, never DELETE: the row is the audit trail and the feed replays from it. Revoking frees the
 * partial unique index, so the person can be granted again.
 */
export async function revokeApp(db: Db, input: RevokeInput): Promise<void> {
  await db.transaction(async (tx) => {
    if (input.app === "management") await lockManagementOwners(tx);
    const live = await tx
      .select({ id: appGrants.id, role: appGrants.role })
      .from(appGrants)
      .where(
        and(
          eq(appGrants.identityId, input.identityId),
          eq(appGrants.app, input.app),
          isNull(appGrants.revokedAt),
        ),
      )
      .limit(1);

    const grant = live[0];
    if (!grant) {
      throw new GrantRefused(
        "grant_not_found",
        `no live ${input.app} grant for this identity.`,
      );
    }

    if (input.app === "management" && grant.role === "owner") await assertOwnerRemains(tx, input.identityId);
    await assertNotOwnersProduct(tx, input.identityId, input.app);

    await tx
      .update(appGrants)
      .set({ revokedAt: sql`now()` })
      .where(eq(appGrants.id, grant.id));

    const externalUserId = await resolveExternalUserId(tx, input.identityId, input.app);

    await tx.insert(accessEvents).values({
      id: newId("evt"),
      kind: "revoked",
      identityId: input.identityId,
      app: input.app,
      externalUserId,
      reason: input.reason,
    });

    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "grant.revoked",
      entityType: "app_grant",
      entityId: grant.id,
      before: { app: input.app, role: grant.role },
      after: { reason: input.reason },
    });
  });
}

/**
 * One feed row per app in one transaction, so no consumer sees a half-suspended person. An empty array is a
 * no-op, not a failure.
 */
export async function revokeAllForIdentity(
  db: DbOrTx,
  identityId: string,
  reason: RevocationReason,
  actorIdentityId: string | null,
): Promise<AppId[]> {
  return db.transaction(async (tx) => {
    await lockManagementOwners(tx);
    const live = await tx
      .select({ id: appGrants.id, app: appGrants.app, role: appGrants.role })
      .from(appGrants)
      .where(and(eq(appGrants.identityId, identityId), isNull(appGrants.revokedAt)));

    if (live.length === 0) return [];
    if (live.some((grant) => grant.app === "management" && grant.role === "owner")) {
      await assertOwnerRemains(tx, identityId);
    }

    // Exactly the grants read above, so every one revoked here has its feed row and audit entry.
    await tx
      .update(appGrants)
      .set({ revokedAt: sql`now()` })
      .where(and(inArray(appGrants.id, live.map((grant) => grant.id)), isNull(appGrants.revokedAt)));

    for (const grant of live) {
      const externalUserId = await resolveExternalUserId(tx, identityId, grant.app);
      await tx.insert(accessEvents).values({
        id: newId("evt"),
        kind: "revoked",
        identityId,
        app: grant.app,
        externalUserId,
        reason,
      });
      await writeAudit(tx, {
        actorIdentityId,
        action: "grant.revoked",
        entityType: "app_grant",
        entityId: grant.id,
        before: { app: grant.app, role: grant.role },
        after: { reason },
      });
    }

    return live.map((g) => g.app);
  });
}

/**
 * Emits any live grant again with the product's own user id: until then the feed row carries {@link
 * unlinkedExternalId}, which no product matches, so a first grant would never reach it.
 */
export async function linkAppIdentity(
  db: Db,
  input: {
    identityId: string;
    app: AppId;
    externalUserId: string;
    actorIdentityId?: string | null;
    /**
     * An agent is linked only on `created` or `exists` from a member invitation, never from a product's sign-in
     * report or an import: a user id from anywhere else may be a human's.
     */
    provisionResult?: string;
  },
): Promise<{ linked: boolean; reemitted: boolean }> {
  return db.transaction(async (tx) => {
    const [subject] = await tx
      .select({ kind: identities.kind })
      .from(identities)
      .where(eq(identities.id, input.identityId))
      .limit(1);
    if (subject?.kind === "agent" && input.provisionResult !== "created" && input.provisionResult !== "exists") {
      throw new GrantRefused(
        "agent_link_unconfirmed",
        `an agent is linked to a ${input.app} account only when ${input.app} created it or confirmed it is the agent's.`,
      );
    }

    const existing = await tx
      .select({ id: appIdentities.id, externalUserId: appIdentities.externalUserId })
      .from(appIdentities)
      .where(and(eq(appIdentities.identityId, input.identityId), eq(appIdentities.app, input.app)))
      .limit(1);

    if (existing[0]) {
      // Re-pointing an identity at another product account is never an update: it would inherit somebody else's
      // rows.
      if (existing[0].externalUserId !== input.externalUserId) {
        throw new GrantRefused(
          "already_granted",
          `identity ${input.identityId} is already linked to a different ${input.app} account.`,
        );
      }
      return { linked: false, reemitted: false };
    }

    await tx.insert(appIdentities).values({
      id: newId("lnk"),
      identityId: input.identityId,
      app: input.app,
      externalUserId: input.externalUserId,
    });

    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId ?? null,
      action: "app_identity.linked",
      entityType: "app_identity",
      entityId: input.identityId,
      after: { app: input.app, externalUserId: input.externalUserId },
    });

    const live = await tx
      .select({ id: appGrants.id })
      .from(appGrants)
      .where(
        and(
          eq(appGrants.identityId, input.identityId),
          eq(appGrants.app, input.app),
          isNull(appGrants.revokedAt),
        ),
      )
      .limit(1);

    if (!live[0]) return { linked: true, reemitted: false };

    await tx.insert(accessEvents).values({
      id: newId("evt"),
      kind: "granted",
      identityId: input.identityId,
      app: input.app,
      externalUserId: input.externalUserId,
      reason: null,
    });

    return { linked: true, reemitted: true };
  });
}

/**
 * So a reinstatement gives back exactly those. Matched by the time of the suspension (its audit row and
 * revocations share one transaction's clock), so a grant taken away by hand earlier is not among them.
 */
export async function takenBySuspension(
  db: DbOrTx,
  identityId: string,
): Promise<Array<{ app: AppId; role: string; directoryRuleId: string | null }>> {
  return db
    .select({ app: appGrants.app, role: appGrants.role, directoryRuleId: appGrants.directoryRuleId })
    .from(appGrants)
    .where(
      and(
        eq(appGrants.identityId, identityId),
        sql`${appGrants.revokedAt} = (select max(a.created_at) from audit_log a where a.action = 'identity.suspended' and a.entity_type = 'identity' and a.entity_id = ${identityId})`,
      ),
    )
    .orderBy(appGrants.app);
}

/**
 * The product's own rule keeps its last manager switched on (`people-master.ts`, `kept`), so the Owner is told
 * before suspending. Admin's reading of its own grants; the product's rule is the authority.
 */
export async function onlyManagerOf(db: DbOrTx, identityId: string): Promise<AppId[]> {
  const rows = await db.execute<{ app: AppId }>(sql`
    select g.app from app_grants g
    where g.identity_id = ${identityId} and g.revoked_at is null and g.role = ${MANAGES} and g.app <> 'management'
      and exists (select 1 from app_identities mine where mine.identity_id = g.identity_id and mine.app = g.app)
      and not exists (
        select 1 from app_grants o
        join identities i on i.id = o.identity_id and i.status = 'active' and i.kind = 'person'
        join app_identities link on link.identity_id = o.identity_id and link.app = o.app
        where o.app = g.app and o.role = ${MANAGES} and o.revoked_at is null and o.identity_id <> g.identity_id
      )
    order by g.app`);
  return [...rows].map((row) => row.app);
}

export async function grantsForIdentity(
  db: DbOrTx,
  identityId: string,
): Promise<Array<{ app: AppId; role: string; grantedAt: Date }>> {
  return db
    .select({ app: appGrants.app, role: appGrants.role, grantedAt: appGrants.grantedAt })
    .from(appGrants)
    .where(and(eq(appGrants.identityId, identityId), isNull(appGrants.revokedAt)))
    .orderBy(appGrants.app);
}

/**
 * The console's own door check, asked about `management` on every request. Products must never ask this
 * service during a request; reading its own tables is fine.
 */
export async function hasLiveGrant(
  db: DbOrTx,
  identityId: string,
  app: AppId,
): Promise<{ role: string } | null> {
  const rows = await db
    .select({ role: appGrants.role })
    .from(appGrants)
    .where(
      and(
        eq(appGrants.identityId, identityId),
        eq(appGrants.app, app),
        isNull(appGrants.revokedAt),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export function ownerProducts(clients: ReadonlyArray<{ app: AppId }> = estateClients()): AppId[] {
  return clients.map((client) => client.app).filter((app) => ownerManages(app) && isRoleValid(app, MANAGES));
}

/**
 * Says which products changed; nothing for anybody who is not a live Owner. Each goes through `setAppRole`, so
 * every rule holds and a second call changes nothing. A refusal is skipped. Never called by a deploy or a
 * sign-in: an Owner from before the rule keeps their access until an Owner applies it.
 */
export async function ownerManagesProducts(
  db: Db,
  input: { identityId: string; actorIdentityId: string | null },
): Promise<AppId[]> {
  const console = await hasLiveGrant(db, input.identityId, "management");
  if (console?.role !== "owner") return [];
  const changed: AppId[] = [];
  for (const app of ownerProducts()) {
    try {
      const result = await setAppRole(db, { identityId: input.identityId, app, role: MANAGES, actorIdentityId: input.actorIdentityId });
      if (result.outcome !== "unchanged") changed.push(app);
    } catch (error) {
      if (!(error instanceof GrantRefused)) throw error;
    }
  }
  return changed;
}

/** Whom a person asks for what only an Owner gives. */
export async function activeOwners(db: DbOrTx): Promise<Array<{ id: string; name: string | null; email: string }>> {
  return db.selectDistinct({ id: identities.id, name: identities.name, email: identities.email }).from(appGrants)
    .innerJoin(identities, eq(identities.id, appGrants.identityId))
    .where(and(
      eq(appGrants.app, "management"), eq(appGrants.role, "owner"), isNull(appGrants.revokedAt),
      eq(identities.status, "active"), eq(identities.kind, "person"),
    ))
    .orderBy(identities.email);
}

export async function ownersBehind(db: DbOrTx): Promise<Array<{ identityId: string; missing: AppId[] }>> {
  const owners = await db.select({ id: identities.id }).from(appGrants)
    .innerJoin(identities, eq(identities.id, appGrants.identityId))
    .innerJoin(orgs, eq(orgs.id, identities.orgId))
    .where(and(
      eq(appGrants.app, "management"), eq(appGrants.role, "owner"), isNull(appGrants.revokedAt),
      eq(identities.status, "active"), eq(identities.kind, "person"),
      eq(orgs.status, "active"), eq(orgs.kind, "home"),
    ));
  const products = ownerProducts();
  const behind: Array<{ identityId: string; missing: AppId[] }> = [];
  for (const owner of owners) {
    const missing = ownerIsBehind(await grantsForIdentity(db, owner.id), products);
    if (missing.length > 0) behind.push({ identityId: owner.id, missing });
  }
  return behind;
}

/**
 * Lower their level for Admin first: otherwise the console would say "can manage every product" over a record
 * that says otherwise. A product this deployment no longer registers stays revocable.
 */
async function assertNotOwnersProduct(tx: DbOrTx, identityId: string, app: AppId): Promise<void> {
  if (!ownerProducts().includes(app)) return;
  const console = await hasLiveGrant(tx, identityId, "management");
  if (console?.role === "owner") throw new GrantRefused("owner_manages_every_product", OWNER_MANAGES_ALL);
}

/**
 * The one role an agent may hold in any app. An `admin` agent would count toward a product's last-admin guard
 * and reach its admin-only tools, and `management:owner` would let a model reading untrusted text change who
 * can reach production.
 */
export const AGENT_ROLE = "member";

/** In level words, never stored roles. */
export function agentLevelRefusal(app: AppId, role: string): string {
  const product = SUITE_APPS.find((entry) => entry.id === app)?.name ?? app;
  return `An agent can only be given ${levelLabel(app, AGENT_ROLE)} in ${product}. ${levelLabel(app, role)} is for a person.`;
}

/** Checked in order of blast radius, largest first, for a grant and a role change alike. */
function assertMayHold(subject: IdentityWithOrg, app: AppId, role: string): void {
  // Fennec has no tenancy columns, so a `fennec` grant to a client-org identity would be access to every record
  // there.
  if (!isGrantable(app, subject.orgKind)) {
    throw new GrantRefused(
      "app_not_grantable_to_org",
      `${app} may only be granted inside the home organization; ${subject.orgId} is a ${subject.orgKind} org.`,
    );
  }
  // Refused, never mapped onto the nearest word: that is how `member` becomes `owner`.
  if (!isRoleValid(app, role)) {
    throw new GrantRefused("role_not_in_app_vocabulary", `"${role}" is not a role ${app} understands.`);
  }
  assertAgentRole(subject, app, role);
  if (subject.status !== "active") {
    throw new GrantRefused("identity_suspended", "a suspended identity cannot be granted access; reinstate it first.");
  }
  if (subject.orgStatus !== "active") {
    throw new GrantRefused("org_not_active", `organization ${subject.orgId} is ${subject.orgStatus}.`);
  }
}

function assertAgentRole(subject: IdentityWithOrg, app: AppId, role: string): void {
  // Not even `management:member`: it serves every person's address to a model that also reads untrusted text.
  if (subject.kind === "agent" && app === "management") {
    throw new GrantRefused("agent_no_management", "An agent cannot be given access to Admin: Admin is for people only.");
  }
  if (subject.kind === "agent" && role !== AGENT_ROLE) {
    throw new GrantRefused("agent_member_only", agentLevelRefusal(app, role));
  }
}

interface IdentityWithOrg {
  id: string;
  status: "active" | "suspended";
  kind: "person" | "agent";
  orgId: string;
  orgKind: OrgKind;
  orgStatus: "active" | "suspended" | "offboarded";
}

async function loadIdentityWithOrg(db: DbOrTx, identityId: string): Promise<IdentityWithOrg> {
  const rows = await db
    .select({
      id: identities.id,
      status: identities.status,
      kind: identities.kind,
      orgId: identities.orgId,
      orgKind: orgs.kind,
      orgStatus: orgs.status,
    })
    .from(identities)
    .innerJoin(orgs, eq(identities.orgId, orgs.id))
    .where(eq(identities.id, identityId))
    .limit(1)
    // Held until the grant commits. A suspension updates that row, so either it waits and then revokes this grant,
    // or this read waits and sees it.
    .for("share");

  const row = rows[0];
  if (!row) {
    throw new GrantRefused("identity_not_found", `no identity ${identityId}`);
  }
  return row;
}

