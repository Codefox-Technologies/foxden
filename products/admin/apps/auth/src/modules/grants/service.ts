import { and, desc, eq, isNull, sql } from "drizzle-orm";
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
 * Grants: who may use which product, at which role.
 *
 * This module is where invariant 4 is actually enforced. The console UI hides
 * ungrantable apps, but a UI check is a suggestion — the refusals here are the
 * enforcement, and they run whether the caller is a form action, a seed script
 * or a future importer.
 *
 * Every write does three things in one transaction:
 *
 *   1. mutate `app_grants`,
 *   2. append to `access_events` — the feed consumers poll,
 *   3. write an `audit_log` row.
 *
 * Splitting them would let a grant exist that no app ever hears about (2 lost)
 * or a change nobody can attribute (3 lost). Both have happened to somebody.
 */

export class GrantRefused extends Error {
  constructor(
    readonly code:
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
    this.name = "GrantRefused";
  }
}

/** Serialize changes that can remove Admin's final active human owner. */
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

/** Is there an active person in the home organization who is an Owner? */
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
 * Make `input.identityId` the console's first Owner, only if there is still none. The check and the grant share the
 * management lock, so identities signing in at the same moment cannot each see "no Owner" and all become one.
 * Returns null when an Owner already exists.
 */
export async function grantFirstOwner(db: Db, input: GrantInput): Promise<GrantRow | null> {
  return db.transaction(async (tx) => {
    await lockManagementOwners(tx);
    if (await activeOwnerExists(tx)) return null;
    return grantApp(tx, input);
  });
}

/**
 * The `external_user_id` written to a feed row for an identity with no account
 * in the target app yet.
 *
 * `access_events.external_user_id` is NOT NULL because a consumer must be able
 * to find its own row without a join — but a *first* grant necessarily precedes
 * the account it grants access to, since the account is created by the first
 * SSO login. So the row carries a sentinel that no product user id can collide
 * with, and consumers simply never match it.
 *
 * Nothing is lost by that: `linkAppIdentity` re-emits the grant with the real
 * id the moment the product reports one, so the feed converges on a matchable
 * row rather than requiring one up front. The colon is permitted by
 * `codeShapedId`, so the sentinel is a legal value on the wire.
 */
export function unlinkedExternalId(identityId: string): string {
  return `unlinked:${identityId}`;
}

/** The audit trail's note that a directory rule, not a hand, made the grant. */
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

export interface GrantInput {
  identityId: string;
  app: AppId;
  /** The target app's own word. Never translated — see invariant 2. */
  role: string;
  actorIdentityId: string | null;
  /**
   * The directory rule this grant comes from (`modules/directory`), or absent
   * for a grant made by hand. Only a rule-sourced grant is ever revoked or
   * re-roled by a directory sync.
   */
  directoryRuleId?: string | null;
}

export interface GrantRow {
  id: string;
  identityId: string;
  app: AppId;
  role: string;
  grantedAt: Date;
  revokedAt: Date | null;
}

/**
 * Grant an app to an identity.
 *
 * The order of the checks below is the order of blast radius, largest first:
 * whether this org may hold this app at all, then whether the word means
 * anything to that app, then whether the parties are in a state that can hold a
 * grant. A caller reading the refusal code learns the most important reason,
 * not the first one a shorter list happened to hit.
 */
export async function grantApp(db: DbOrTx, input: GrantInput): Promise<GrantRow> {
  return db.transaction(async (tx) => {
    if (input.app === "management") await lockManagementOwners(tx);
    const subject = await loadIdentityWithOrg(tx, input.identityId);

    // Invariant 4, at the write point. Fennec has no tenancy columns, so a
    // `fennec` grant to a client-org identity is not "access to their CRM" —
    // it is access to ours, including every other client's records.
    if (!isGrantable(input.app, subject.orgKind)) {
      throw new GrantRefused(
        "app_not_grantable_to_org",
        `${input.app} may only be granted inside the home organization; ` +
          `${subject.orgId} is a ${subject.orgKind} org.`,
      );
    }

    // Invariant 2. A word outside the target app's vocabulary is refused rather
    // than mapped onto the nearest one — the nearest one is how `member`
    // becomes `owner`.
    if (!isRoleValid(input.app, input.role)) {
      throw new GrantRefused(
        "role_not_in_app_vocabulary",
        `"${input.role}" is not a role ${input.app} understands.`,
      );
    }
    assertAgentRole(subject, input.app, input.role);

    if (subject.status !== "active") {
      throw new GrantRefused(
        "identity_suspended",
        "a suspended identity cannot be granted access; reinstate it first.",
      );
    }
    if (subject.orgStatus !== "active") {
      throw new GrantRefused(
        "org_not_active",
        `organization ${subject.orgId} is ${subject.orgStatus}.`,
      );
    }

    const externalUserId = await resolveExternalUserId(tx, input.identityId, input.app);
    const id = newId("grt");

    // The partial unique index (`app_grants_live_uq`, on revoked_at IS NULL) is
    // what makes a double-clicked button idempotent rather than two rows the
    // revoke path would have to find both of. Catching its violation here turns
    // that database fact into a readable refusal.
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
      // NULL for a grant, and the DB check constraint enforces that pairing —
      // a grant carrying a revocation reason would fail a consumer's schema.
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
 * Set the role an identity holds in an app, whatever they hold now.
 *
 * The operation the console's grant controls actually perform. `grantApp`
 * refuses when a live grant exists ("revoke it first to change the role"),
 * which is correct as a primitive and unusable as a UI: promoting somebody from
 * `member` to `owner` meant revoking their access and re-granting it, which
 * emits a revocation the products act on — Arctic drops their session — for a
 * change that was never meant to take anything away.
 *
 * Three outcomes, and the caller is told which:
 *
 *  - **No live grant** → a plain grant. Identical to `grantApp`.
 *  - **Live grant, same role** → nothing. Idempotent on purpose: a double-
 *    submitted form must not produce a revoke/grant pair in the feed.
 *  - **Live grant, different role** → the old row is revoked and a new one
 *    inserted, in ONE transaction.
 *
 * That last case is a revoke plus a grant rather than an `UPDATE ... SET role`
 * because `app_grants` is the audit trail and the feed replays from it. Editing
 * the role in place would rewrite history — "held owner since March" when they
 * held member until today — and would emit no event at all, leaving every
 * product still enforcing the old role until something unrelated resynced them.
 * The feed has no `role_changed` kind, and adding one would be a breaking change
 * to two deployed consumers; a revoked/granted pair on the same cursor run is
 * already exactly what a consumer needs to converge.
 */
export async function setAppRole(
  db: Db,
  input: GrantInput,
): Promise<{ outcome: "granted" | "unchanged" | "role_changed"; previousRole: string | null }> {
  return db.transaction(async (tx) => {
    if (input.app === "management") await lockManagementOwners(tx);
    const subject = await loadIdentityWithOrg(tx, input.identityId);

    // The same three validations as `grantApp`, in the same order, because a
    // role change is a grant and must not be a way around them.
    if (!isGrantable(input.app, subject.orgKind)) {
      throw new GrantRefused(
        "app_not_grantable_to_org",
        `${input.app} may only be granted inside the home organization; ` +
          `${subject.orgId} is a ${subject.orgKind} org.`,
      );
    }
    if (!isRoleValid(input.app, input.role)) {
      throw new GrantRefused(
        "role_not_in_app_vocabulary",
        `"${input.role}" is not a role ${input.app} understands.`,
      );
    }
    assertAgentRole(subject, input.app, input.role);
    if (subject.status !== "active") {
      throw new GrantRefused(
        "identity_suspended",
        "a suspended identity cannot be granted access; reinstate it first.",
      );
    }
    if (subject.orgStatus !== "active") {
      throw new GrantRefused(
        "org_not_active",
        `organization ${subject.orgId} is ${subject.orgStatus}.`,
      );
    }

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
        // `grant_revoked`, not a bespoke "role changed" reason: the revocation
        // reasons are a frozen shared contract, and a consumer that does not
        // know a new value would reject the whole feed page.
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

export interface RevokeInput {
  identityId: string;
  app: AppId;
  reason: RevocationReason;
  actorIdentityId: string | null;
}

/**
 * Withdraw an app from an identity.
 *
 * `revoked_at`, never DELETE: the row is the audit trail, the feed replays from
 * it, and "never had access" must stay distinguishable from "had it until
 * Tuesday". Revoking also frees the partial unique index, so the same person
 * can be re-granted later without the record of the loss being erased.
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
 * Revoke every live grant an identity holds, in one transaction.
 *
 * The operation behind "suspend this person": one feed row per app, all on the
 * same cursor run, so no consumer sees a half-suspended user. Returns the apps
 * it acted on — an empty array is a no-op, not a failure.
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

    await tx
      .update(appGrants)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(appGrants.identityId, identityId), isNull(appGrants.revokedAt)));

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
 * Record that `identityId` is user `externalUserId` in `app`, and re-emit any
 * live grant so the feed carries a row the product can actually match.
 *
 * Called by a product the first time an SSO identity signs in and it creates
 * (or finds) its own account. Until then the grant's feed row carries
 * {@link unlinkedExternalId}, which no product user id collides with — so
 * without this re-emission a first grant would be invisible to its consumer
 * forever, and the console's core action would silently do nothing.
 */
export async function linkAppIdentity(
  db: Db,
  input: {
    identityId: string;
    app: AppId;
    externalUserId: string;
    actorIdentityId?: string | null;
    /**
     * The member-invitation answer this link comes from, when it comes from
     * one (`modules/provision`). An agent is linked only on `created` or
     * `exists`: never from a product's sign-in report (`/api/link`,
     * `/api/apps/link`, which an agent never makes), an import, or any other
     * answer — a user id from anywhere else may be a human's.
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
      // Already linked. Re-pointing an identity at a different product account
      // is not an update — it is either a product that re-issued a user id
      // (which it must not) or an attempt to inherit someone else's rows. The
      // `(app, external_user_id)` unique would refuse the second case anyway;
      // refusing here makes the reason legible.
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

export interface GrantWithIdentity extends GrantRow {
  email: string;
  name: string | null;
  orgId: string;
  orgName: string;
}

export async function listGrants(
  db: DbOrTx,
  options: { app?: AppId; orgId?: string; liveOnly?: boolean; limit?: number } = {},
): Promise<GrantWithIdentity[]> {
  const conditions = [];
  if (options.app) conditions.push(eq(appGrants.app, options.app));
  if (options.orgId) conditions.push(eq(identities.orgId, options.orgId));
  if (options.liveOnly !== false) conditions.push(isNull(appGrants.revokedAt));

  const query = db
    .select({
      id: appGrants.id,
      identityId: appGrants.identityId,
      app: appGrants.app,
      role: appGrants.role,
      grantedAt: appGrants.grantedAt,
      revokedAt: appGrants.revokedAt,
      email: identities.email,
      name: identities.name,
      orgId: identities.orgId,
      orgName: orgs.name,
    })
    .from(appGrants)
    .innerJoin(identities, eq(appGrants.identityId, identities.id))
    .innerJoin(orgs, eq(identities.orgId, orgs.id))
    .orderBy(desc(appGrants.grantedAt))
    .limit(Math.min(options.limit ?? 200, 500));

  return conditions.length ? query.where(sql.join(conditions, sql` and `)) : query;
}

/** Live grants for one identity, in the shape the console's row renders. */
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
 * Does this identity hold a live grant for `app` right now?
 *
 * The console's own door check — it asks this about `management` on every
 * request, against its own database. That is not a violation of invariant 1:
 * the rule forbids *products* asking this service during a request, and this
 * service reading its own tables is the thing the rule tells products to
 * delegate to.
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

/** The connected products an Owner manages (`./owner-rule.ts`): every product this deployment registers, bar the ones the rule leaves alone. */
export function ownerProducts(clients: ReadonlyArray<{ app: AppId }> = estateClients()): AppId[] {
  return clients.map((client) => client.app).filter((app) => ownerManages(app) && isRoleValid(app, MANAGES));
}

/**
 * Give an Owner every connected product at "can manage", and say which ones that changed.
 *
 * Nothing for anybody who is not a live Owner. Each product goes through `setAppRole`, so the feed, the audit log
 * and invariants 2 to 4 hold exactly as for a hand-made grant, and a second call changes nothing. A refusal (the
 * person or their organization is not active) is skipped: the rule never makes a grant the service would not.
 * Called where somebody becomes an Owner (the console's level control, an invitation, the first Owner), and from
 * People for the Owners `ownersBehind` names. Never at a deploy or a sign-in by itself: an Owner from before the rule
 * keeps exactly the access they had until an Owner applies it.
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

/** The active Owners who do not manage every connected product yet, with what each is missing. */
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
 * An Owner's product is not lowered or taken away while they are an Owner: the console would say "can manage every
 * product" over a record that says otherwise. Lower their level for Admin
 * first; from then on each product is theirs to change like anybody's. A product this deployment no longer
 * registers is left revocable, as it is for everyone.
 */
async function assertNotOwnersProduct(tx: DbOrTx, identityId: string, app: AppId): Promise<void> {
  if (!ownerProducts().includes(app)) return;
  const console = await hasLiveGrant(tx, identityId, "management");
  if (console?.role === "owner") throw new GrantRefused("owner_manages_every_product", OWNER_MANAGES_ALL);
}

/**
 * The one role an agent may hold in any app: `member`, the least powerful word
 * in every vocabulary. An `admin` agent would count toward a product's
 * last-admin guard and reach its admin-only tools, and `management:owner`
 * would let a model reading untrusted text change who can reach production.
 */
export const AGENT_ROLE = "member";

/** The refusal for an agent given more than `AGENT_ROLE`, in level words and the product's name, never stored roles. */
export function agentLevelRefusal(app: AppId, role: string): string {
  const product = SUITE_APPS.find((entry) => entry.id === app)?.name ?? app;
  return `An agent can only be given ${levelLabel(app, AGENT_ROLE)} in ${product}. ${levelLabel(app, role)} is for a person.`;
}

function assertAgentRole(subject: IdentityWithOrg, app: AppId, role: string): void {
  // Not even `management:member`: through the codefox gateway it serves the
  // console's read tools, which is every person's address in every org, to a
  // model that also reads untrusted text.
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
    .limit(1);

  const row = rows[0];
  if (!row) {
    throw new GrantRefused("identity_not_found", `no identity ${identityId}`);
  }
  return row;
}

