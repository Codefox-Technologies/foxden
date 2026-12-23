import { asc, eq, sql } from "drizzle-orm";
import { APP_IDS, type AppId } from "@codefox/shared/contracts/events.ts";
import { APP_ROLE_VOCABULARY } from "@codefox/shared/auth/grants.ts";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { isFreeMailDomain } from "@codefox/shared/tenancy/domains.ts";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { orgs } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";

/**
 * **`autoProvision` defaults to false**: turning it on admits every Google and Microsoft account on the
 * domain, which an Owner must decide on Sign-in. Never on for a public mail domain ({@link
 * joinByDomainRefusal}).
 * **Offboarding revokes, it does not delete**: the rows are the audit trail, and the feed replays from them.
 */

export class OrgRefused extends Error {
  readonly code: | "org_not_found"
      | "duplicate_domain"
      | "invalid_domain"
      | "home_org_is_singular"
      | "public_mail_domain"
      | "name_too_long";
  constructor(
    code:
      | "org_not_found"
      | "duplicate_domain"
      | "invalid_domain"
      | "home_org_is_singular"
      | "public_mail_domain"
      | "name_too_long",
    message: string,
  ) {
    super(message);
    this.code = code;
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

interface OrgWithCounts extends OrgRow {
  identityCount: number;
  liveGrantCount: number;
  suiteRunWithoutAsking: boolean;
}

const SUITE_RUN_WITHOUT_ASKING_KEY = "suiteRunWithoutAsking";

/**
 * Whether the gateway may answer a product's confirm prompt for this organisation's people. On unless an owner
 * turned it off: absence is on, and only the stored boolean `false` is off. An organisation that does not
 * exist is off.
 */
export async function suiteRunWithoutAsking(db: DbOrTx, orgId: string): Promise<boolean> {
  const rows = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId)).limit(1);
  const row = rows[0];
  return row !== undefined && row.settings?.[SUITE_RUN_WITHOUT_ASKING_KEY] !== false;
}

const OUTSIDE_WAITS_KEY = "outsideWaits";

/**
 * Whether what an assistant sends outside the company waits for a person (`suite-mcp/outside.ts`). On unless
 * an Owner turned it off; an organisation that cannot be found has it on. No tool changes it: an assistant
 * could otherwise let itself through.
 */
export async function outsideWaits(db: DbOrTx, orgId: string): Promise<boolean> {
  const [row] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId)).limit(1);
  return row?.settings?.[OUTSIDE_WAITS_KEY] !== false;
}

type SwitchInput = { orgId: string; value: boolean; actorIdentityId: string | null };

const setSwitch = (key: string, action: string, read: typeof outsideWaits) => (db: Db, input: SwitchInput): Promise<void> =>
  db.transaction(async (tx) => {
    const before = await read(tx, input.orgId);
    const updated = await tx
      .update(orgs)
      .set({ settings: sql`${orgs.settings} || ${JSON.stringify({ [key]: input.value })}::jsonb` })
      .where(eq(orgs.id, input.orgId))
      .returning({ id: orgs.id });
    if (updated.length === 0) throw new OrgRefused("org_not_found", `no organization ${input.orgId}`);
    if (before === input.value) return;
    await writeAudit(tx, { actorIdentityId: input.actorIdentityId, action, entityType: "org", entityId: input.orgId, before: { [key]: before }, after: { [key]: input.value } });
  });

export const setSuiteRunWithoutAsking = setSwitch(SUITE_RUN_WITHOUT_ASKING_KEY, "org.suite_run_without_asking", suiteRunWithoutAsking);
export const setOutsideWaits = setSwitch(OUTSIDE_WAITS_KEY, "org.outside_waits", outsideWaits);

export async function listOrgs(db: DbOrTx): Promise<OrgWithCounts[]> {
  // Correlated subqueries, not two LEFT JOINs with a GROUP BY: the joins would multiply rows, and every count
  // would be wrong in a way that looks plausible.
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
      // Raw, fully qualified SQL: interpolating the table renders a bare `"id"`, ambiguous inside a subquery
      // (Postgres 42702, only at runtime).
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

interface UpdateOrgInput {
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
    // Judged only when it changes: a form that sends the stored domain back must not be refused over an older
    // value.
    if (input.domain !== undefined) {
      const domain = normalizeDomain(input.domain);
      patch.domain = domain === before.domain ? domain : checkedDomain(domain);
    }
    if (input.autoProvision !== undefined) patch.autoProvision = input.autoProvision;
    if (input.appEnabled !== undefined) patch.appEnabled = input.appEnabled;

    if (Object.keys(patch).length === 0) return before;

    // Refuses turning it on for a public mail domain. An organization that already holds that pair is not refused
    // its other edits.
    const domain = "domain" in patch ? (patch.domain as string | null) : before.domain;
    const joins = "autoProvision" in patch ? Boolean(patch.autoProvision) : before.autoProvision;
    const refusal = joinByDomainRefusal(domain, joins);
    if (refusal && !(before.autoProvision && before.domain === domain)) throw new OrgRefused("public_mail_domain", refusal);

    // The one unique an edit can hit is the domain, so it is said in words.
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
      // Only the fields that changed: everyone with console access reads the audit table.
      before: pick(before, Object.keys(patch)),
      after: pick(after, Object.keys(patch)),
    });
    return after;
  });
}

/**
 * Safe to race: of two concurrent first sign-ins one loses on `orgs_single_home` and reads again.
 * `ownerDomain` is the first Owner's. A personal address (gmail.com) says nothing about the company, and an Owner may let
 * everybody at the company's domain join, so then it is the first domain this console was told of, or none.
 */
export async function ensureHomeOrg(db: Db, ownerDomain: string | null): Promise<OrgRow> {
  const id = env().HOME_ORG_ID;
  const own = normalizeDomain(ownerDomain);
  const domain = own && !isFreeMailDomain(own) ? own : normalizeDomain(env().SIGNIN_ALLOWED_DOMAINS?.split(",")[0]);

  const existing = await getOrg(db, id);
  if (existing) return existing;

  // A home org under a *different* id is most likely a renamed HOME_ORG_ID: a configuration error, said in
  // words. Never create a second home org.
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
        // Never "Codefox": on a client's own box the home org is *their* staff.
        name: homeOrgName(domain),
        domain,
        kind: "home",
        // Off: nobody joins by the company's domain until an Owner says so on Sign-in. The first Owner is admitted by
        // name (`admitsNewAccount` in `modules/signin/service.ts`).
        autoProvision: false,
        // Derived, not listed, so a new app is not forgotten: every app that has roles to grant.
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

export function homeOrgName(domain: string | null): string {
  return env().ORG_NAME?.trim() || normalizeDomain(domain) || "Home organization";
}

/** Advisory: nothing reads this map for enforcement. */
export function homeOrgAppsEnabled(): Record<string, boolean> {
  return Object.fromEntries(
    APP_IDS.filter((app) => APP_ROLE_VOCABULARY[app].length > 0).map((app) => [app, true]),
  );
}

/** Null when it may. On a public mail domain (`NON_PROVISIONABLE_DOMAINS`) anybody can get an address. */
export function joinByDomainRefusal(domain: string | null, autoProvision: boolean): string | null {
  if (!autoProvision || !domain || !isFreeMailDomain(domain)) return null;
  return (
    `${domain} is a public mail domain: anybody can get an address there, so letting everyone on it join would ` +
    "let in strangers. Leave this off and invite those people instead."
  );
}

/** `null` when nothing maps. */
export async function orgForDomain(db: DbOrTx, domain: string): Promise<OrgRow | null> {
  const rows = await db
    .select()
    .from(orgs)
    .where(eq(orgs.domain, domain.trim().toLowerCase()))
    .limit(1);
  return (rows[0] as OrgRow | undefined) ?? null;
}

/** An empty result is `null`, never `""`: `orgs.domain` is unique, and two empty strings would collide. */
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

const DOMAIN_SHAPE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The domain decides who may join without an invitation, so a typo, a whole address or a free-mail provider is
 * refused here: `gmail.com` would admit every Google account.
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

