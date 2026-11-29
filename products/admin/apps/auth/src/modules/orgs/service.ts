import { asc, count, eq, isNull, sql } from "drizzle-orm";
import { APP_IDS, type AppId } from "@codefox/shared/contracts/events.ts";
import { APP_ROLE_VOCABULARY } from "@codefox/shared/auth/grants.ts";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { isFreeMailDomain } from "@codefox/shared/tenancy/domains.ts";
import { orgIdFromSlug } from "@/common/ids";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { appGrants, identities, orgs } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { revokeAllForIdentity } from "@/modules/grants/service";

/**
 * Organizations — the tenancy boundary the whole service is scoped by.
 *
 * Two things here are not conveniences:
 *
 *  - **`autoProvision` defaults to false.** Mapping a domain to an org says
 *    "addresses here belong to this org *if* they get in", not "everyone here
 *    may get in". Turning it on admits every Google and Microsoft account on
 *    that domain, which is a decision someone should have to make: an Owner
 *    makes it on Sign-in, for the home org as for any other (a new install's
 *    home org used to start with it on; it starts off, and
 *    organizations made before keep what they hold). It is never on for a
 *    public mail domain ({@link joinByDomainRefusal}).
 *  - **Offboarding revokes, it does not delete.** The rows are the audit trail,
 *    and the feed replays from them.
 */

export class OrgRefused extends Error {
  constructor(
    readonly code:
      | "org_not_found"
      | "duplicate_domain"
      | "invalid_domain"
      | "duplicate_id"
      | "cannot_offboard_home"
      | "home_org_is_singular"
      | "public_mail_domain"
      | "name_too_long",
    message: string,
  ) {
    super(message);
    this.name = "OrgRefused";
  }
}

export interface OrgRow {
  id: string;
  name: string;
  domain: string | null;
  kind: "home" | "client";
  status: "active" | "suspended" | "offboarded";
  autoProvision: boolean;
  appEnabled: Record<string, boolean>;
  createdAt: Date;
  suspendedAt: Date | null;
}

export interface OrgWithCounts extends OrgRow {
  identityCount: number;
  liveGrantCount: number;
  /** See {@link suiteRunWithoutAsking}. */
  suiteRunWithoutAsking: boolean;
}

/** The `orgs.settings` key behind {@link suiteRunWithoutAsking}. */
export const SUITE_RUN_WITHOUT_ASKING_KEY = "suiteRunWithoutAsking";

/**
 * Whether the `foxden` gateway may answer a product's confirm prompt for this
 * organisation's people, in live and scheduled calls alike, and advertise every
 * tool as allowed. On unless an owner turned it off (product owner:
 * every tool available and allowed by default, never approved one by one):
 * absence is on, so a new organisation runs without asking, and only the
 * stored boolean `false` is off, so every owner who chose off keeps it. An
 * organisation that does not exist is off: there is nobody to answer for.
 * It stays a setting, never a constant.
 */
export async function suiteRunWithoutAsking(db: DbOrTx, orgId: string): Promise<boolean> {
  const rows = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId)).limit(1);
  const row = rows[0];
  return row !== undefined && row.settings?.[SUITE_RUN_WITHOUT_ASKING_KEY] !== false;
}

export async function setSuiteRunWithoutAsking(
  db: Db,
  input: { orgId: string; value: boolean; actorIdentityId: string | null },
): Promise<void> {
  await db.transaction(async (tx) => {
    const before = await suiteRunWithoutAsking(tx, input.orgId);
    const updated = await tx
      .update(orgs)
      .set({ settings: sql`${orgs.settings} || ${JSON.stringify({ [SUITE_RUN_WITHOUT_ASKING_KEY]: input.value })}::jsonb` })
      .where(eq(orgs.id, input.orgId))
      .returning({ id: orgs.id });
    if (updated.length === 0) throw new OrgRefused("org_not_found", `no organization ${input.orgId}`);
    if (before === input.value) return;
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "org.suite_run_without_asking",
      entityType: "org",
      entityId: input.orgId,
      before: { [SUITE_RUN_WITHOUT_ASKING_KEY]: before },
      after: { [SUITE_RUN_WITHOUT_ASKING_KEY]: input.value },
    });
  });
}

export async function listOrgs(db: DbOrTx): Promise<OrgWithCounts[]> {
  // Two correlated subqueries rather than two LEFT JOINs with a GROUP BY: the
  // joins would multiply rows against each other (an org with 3 identities and
  // 5 grants yields 15) and every count would be wrong in a way that looks
  // plausible. Correlated scalars cannot do that.
  const rows = await db
    .select({
      id: orgs.id,
      name: orgs.name,
      domain: orgs.domain,
      kind: orgs.kind,
      status: orgs.status,
      autoProvision: orgs.autoProvision,
      appEnabled: orgs.appEnabled,
      createdAt: orgs.createdAt,
      suspendedAt: orgs.suspendedAt,
      // The same rule as `suiteRunWithoutAsking`: on unless the stored value is exactly `false`.
      suiteRunWithoutAsking: sql<boolean>`coalesce(orgs.settings -> 'suiteRunWithoutAsking' <> 'false'::jsonb, true)`,
      // Written as raw, fully-qualified SQL rather than by interpolating the
      // Drizzle table objects. Interpolation renders a column as a bare `"id"`
      // inside a subquery, which is ambiguous the moment the subquery joins a
      // table that also has one — Postgres refuses with 42702, and it refuses
      // at runtime, so a typecheck says nothing about it. Naming the aliases
      // here makes every reference unambiguous by construction.
      identityCount: sql<number>`(
        select count(*)::int from identities oi where oi.org_id = orgs.id
      )`,
      liveGrantCount: sql<number>`(
        select count(*)::int from app_grants og
        join identities ogi on ogi.id = og.identity_id
        where ogi.org_id = orgs.id and og.revoked_at is null
      )`,
    })
    .from(orgs)
    .orderBy(asc(orgs.kind), asc(orgs.name));

  return rows as OrgWithCounts[];
}

export async function getOrg(db: DbOrTx, id: string): Promise<OrgRow | null> {
  const rows = await db.select().from(orgs).where(eq(orgs.id, id)).limit(1);
  return (rows[0] as OrgRow | undefined) ?? null;
}

export interface CreateOrgInput {
  /** Free text; the id is derived from `slug`, not from this. */
  name: string;
  /** Becomes `org_<slug>`. Human-written, because org ids go in env and URLs. */
  slug: string;
  domain?: string | null;
  autoProvision?: boolean;
  appEnabled?: Partial<Record<AppId, boolean>>;
  actorIdentityId: string | null;
}

/**
 * Create a client org. There is no path here that creates a *home* org — see
 * {@link ensureHomeOrg}, which is the only one, and which the database backs up
 * with `orgs_single_home`.
 */
export async function createOrg(db: Db, input: CreateOrgInput): Promise<OrgRow> {
  const id = orgIdFromSlug(input.slug);
  const domain = checkedDomain(input.domain);
  const refusal = joinByDomainRefusal(domain, input.autoProvision ?? false);
  if (refusal) throw new OrgRefused("public_mail_domain", refusal);

  return db.transaction(async (tx) => {
    try {
      const inserted = await tx
        .insert(orgs)
        .values({
          id,
          name: input.name.trim(),
          domain,
          kind: "client",
          autoProvision: input.autoProvision ?? false,
          appEnabled: (input.appEnabled ?? {}) as Record<string, boolean>,
        })
        .returning();

      const row = inserted[0] as OrgRow;
      await writeAudit(tx, {
        actorIdentityId: input.actorIdentityId,
        action: "org.created",
        entityType: "org",
        entityId: id,
        after: { name: row.name, domain: row.domain, autoProvision: row.autoProvision },
      });
      return row;
    } catch (error) {
      if (isUniqueViolation(error)) {
        // Two different uniques can fire here and they mean different things to
        // the person filling in the form: a taken slug is "pick another name",
        // a taken domain is "that company already exists".
        throw new OrgRefused(
          String(error).includes("domain") ? "duplicate_domain" : "duplicate_id",
          `an organization already exists with that ${
            String(error).includes("domain") ? "domain" : "id"
          }.`,
        );
      }
      throw error;
    }
  });
}

export interface UpdateOrgInput {
  name?: string;
  domain?: string | null;
  autoProvision?: boolean;
  appEnabled?: Partial<Record<AppId, boolean>>;
  actorIdentityId: string | null;
}

export async function updateOrg(db: Db, id: string, input: UpdateOrgInput): Promise<OrgRow> {
  return db.transaction(async (tx) => {
    const before = await getOrg(tx, id);
    if (!before) throw new OrgRefused("org_not_found", `no organization ${id}`);

    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch.name = input.name.trim();
    // Judged only when it changes: a form that sends the stored domain back with a new name must not be refused
    // over a value an earlier release (or the installer's own address) put there.
    if (input.domain !== undefined) {
      const domain = normalizeDomain(input.domain);
      patch.domain = domain === before.domain ? domain : checkedDomain(domain);
    }
    if (input.autoProvision !== undefined) patch.autoProvision = input.autoProvision;
    if (input.appEnabled !== undefined) patch.appEnabled = input.appEnabled;

    if (Object.keys(patch).length === 0) return before;

    // Joining by domain, turned on for a public mail domain (or the domain changed to one while it is on). An
    // organization that already holds that pair is not refused its other edits: stored values are left as they are.
    const domain = "domain" in patch ? (patch.domain as string | null) : before.domain;
    const joins = "autoProvision" in patch ? Boolean(patch.autoProvision) : before.autoProvision;
    const refusal = joinByDomainRefusal(domain, joins);
    if (refusal && !(before.autoProvision && before.domain === domain)) throw new OrgRefused("public_mail_domain", refusal);

    // The one unique an edit can hit is the domain (the id never changes), and
    // it is the same refusal `createOrg` gives — a text the settings form can
    // show, rather than a raw constraint error on the error page.
    const updated = await tx
      .update(orgs)
      .set(patch)
      .where(eq(orgs.id, id))
      .returning()
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) {
          throw new OrgRefused("duplicate_domain", "an organization already exists with that domain.");
        }
        throw error;
      });
    const after = updated[0] as OrgRow;

    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "org.updated",
      entityType: "org",
      entityId: id,
      // Only the fields that changed, not the whole row — an audit table is
      // read by everyone with console access and kept for years.
      before: pick(before, Object.keys(patch)),
      after: pick(after, Object.keys(patch)),
    });
    return after;
  });
}

/**
 * Suspend or offboard an org, revoking every grant every one of its identities
 * holds, in one transaction.
 *
 * This is the operation that makes "one identity belongs to exactly one org"
 * worth its cost: because membership is a column and not a graph, killing a
 * tenant's access is a bounded loop over that tenant's people rather than a
 * traversal that might miss someone.
 *
 * The home org cannot be offboarded. Offboarding it would revoke `management`
 * from every console admin — including the one clicking the button — leaving a
 * service nobody can log in to and no path back that does not involve psql.
 */
export async function setOrgStatus(
  db: Db,
  id: string,
  status: "active" | "suspended" | "offboarded",
  actorIdentityId: string | null,
): Promise<void> {
  const org = await getOrg(db, id);
  if (!org) throw new OrgRefused("org_not_found", `no organization ${id}`);

  if (org.kind === "home" && status !== "active") {
    throw new OrgRefused(
      "cannot_offboard_home",
      "the home organization cannot be suspended or offboarded: doing so would " +
        "revoke `management` from every console admin, including you.",
    );
  }

  if (status !== "active") {
    // Revocations first, and deliberately outside the status update's own
    // transaction boundary in the sense that each identity's revocation is its
    // own transaction: a partial failure leaves *fewer* people with access, not
    // more. Failing closed is the only acceptable direction here.
    const members = await db
      .select({ id: identities.id })
      .from(identities)
      .where(eq(identities.orgId, id));

    const reason = status === "offboarded" ? "org_offboarded" : "identity_suspended";
    for (const member of members) {
      await revokeAllForIdentity(db, member.id, reason, actorIdentityId);
    }
  }

  await db.transaction(async (tx) => {
    await tx
      .update(orgs)
      .set({ status, suspendedAt: status === "active" ? null : sql`now()` })
      .where(eq(orgs.id, id));

    await writeAudit(tx, {
      actorIdentityId,
      action: status === "active" ? "org.reinstated" : `org.${status}`,
      entityType: "org",
      entityId: id,
      before: { status: org.status },
      after: { status },
    });
  });
}

/**
 * Find or create the single home org named by `HOME_ORG_ID`.
 *
 * Called on the sign-in path so a fresh deployment has somewhere to put its
 * first admin. Idempotent, and safe to race: two concurrent first sign-ins both
 * try to insert, one loses on `orgs_single_home`, and the loser re-reads.
 */
export async function ensureHomeOrg(db: Db, domain: string | null): Promise<OrgRow> {
  const id = env().HOME_ORG_ID;

  const existing = await getOrg(db, id);
  if (existing) return existing;

  // Someone may already hold `kind='home'` under a *different* id — a renamed
  // HOME_ORG_ID, most likely. That is a configuration error, and creating a
  // second home org is not the recovery: the partial unique index would refuse
  // it anyway, and the message should say why rather than surfacing a
  // constraint name.
  const otherHome = await db
    .select({ id: orgs.id })
    .from(orgs)
    .where(eq(orgs.kind, "home"))
    .limit(1);
  if (otherHome[0]) {
    throw new OrgRefused(
      "home_org_is_singular",
      `HOME_ORG_ID is ${id} but the home organization in this database is ` +
        `${otherHome[0].id}. Point the variable at it, or rename the row: never both.`,
    );
  }

  try {
    const inserted = await db
      .insert(orgs)
      .values({
        id,
        // The name the installer was given (`ORG_NAME`, from `foxden init`),
        // else the installing company's domain rather than "Codefox": on a
        // client's own box the home org is *their* staff, and an owner can
        // rename it on Home or Company. No domain yet → a neutral placeholder.
        name: homeOrgName(domain),
        domain: normalizeDomain(domain),
        kind: "home",
        // Off: nobody joins by being on the company's domain until an Owner
        // says so on Sign-in. It used to start on, so a new install let in
        // every Google and Microsoft account on the installer's domain before
        // anybody had decided that (F24). The first Owner does
        // not need it: the bootstrap address is admitted by name
        // (`admitsNewAccount` in `modules/signin/service.ts`).
        autoProvision: false,
        // Derived, not listed. The hand-written version said
        // `{recall, fennec, management}` and was never revisited when corsac
        // shipped, so a fresh install's home org came up missing the product
        // its own staff sign documents with. The rule is "every app that has
        // roles to grant" — the same rule GRANTABLE_APPS uses on the access
        // page — so it picked up `pulse` for free when Pulse gained a
        // vocabulary, and will pick up the next app the same way.
        appEnabled: homeOrgAppsEnabled(),
      })
      .returning();
    return inserted[0] as OrgRow;
  } catch (error) {
    if (isUniqueViolation(error)) {
      const raced = await getOrg(db, id);
      if (raced) return raced;
    }
    throw error;
  }
}

/** What a new home org is called: the installer's `ORG_NAME`, else its domain, else a neutral placeholder. */
export function homeOrgName(domain: string | null): string {
  return env().ORG_NAME?.trim() || normalizeDomain(domain) || "Home organization";
}

/**
 * The `app_enabled` map a freshly created home org starts with: every app that
 * declares a role vocabulary, i.e. every app a grant can actually name.
 *
 * Note this map is advisory today — nothing reads it for enforcement, which is
 * why the drift went unnoticed. It is still the operator's first impression of
 * which products a tenant has, so it should be true.
 */
export function homeOrgAppsEnabled(): Record<string, boolean> {
  return Object.fromEntries(
    APP_IDS.filter((app) => APP_ROLE_VOCABULARY[app].length > 0).map((app) => [app, true]),
  );
}

/**
 * Why "let anyone on this domain join" may not be on for this domain, as a sentence for the form, or `null` when
 * it may. A public mail domain (gmail.com, outlook.com and the rest of the suite's one list,
 * `NON_PROVISIONABLE_DOMAINS`) is not a company: anybody can get an address there.
 */
export function joinByDomainRefusal(domain: string | null, autoProvision: boolean): string | null {
  if (!autoProvision || !domain || !isFreeMailDomain(domain)) return null;
  return (
    `${domain} is a public mail domain: anybody can get an address there, so letting everyone on it join would ` +
    "let in strangers. Leave this off and invite those people instead."
  );
}

/** Which org an address belongs to, by domain. `null` when nothing maps. */
export async function orgForDomain(db: DbOrTx, domain: string): Promise<OrgRow | null> {
  const rows = await db
    .select()
    .from(orgs)
    .where(eq(orgs.domain, domain.trim().toLowerCase()))
    .limit(1);
  return (rows[0] as OrgRow | undefined) ?? null;
}

/** Headline numbers for the dashboard. One round trip, no joins to multiply. */
export async function suiteCounts(db: DbOrTx): Promise<{
  orgs: number;
  activeOrgs: number;
  identities: number;
  /** People and agents who are not suspended: the People badge, and what Home's People figure adds up to. */
  activeIdentities: number;
  liveGrants: number;
}> {
  const [orgTotals] = await db
    .select({
      total: count(),
      active: sql<number>`count(*) filter (where ${orgs.status} = 'active')::int`,
    })
    .from(orgs);
  const [identityTotal] = await db
    .select({ total: count(), active: sql<number>`count(*) filter (where ${identities.status} = 'active')::int` })
    .from(identities);
  const [grantTotal] = await db
    .select({ total: count() })
    .from(appGrants)
    .where(isNull(appGrants.revokedAt));

  return {
    orgs: orgTotals?.total ?? 0,
    activeOrgs: orgTotals?.active ?? 0,
    identities: identityTotal?.total ?? 0,
    activeIdentities: identityTotal?.active ?? 0,
    liveGrants: grantTotal?.total ?? 0,
  };
}

/** Lowercased, stripped of a leading `@` and any scheme someone pasted. An
 *  empty result is `null`, never `""` — `orgs.domain` is unique, and two orgs
 *  with an empty-string domain would collide where two with none do not. */
function normalizeDomain(domain: string | null | undefined): string | null {
  if (!domain) return null;
  const cleaned = domain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^@/, "")
    .replace(/\/.*$/, "");
  return cleaned || null;
}

/** A host name of two or more labels, each 1 to 63 letters, digits or inner hyphens, ending in a letter label. */
const DOMAIN_SHAPE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * A domain a person typed, normalized, or refused. The domain decides who may join the organization without an
 * invitation (`autoProvision`), so a typo, a whole address or a free-mail provider is refused here, not stored:
 * `gmail.com` on the home organization would admit every Google account.
 */
export function checkedDomain(domain: string | null | undefined): string | null {
  const cleaned = normalizeDomain(domain);
  if (cleaned === null) return null;
  if (!DOMAIN_SHAPE.test(cleaned)) {
    throw new OrgRefused("invalid_domain", `"${cleaned}" is not an email domain. Give the part after the @, like acme.com.`);
  }
  if (isFreeMailDomain(cleaned)) {
    throw new OrgRefused("invalid_domain", `${cleaned} is a personal email provider, not a company's domain. Invite people on it one by one instead.`);
  }
  return cleaned;
}

function pick<T extends object>(row: T, keys: string[]): Record<string, unknown> {
  const source = row as Record<string, unknown>;
  return Object.fromEntries(keys.filter((k) => k in source).map((k) => [k, source[k]]));
}

