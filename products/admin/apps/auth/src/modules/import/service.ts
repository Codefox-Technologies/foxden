import { createHash } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  APP_ROLE_VOCABULARY,
  isGrantable,
  isRoleValid,
  type OrgKind,
} from "@codefox/shared/auth/grants.ts";
import {
  NON_PROVISIONABLE_DOMAINS,
  domainOf,
  normalizeEmail,
  orgIdForDomain,
  orgNameForDomain,
} from "@codefox/shared/tenancy/domains.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { newId } from "@/common/ids";
import type { Db } from "@/db/client";
import { appGrants, appIdentities, identities, orgs } from "@/db/schema";

/**
 * One-time seeding of this service from the two live products.
 *
 * Three rules shape every line below.
 *
 * **1. The products are read-only, forever.** Nothing in this module opens a
 * handle on Arctic or Fennec at all — the script hands rows in. That is the
 * boundary: a bug here cannot write to a product because this code has no way
 * to. `scripts/import-from-products.mjs` owns the reading, opens SQLite with
 * `readOnly: true`, wraps the Fennec reads in a `READ ONLY` transaction, and
 * checksums both sources before and after the run.
 *
 * **2. Ids and roles are copied, never translated.** `external_user_id` is the
 * product's own id verbatim — that is the entire reason `app_identities`
 * exists, and why no foreign key in Arctic or Fennec is ever rewritten.
 * `app_grants.role` is the target app's own word: a Fennec `admin` becomes
 * `app_grants(app='fennec', role='admin')` and there is no code path in this
 * file that could turn it into an Arctic grant, even though Arctic spells its
 * own top role with the same five letters. Validation is
 * {@link isRoleValid} against the shared {@link APP_ROLE_VOCABULARY}, which is
 * a per-app closed list precisely so "no mapping" is mechanical.
 *
 * **3. Ambiguity refuses the whole run.** Every problem found is collected and
 * *nothing* is written — not the unambiguous rows, not a partial batch. A
 * half-seeded identity table is worse than an empty one: the operator cannot
 * tell which half is real, and the second attempt is no longer a fresh import.
 * `planImport` returns before it constructs a plan, so on refusal there is
 * literally no plan for a caller to hand to a store.
 *
 * The one-shot nature is why the store is a port rather than `db` alone: the
 * fail-closed proofs in `service.test.ts` are assertions over a real recorded
 * write log, not over a Postgres a unit test cannot stand up.
 */

/**
 * One product account, exactly as its own database has it.
 *
 * `readonly` throughout and never copied back: the test deep-freezes an array
 * of these and runs a full import over it, so an in-place normalization would
 * throw rather than quietly edit a product's row in memory.
 */
export interface SourceRow {
  readonly app: AppId;
  /** The product's own primary key. Arctic `usr_<16 hex>`, Fennec `usr_<base32>`. */
  readonly externalUserId: string;
  readonly email: string;
  readonly name: string | null;
  readonly image: string | null;
  /** The product's own role word. Never translated across apps. */
  readonly role: string;
  /** Arctic stores `users.org_id`; Fennec has no org column at all, hence null. */
  readonly sourceOrgId: string | null;
  /** Fennec's `disabled_at IS NOT NULL`. A disabled account gets no grant. */
  readonly disabled: boolean;
}

/**
 * Every way this importer refuses, as a closed set.
 *
 * Closed for the same reason `REVOCATION_REASONS` is: these codes land in a
 * machine-readable report an operator greps and a runbook documents, and a
 * free-text field there becomes an API nobody agreed to.
 *
 * The first six are the ambiguity classes the plan names; the rest are the
 * preconditions and existing-state conflicts that are equally unsafe to guess
 * at. All of them produce the same outcome: zero rows written, non-zero exit.
 */
export const IMPORT_PROBLEM_CODES = [
  /** Class 1 — two rows in one app claim the same `external_user_id`. */
  "duplicate_external_id",
  /** Class 2 — one email, two products, two different names. A human confirms. */
  "name_conflict",
  /** Class 3 — freemail/disposable domain. Needs an invitation, not an import. */
  "freemail_domain",
  /** Class 4 — the product's stated org disagrees with the derived one. */
  "org_id_mismatch",
  /** Class 5 — the row does not map to exactly one identity. */
  "unmapped_row",
  /** Class 6 — `isGrantable` refuses: a home-org-only app outside the home org. */
  "cross_org_app",
  /** The role is not a word the target app understands. */
  "role_unknown",
  /** The home org row does not exist. The importer never creates one. */
  "home_org_missing",
  /** An identity already exists here, in a different org. */
  "existing_identity_org_mismatch",
  /** An identity already exists here and is suspended. */
  "existing_identity_suspended",
  /** An identity already exists here and is an agent, which no import speaks for. */
  "existing_identity_is_agent",
  /** An `app_identities` row already binds one of these pairs elsewhere. */
  "existing_link_conflict",
  /** A source checksum changed across the run — raised by the script. */
  "source_mutated",
] as const;

export type ImportProblemCode = (typeof IMPORT_PROBLEM_CODES)[number];

export interface ImportProblem {
  readonly code: ImportProblemCode;
  /** The app the offending row came from, or null when the problem spans both. */
  readonly app: AppId | null;
  /** The most specific identifier for the row: `app:externalUserId`, or an email. */
  readonly subject: string;
  /** What a human has to decide. Operator-facing; see the report's `sensitive` flag. */
  readonly detail: string;
}

/** Something worth an operator's eye that is nonetheless safe to proceed through. */
export interface ImportWarning {
  readonly code: "role_differs_from_existing_grant";
  readonly app: AppId;
  readonly subject: string;
  readonly detail: string;
}

export interface PlannedOrg {
  readonly id: string;
  readonly name: string;
  readonly domain: string;
  readonly kind: OrgKind;
}

export interface PlannedIdentity {
  readonly id: string;
  readonly email: string;
  readonly name: string | null;
  readonly image: string | null;
  readonly orgId: string;
}

export interface PlannedAppIdentity {
  readonly id: string;
  /**
   * The plan joins on email, not on a planned identity id, because the identity
   * may already exist here with an id of its own. Resolution to a real
   * `identity_id` happens once, in {@link reconcile}.
   */
  readonly identityEmail: string;
  readonly app: AppId;
  readonly externalUserId: string;
}

export interface PlannedGrant {
  readonly id: string;
  readonly identityEmail: string;
  readonly app: AppId;
  readonly role: string;
}

export interface ImportPlan {
  readonly orgs: readonly PlannedOrg[];
  readonly identities: readonly PlannedIdentity[];
  readonly appIdentities: readonly PlannedAppIdentity[];
  readonly grants: readonly PlannedGrant[];
}

export type PlanResult =
  | { readonly ok: true; readonly plan: ImportPlan }
  | { readonly ok: false; readonly problems: readonly ImportProblem[] };

const FREEMAIL = new Set(NON_PROVISIONABLE_DOMAINS);

/**
 * Turn product rows into the rows this service would hold — or refuse.
 *
 * Pure: no database, no clock, no environment. Every one of the six ambiguity
 * classes is decided here, which is what makes the fail-closed tests a complete
 * proof rather than a sample, and what guarantees a refused run never reaches a
 * store at all.
 */
export function planImport(input: {
  readonly rows: readonly SourceRow[];
  readonly homeOrgId: string;
}): PlanResult {
  const problems: ImportProblem[] = [];
  const push = (
    code: ImportProblemCode,
    app: AppId | null,
    subject: string,
    detail: string,
  ) => problems.push({ code, app, subject, detail });

  /** `app:externalUserId` — mirrors `app_identities_app_external_uq`. */
  const seenExternal = new Set<string>();
  /** `app:email` — mirrors `app_identities_identity_app_uq`. */
  const seenAppEmail = new Set<string>();
  const groups = new Map<string, SourceRow[]>();

  for (const row of input.rows) {
    const ref = `${row.app}:${row.externalUserId}`;

    if (!row.externalUserId.trim()) {
      push("unmapped_row", row.app, `${row.app}:<blank id>`, "row has no external user id");
      continue;
    }
    if (!row.role.trim()) {
      push("unmapped_row", row.app, ref, "row has no role");
      continue;
    }

    const email = normalizeEmail(row.email);
    const domain = domainOf(email);
    if (!email || !domain) {
      push("unmapped_row", row.app, ref, "row has no parseable email address");
      continue;
    }

    if (seenExternal.has(ref)) {
      push(
        "duplicate_external_id",
        row.app,
        ref,
        "two source rows claim this external user id; one identity cannot hold both",
      );
      continue;
    }
    seenExternal.add(ref);

    const appEmail = `${row.app}:${email}`;
    if (seenAppEmail.has(appEmail)) {
      // Two accounts, one person, one product. `app_identities_identity_app_uq`
      // forbids the result, and picking a winner here would be a guess.
      push(
        "unmapped_row",
        row.app,
        ref,
        "this email already has another account in the same app; it maps to two rows, not one identity",
      );
      continue;
    }
    seenAppEmail.add(appEmail);

    const group = groups.get(email);
    if (group) group.push(row);
    else groups.set(email, [row]);
  }

  const plannedOrgs = new Map<string, PlannedOrg>();
  const plannedIdentities: PlannedIdentity[] = [];
  const plannedAppIdentities: PlannedAppIdentity[] = [];
  const plannedGrants: PlannedGrant[] = [];

  for (const email of [...groups.keys()].sort()) {
    const rows = (groups.get(email) ?? [])
      .slice()
      .sort((a, b) => `${a.app}:${a.externalUserId}`.localeCompare(`${b.app}:${b.externalUserId}`));
    const domain = domainOf(email);

    // Class 3 — freemail. Enforced even for an address a product already holds:
    // a shared-domain address in a domain-derived org is how every Gmail user
    // on earth ends up in one tenant. The answer is an explicit invitation.
    if (FREEMAIL.has(domain)) {
      push(
        "freemail_domain",
        null,
        email,
        `${domain} is a freemail/disposable domain; this person needs an explicit invitation, not a derived org`,
      );
      continue;
    }

    // Class 2 — one email, two products, two names.
    const names = rows.map((r) => (r.name ?? "").trim()).filter(Boolean);
    const distinct = new Set(names.map(comparableName));
    if (distinct.size > 1) {
      push(
        "name_conflict",
        null,
        email,
        `products disagree on this person's name (${names.join(" | ")}); a human must confirm they are the same person`,
      );
      continue;
    }

    const derivedOrgId = orgIdForDomain(domain);
    const orgKind: OrgKind = derivedOrgId === input.homeOrgId ? "home" : "client";

    // Class 4 — the product states an org that is not the one the domain
    // derives. Arctic carries `users.org_id`; Fennec has no org column, so this
    // only ever fires on a Arctic row.
    let mismatched = false;
    for (const row of rows) {
      if (row.sourceOrgId !== null && row.sourceOrgId !== derivedOrgId) {
        push(
          "org_id_mismatch",
          row.app,
          `${row.app}:${row.externalUserId}`,
          `source org ${row.sourceOrgId} disagrees with orgIdForDomain(${domain}) = ${derivedOrgId}`,
        );
        mismatched = true;
      }
    }
    if (mismatched) continue;

    // Class 6 — the safety guard. Checked for every row, not only the ones that
    // produce a grant: Fennec has no tenancy columns, so a client-org identity
    // holding a `fennec` mapping at all is a row that should not exist. The
    // same check runs at grant creation and at assertion issuance (amendments
    // G2) — this is the third of the three, not a substitute for either.
    let refused = false;
    for (const row of rows) {
      if (!isGrantable(row.app, orgKind)) {
        push(
          "cross_org_app",
          row.app,
          `${row.app}:${row.externalUserId}`,
          `${row.app} may only be held by the home org; ${derivedOrgId} is a ${orgKind} org, and that app has no tenancy scoping`,
        );
        refused = true;
      }
      if (!isRoleValid(row.app, row.role)) {
        push(
          "role_unknown",
          row.app,
          `${row.app}:${row.externalUserId}`,
          `role "${row.role}" is not in ${row.app}'s vocabulary [${APP_ROLE_VOCABULARY[row.app].join(", ")}]`,
        );
        refused = true;
      }
    }
    if (refused) continue;

    if (!plannedOrgs.has(derivedOrgId)) {
      plannedOrgs.set(derivedOrgId, {
        id: derivedOrgId,
        name: orgNameForDomain(domain),
        domain,
        kind: orgKind,
      });
    }

    plannedIdentities.push({
      id: newId("idn"),
      email,
      name: names[0] ?? null,
      image: rows.map((r) => r.image).find((i) => i != null && i !== "") ?? null,
      orgId: derivedOrgId,
    });

    for (const row of rows) {
      plannedAppIdentities.push({
        id: newId("aid"),
        identityEmail: email,
        app: row.app,
        externalUserId: row.externalUserId,
      });
      // A disabled product account keeps its mapping and gets no grant, so
      // re-enabling that person later is a grant rather than a re-link — and
      // issuance still refuses them today, because `no_grant` is a refusal.
      if (!row.disabled) {
        plannedGrants.push({
          id: newId("grt"),
          identityEmail: email,
          app: row.app,
          role: row.role,
        });
      }
    }
  }

  // Refuse before a plan exists. A caller cannot apply what was never built.
  if (problems.length > 0) return { ok: false, problems };

  return {
    ok: true,
    plan: {
      orgs: [...plannedOrgs.values()].sort((a, b) => a.id.localeCompare(b.id)),
      identities: plannedIdentities,
      appIdentities: plannedAppIdentities,
      grants: plannedGrants,
    },
  };
}

/** Case- and whitespace-insensitive, so `Ada Lovelace` and `ada  lovelace` agree. */
function comparableName(name: string): string {
  return name.toLowerCase().replace(/\s+/g, " ").trim();
}

export interface ExistingIdentity {
  readonly id: string;
  readonly orgId: string;
  readonly status: string;
  /** Absent reads as a person — every row before migration 0025 was one. */
  readonly kind?: string;
}

export interface StateKeys {
  readonly orgIds: readonly string[];
  readonly emails: readonly string[];
  readonly externals: readonly { readonly app: AppId; readonly externalUserId: string }[];
}

export interface ExistingState {
  readonly orgIds: ReadonlySet<string>;
  /** Keyed by normalized email. */
  readonly identities: ReadonlyMap<string, ExistingIdentity>;
  /** `${app}:${externalUserId}` → identity id. Mirrors `app_identities_app_external_uq`. */
  readonly linkByExternal: ReadonlyMap<string, string>;
  /** `${identityId}:${app}` → external user id. Mirrors `app_identities_identity_app_uq`. */
  readonly linkByIdentity: ReadonlyMap<string, string>;
  /** `${identityId}:${app}` → role, for live (un-revoked) grants only. */
  readonly liveGrants: ReadonlyMap<string, string>;
}

export interface PendingAppIdentity extends PlannedAppIdentity {
  readonly identityId: string;
}

export interface PendingGrant extends PlannedGrant {
  readonly identityId: string;
}

export interface PendingWrites {
  readonly orgs: readonly PlannedOrg[];
  readonly identities: readonly PlannedIdentity[];
  readonly appIdentities: readonly PendingAppIdentity[];
  readonly grants: readonly PendingGrant[];
}

export interface Counts {
  readonly orgs: number;
  readonly identities: number;
  readonly appIdentities: number;
  readonly grants: number;
}

/**
 * The only way this module reaches a database — deliberately two methods, one
 * of which is the sole write path.
 *
 * That shape is what makes "the dry run wrote nothing" and "a refused import
 * wrote nothing" provable rather than argued: a test passes a store that
 * records, and asserts the recording is empty.
 */
export interface ImportStore {
  readState(keys: StateKeys): Promise<ExistingState>;
  /** One transaction. Rolls back whole on any conflict. */
  applyWrites(writes: PendingWrites): Promise<Counts>;
}

/**
 * The production store, over this service's own Drizzle schema.
 *
 * Deliberately mechanical — every decision is in {@link reconcile}, so this
 * adapter only fetches and inserts. The inserts carry **no** `ON CONFLICT`
 * clause on purpose: `reconcile` already computed exactly the rows that do not
 * exist, so a unique violation means something wrote between the read and the
 * write. That must roll the transaction back, not be swallowed as "already
 * there" — a swallowed conflict is how an import silently links a person to
 * somebody else's product account.
 */
export function createImportStore(db: Db): ImportStore {
  return {
    async readState(keys) {
      const orgIds = new Set<string>();
      if (keys.orgIds.length > 0) {
        const rows = await db
          .select({ id: orgs.id })
          .from(orgs)
          .where(inArray(orgs.id, [...keys.orgIds]));
        for (const row of rows) orgIds.add(row.id);
      }

      const identityRows =
        keys.emails.length > 0
          ? await db
              .select({
                id: identities.id,
                email: identities.email,
                orgId: identities.orgId,
                status: identities.status,
                kind: identities.kind,
              })
              .from(identities)
              .where(inArray(identities.email, [...keys.emails]))
          : [];
      const identityMap = new Map<string, ExistingIdentity>(
        identityRows.map((r) => [r.email, { id: r.id, orgId: r.orgId, status: r.status, kind: r.kind }]),
      );
      const identityIds = identityRows.map((r) => r.id);

      const linkByExternal = new Map<string, string>();
      const byApp = new Map<AppId, string[]>();
      for (const key of keys.externals) {
        const list = byApp.get(key.app);
        if (list) list.push(key.externalUserId);
        else byApp.set(key.app, [key.externalUserId]);
      }
      for (const [app, externalIds] of byApp) {
        const rows = await db
          .select({
            identityId: appIdentities.identityId,
            externalUserId: appIdentities.externalUserId,
          })
          .from(appIdentities)
          .where(
            and(
              eq(appIdentities.app, app),
              inArray(appIdentities.externalUserId, externalIds),
            ),
          );
        for (const row of rows) {
          linkByExternal.set(`${app}:${row.externalUserId}`, row.identityId);
        }
      }

      const linkByIdentity = new Map<string, string>();
      const liveGrants = new Map<string, string>();
      if (identityIds.length > 0) {
        const links = await db
          .select({
            identityId: appIdentities.identityId,
            app: appIdentities.app,
            externalUserId: appIdentities.externalUserId,
          })
          .from(appIdentities)
          .where(inArray(appIdentities.identityId, identityIds));
        for (const row of links) {
          linkByIdentity.set(`${row.identityId}:${row.app}`, row.externalUserId);
        }

        const grants = await db
          .select({
            identityId: appGrants.identityId,
            app: appGrants.app,
            role: appGrants.role,
          })
          .from(appGrants)
          .where(and(inArray(appGrants.identityId, identityIds), isNull(appGrants.revokedAt)));
        for (const row of grants) {
          liveGrants.set(`${row.identityId}:${row.app}`, row.role);
        }
      }

      return { orgIds, identities: identityMap, linkByExternal, linkByIdentity, liveGrants };
    },

    async applyWrites(writes) {
      return db.transaction(async (tx) => {
        // FK order: orgs → identities → app_identities/app_grants.
        if (writes.orgs.length > 0) {
          await tx.insert(orgs).values(
            writes.orgs.map((o) => ({
              id: o.id,
              name: o.name,
              domain: o.domain,
              kind: o.kind,
              // Never true from an import. A domain mapping is not a membership
              // list (invariant 6): the people who exist today are imported by
              // name, and whether a *new* address on that domain may sign in is
              // a separate, deliberate decision in the console.
              autoProvision: false,
            })),
          );
        }
        if (writes.identities.length > 0) {
          await tx.insert(identities).values(
            writes.identities.map((i) => ({
              id: i.id,
              email: i.email,
              name: i.name,
              image: i.image,
              orgId: i.orgId,
            })),
          );
        }
        if (writes.appIdentities.length > 0) {
          await tx.insert(appIdentities).values(
            writes.appIdentities.map((a) => ({
              id: a.id,
              identityId: a.identityId,
              app: a.app,
              externalUserId: a.externalUserId,
            })),
          );
        }
        if (writes.grants.length > 0) {
          await tx.insert(appGrants).values(
            writes.grants.map((g) => ({
              id: g.id,
              identityId: g.identityId,
              app: g.app,
              role: g.role,
            })),
          );
        }
        return countOf(writes);
      });
    },
  };
}

export interface Reconciled {
  readonly pending: PendingWrites;
  readonly skipped: Counts;
  readonly problems: readonly ImportProblem[];
  readonly warnings: readonly ImportWarning[];
}

/**
 * Subtract what already exists from the plan — the whole of idempotence.
 *
 * A second `--apply` reaches here with every row already present, so `pending`
 * is empty and the store's write path inserts nothing. Nothing is updated on a
 * re-run either: an existing grant whose role has since been edited in the
 * console is left alone and reported as a warning, because `app_grants.role` is
 * the source of truth (amendment G8) and a re-run of a one-time seeding script
 * must not stomp a deliberate later change.
 */
export function reconcile(existing: ExistingState, plan: ImportPlan, homeOrgId: string): Reconciled {
  const problems: ImportProblem[] = [];
  const warnings: ImportWarning[] = [];
  const pendingOrgs: PlannedOrg[] = [];
  const pendingIdentities: PlannedIdentity[] = [];
  const pendingAppIdentities: PendingAppIdentity[] = [];
  const pendingGrants: PendingGrant[] = [];
  let skippedOrgs = 0;
  let skippedIdentities = 0;
  let skippedLinks = 0;
  let skippedGrants = 0;

  for (const org of plan.orgs) {
    if (existing.orgIds.has(org.id)) {
      skippedOrgs += 1;
      continue;
    }
    if (org.kind === "home") {
      // The importer never creates the home org. `orgs_single_home` makes a
      // second one an INSERT error, and which org is home is an operator
      // decision recorded in `HOME_ORG_ID` — not something a seeding script
      // infers from whichever domain it happened to read first.
      problems.push({
        code: "home_org_missing",
        app: null,
        subject: org.id,
        detail: `HOME_ORG_ID is ${homeOrgId} and no such org row exists; provision the home org before importing`,
      });
      continue;
    }
    pendingOrgs.push(org);
  }

  const idByEmail = new Map<string, string>();
  for (const planned of plan.identities) {
    const found = existing.identities.get(planned.email);
    if (!found) {
      idByEmail.set(planned.email, planned.id);
      pendingIdentities.push(planned);
      continue;
    }
    idByEmail.set(planned.email, found.id);
    skippedIdentities += 1;
    if (found.orgId !== planned.orgId) {
      problems.push({
        code: "existing_identity_org_mismatch",
        app: null,
        subject: planned.email,
        detail: `this identity is already in ${found.orgId}; the import derives ${planned.orgId}`,
      });
    }
    if (found.kind === "agent") {
      problems.push({
        code: "existing_identity_is_agent",
        app: null,
        subject: planned.email,
        detail: "this address belongs to an agent made in the console; a product row must not link or grant it",
      });
    }
    if (found.status !== "active") {
      problems.push({
        code: "existing_identity_suspended",
        app: null,
        subject: planned.email,
        detail: `this identity is ${found.status} here; importing grants for it would undo a deliberate suspension`,
      });
    }
  }

  for (const link of plan.appIdentities) {
    const identityId = idByEmail.get(link.identityEmail);
    if (identityId === undefined) continue; // unreachable: every link has an identity
    const ref = `${link.app}:${link.externalUserId}`;
    const boundIdentity = existing.linkByExternal.get(ref);
    const boundExternal = existing.linkByIdentity.get(`${identityId}:${link.app}`);

    if (boundIdentity !== undefined && boundIdentity !== identityId) {
      problems.push({
        code: "existing_link_conflict",
        app: link.app,
        subject: ref,
        detail: "this product account is already linked to a different identity here",
      });
      continue;
    }
    if (boundExternal !== undefined && boundExternal !== link.externalUserId) {
      problems.push({
        code: "existing_link_conflict",
        app: link.app,
        subject: ref,
        detail: `this identity is already linked to ${link.app} account ${boundExternal}`,
      });
      continue;
    }
    if (boundIdentity === identityId) {
      skippedLinks += 1;
      continue;
    }
    pendingAppIdentities.push({ ...link, identityId });
  }

  for (const grant of plan.grants) {
    const identityId = idByEmail.get(grant.identityEmail);
    if (identityId === undefined) continue;
    const existingRole = existing.liveGrants.get(`${identityId}:${grant.app}`);
    if (existingRole === undefined) {
      pendingGrants.push({ ...grant, identityId });
      continue;
    }
    skippedGrants += 1;
    if (existingRole !== grant.role) {
      warnings.push({
        code: "role_differs_from_existing_grant",
        app: grant.app,
        subject: `${grant.app}:${grant.identityEmail}`,
        detail: `left as "${existingRole}"; the source says "${grant.role}". app_grants.role is source of truth: change it in the console, not by re-importing`,
      });
    }
  }

  return {
    pending: {
      orgs: pendingOrgs,
      identities: pendingIdentities,
      appIdentities: pendingAppIdentities,
      grants: pendingGrants,
    },
    skipped: {
      orgs: skippedOrgs,
      identities: skippedIdentities,
      appIdentities: skippedLinks,
      grants: skippedGrants,
    },
    problems,
    warnings,
  };
}

export interface ImportReport {
  readonly tool: "import-from-products";
  readonly reportVersion: 1;
  readonly mode: "dry-run" | "apply";
  readonly ok: boolean;
  readonly exitCode: number;
  /**
   * This report names people. It exists so a human can resolve an ambiguity,
   * which is impossible without the address in question — but it is a local
   * artifact, never an HTTP body. The service's own error responses carry a
   * code and nothing else (see the assertion contract).
   */
  readonly sensitive: true;
  readonly generatedAt: string;
  readonly homeOrgId: string;
  /** Whatever the script measured about the sources — checksums, counts, paths. */
  readonly sources: Readonly<Record<string, unknown>>;
  readonly rowsRead: number;
  /** Fingerprint of the rows read, so two runs can be proven to have seen the same input. */
  readonly rowDigest: string;
  readonly problems: readonly ImportProblem[];
  readonly warnings: readonly ImportWarning[];
  readonly planned: Counts | null;
  readonly pending: Counts | null;
  readonly skipped: Counts | null;
  readonly applied: Counts | null;
}

export interface ImportRun {
  readonly exitCode: number;
  readonly report: ImportReport;
  readonly summary: string;
}

export interface RunImportInput {
  readonly rows: readonly SourceRow[];
  readonly homeOrgId: string;
  readonly store: ImportStore;
  /** Default false. `--apply` is the only thing that makes this true. */
  readonly apply?: boolean;
  readonly sources?: Readonly<Record<string, unknown>>;
  readonly now?: Date;
}

/**
 * Plan, reconcile, and — only when explicitly told to — write.
 *
 * The order is the safety property. Planning refuses before the store is
 * touched at all; reconciliation is reads only; the single write call happens
 * after both, and only under `apply`. Every early return leaves the store with
 * zero writes against it, which is what `service.test.ts` asserts for each of
 * the ambiguity classes.
 */
export async function runImport(input: RunImportInput): Promise<ImportRun> {
  const apply = input.apply === true;
  const base = {
    tool: "import-from-products",
    reportVersion: 1,
    mode: apply ? "apply" : "dry-run",
    sensitive: true,
    generatedAt: (input.now ?? new Date()).toISOString(),
    homeOrgId: input.homeOrgId,
    sources: input.sources ?? {},
    rowsRead: input.rows.length,
    rowDigest: digestSourceRows(input.rows),
  } as const;

  const planned = planImport({ rows: input.rows, homeOrgId: input.homeOrgId });
  if (!planned.ok) {
    return finish({
      ...base,
      ok: false,
      exitCode: 1,
      problems: planned.problems,
      warnings: [],
      planned: null,
      pending: null,
      skipped: null,
      applied: null,
    });
  }

  const existing = await input.store.readState(keysFor(planned.plan));
  const { pending, skipped, problems, warnings } = reconcile(
    existing,
    planned.plan,
    input.homeOrgId,
  );
  const plannedCounts = countOf(planned.plan);

  if (problems.length > 0) {
    return finish({
      ...base,
      ok: false,
      exitCode: 1,
      problems,
      warnings,
      planned: plannedCounts,
      pending: null,
      skipped,
      applied: null,
    });
  }

  if (!apply) {
    return finish({
      ...base,
      ok: true,
      exitCode: 0,
      problems: [],
      warnings,
      planned: plannedCounts,
      pending: countOf(pending),
      skipped,
      applied: null,
    });
  }

  const applied = await input.store.applyWrites(pending);
  return finish({
    ...base,
    ok: true,
    exitCode: 0,
    problems: [],
    warnings,
    planned: plannedCounts,
    pending: countOf(pending),
    skipped,
    applied,
  });
}

function finish(report: ImportReport): ImportRun {
  return { exitCode: report.exitCode, report, summary: renderSummary(report) };
}

function keysFor(plan: ImportPlan): StateKeys {
  return {
    orgIds: plan.orgs.map((o) => o.id),
    emails: plan.identities.map((i) => i.email),
    externals: plan.appIdentities.map((a) => ({ app: a.app, externalUserId: a.externalUserId })),
  };
}

function countOf(x: {
  readonly orgs: readonly unknown[];
  readonly identities: readonly unknown[];
  readonly appIdentities: readonly unknown[];
  readonly grants: readonly unknown[];
}): Counts {
  return {
    orgs: x.orgs.length,
    identities: x.identities.length,
    appIdentities: x.appIdentities.length,
    grants: x.grants.length,
  };
}

/**
 * A stable fingerprint of exactly the rows that were read.
 *
 * Order-independent (rows are sorted first) so two reads of the same unchanged
 * product database always produce the same digest, whatever order the query
 * returned them in. Recorded in the report; the runbook uses it to prove that a
 * re-run saw the same input rather than a drifted one.
 */
export function digestSourceRows(rows: readonly SourceRow[]): string {
  const lines = rows
    .map((r) =>
      [
        r.app,
        r.externalUserId,
        normalizeEmail(r.email),
        r.name ?? "",
        r.image ?? "",
        r.role,
        r.sourceOrgId ?? "",
        r.disabled ? "1" : "0",
      ].join(""),
    )
    .sort();
  return `sha256:${createHash("sha256").update(lines.join("")).digest("hex")}`;
}

/** The operator-facing half of the report. */
export function renderSummary(report: ImportReport): string {
  const lines: string[] = [];
  const counts = (label: string, c: Counts | null) =>
    c === null
      ? `  ${label.padEnd(9)} —`
      : `  ${label.padEnd(9)} orgs ${c.orgs}  identities ${c.identities}  links ${c.appIdentities}  grants ${c.grants}`;

  lines.push(
    `codefox-auth import: ${report.mode.toUpperCase()}, ${report.ok ? "OK" : "REFUSED"}`,
  );
  lines.push(`  home org  ${report.homeOrgId}`);
  lines.push(`  read      ${report.rowsRead} product rows (${report.rowDigest})`);
  lines.push(counts("planned", report.planned));
  lines.push(counts("to write", report.pending));
  lines.push(counts("existing", report.skipped));
  lines.push(counts("written", report.applied));

  if (report.warnings.length > 0) {
    lines.push(`  warnings  ${report.warnings.length}`);
    for (const w of report.warnings) lines.push(`    ${w.code}  ${w.subject}  ${w.detail}`);
  }

  if (report.problems.length > 0) {
    lines.push("");
    lines.push(`REFUSED: ${report.problems.length} problem(s), nothing was written:`);
    for (const p of report.problems) lines.push(`  ${p.code.padEnd(30)} ${p.subject}  ${p.detail}`);
    lines.push("");
    lines.push("Resolve every line above in the products, then re-run the dry run.");
  } else if (report.mode === "dry-run") {
    lines.push("");
    lines.push("Nothing was written. Re-run with --apply to write the rows above.");
  }

  return lines.join("\n");
}
