import { and, asc, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { isGrantable, isRoleValid, type OrgKind } from "@codefox/shared/auth/grants.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { readGoogleDirectory } from "@codefox/shared/directory/google.ts";
import { readEntraDirectory } from "@codefox/shared/directory/graph.ts";
import {
  planDirectorySync,
  type CurrentPerson,
  type DirectoryAction,
  type DirectoryProblemCode,
  type DirectoryRule,
} from "@codefox/shared/directory/plan.ts";
import {
  DirectoryReadError,
  type DirectoryProvider,
  type DirectorySnapshot,
} from "@codefox/shared/directory/types.ts";
import { domainOf, normalizeEmail } from "@codefox/shared/tenancy/domains.ts";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { CURRENT_KEY_VERSION, decryptSecret, encryptSecret } from "@/common/crypto";
import { newId } from "@/common/ids";
import { entraDirectoryConfig, googleDirectoryConfig } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import {
  appGrants,
  directoryConnections,
  directoryRules,
  identities,
  orgs,
  ssoLinks,
} from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { GrantRefused, revokeApp, setAppRole } from "@/modules/grants/service";
import {
  IdentityRefused,
  createIdentity,
  linkSsoSubject,
  setIdentityStatus,
} from "@/modules/identities/service";
import { inviteIntoProduct, type InvitationOutcome } from "@/modules/provision/service";
import { exchangeGoogleDirectoryCode, refreshGoogleAccessToken } from "./google-oauth";

/**
 * An organization's Microsoft 365 or Google Workspace directory, kept in step
 * with who holds what here.
 *
 * `@codefox/shared/directory` reads the directory and decides
 * (`planDirectorySync`, pure); this module owns the tables and applies the
 * decision — through the **existing** services only (`createIdentity`,
 * `linkSsoSubject`, `setAppRole`, `revokeApp`, `setIdentityStatus`), so the
 * access feed and the audit log are written exactly as for an operator's own
 * clicks, and every invariant those services enforce holds here too.
 *
 * Three rules this module adds on top of the planner's:
 *
 *  - **Invariant 4 is enforced here, not in the page.** A rule may name a
 *    home-org-only app for a client org; the grants it would make are skipped
 *    and reported as `cross_org_app`. The shared planner does not know about
 *    orgs, and should not.
 *  - **One person per email, estate-wide.** `identities.email` is unique across
 *    every org, so an address that already belongs to another org is left
 *    alone and reported (`email_in_other_org`) — never duplicated, never moved.
 *  - **The directory speaks only for its own domains.** A person here counts as
 *    bound to the directory (and so is suspended when it drops them) only when
 *    their address is on a domain the tenant has verified. A contractor who
 *    signs in with a personal Google account shares the provider, not the
 *    directory.
 *
 * Sync runs on connect and on "Sync now" — there is no scheduler (D4). Apply
 * always re-reads and re-plans rather than replaying a stored preview, so what
 * it writes is decided against the directory as it is now; applying twice is
 * a no-op.
 */

export class DirectoryRefused extends Error {
  constructor(
    readonly code:
      | "not_configured"
      | "tenant_not_allowed"
      | "tenant_changed"
      | "already_connected"
      | "connection_not_found"
      | "org_not_found"
      | "org_not_active"
      | "rule_exists"
      | "rule_not_found"
      | "group_not_found"
      | "role_not_in_app_vocabulary",
    message: string,
  ) {
    super(message);
    this.name = "DirectoryRefused";
  }
}

export interface ConnectionRow {
  id: string;
  orgId: string;
  provider: DirectoryProvider;
  tenantId: string;
  createdAt: Date;
  lastSyncedAt: Date | null;
  lastSync: DirectorySyncReport | null;
}

const connectionColumns = {
  id: directoryConnections.id,
  orgId: directoryConnections.orgId,
  provider: directoryConnections.provider,
  tenantId: directoryConnections.tenantId,
  createdAt: directoryConnections.createdAt,
  lastSyncedAt: directoryConnections.lastSyncedAt,
  lastSync: directoryConnections.lastSync,
};

export async function liveConnections(db: DbOrTx, orgId: string): Promise<ConnectionRow[]> {
  const rows = await db
    .select(connectionColumns)
    .from(directoryConnections)
    .where(and(eq(directoryConnections.orgId, orgId), isNull(directoryConnections.disconnectedAt)))
    .orderBy(asc(directoryConnections.provider));
  return rows as ConnectionRow[];
}

async function liveConnection(db: DbOrTx, id: string) {
  const rows = await db
    .select({
      ...connectionColumns,
      credentialEncrypted: directoryConnections.credentialEncrypted,
      keyVersion: directoryConnections.keyVersion,
    })
    .from(directoryConnections)
    .where(and(eq(directoryConnections.id, id), isNull(directoryConnections.disconnectedAt)))
    .limit(1);
  const row = rows[0];
  if (!row) throw new DirectoryRefused("connection_not_found", "no live directory connection with that id.");
  return row;
}

/**
 * Record a consented directory. Google's refresh token is sealed with the
 * `directory` purpose key and never stored as given; Entra stores nothing —
 * reads use Admin's own registration against the tenant that consented.
 */
export async function connectDirectory(
  db: Db,
  input: {
    orgId: string;
    provider: DirectoryProvider;
    tenantId: string;
    refreshToken: string | null;
    actorIdentityId: string | null;
  },
): Promise<string> {
  const org = await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.id, input.orgId)).limit(1);
  if (!org[0]) throw new DirectoryRefused("org_not_found", `no organization ${input.orgId}.`);

  const id = newId("dir");
  await db.transaction(async (tx) => {
    try {
      await tx.insert(directoryConnections).values({
        id,
        orgId: input.orgId,
        provider: input.provider,
        tenantId: input.tenantId,
        credentialEncrypted: input.refreshToken ? encryptSecret(input.refreshToken, "directory") : null,
        keyVersion: input.refreshToken ? CURRENT_KEY_VERSION : null,
        connectedBy: input.actorIdentityId,
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DirectoryRefused(
          "already_connected",
          `this organization already has a ${providerName(input.provider)} directory connected; disconnect it first.`,
        );
      }
      throw error;
    }
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "directory.connected",
      entityType: "directory_connection",
      entityId: id,
      after: { orgId: input.orgId, provider: input.provider, tenantId: input.tenantId },
    });
  });
  return id;
}

/**
 * Stop syncing. The stored credential is dropped with the connection; the
 * people, links and grants a sync made stay exactly as they are — access is
 * withdrawn by a person, not as a side effect of unplugging a directory.
 */
export async function disconnectDirectory(db: Db, id: string, actorIdentityId: string | null): Promise<void> {
  const conn = await liveConnection(db, id);
  await db.transaction(async (tx) => {
    await tx
      .update(directoryConnections)
      .set({ disconnectedAt: new Date(), credentialEncrypted: null, keyVersion: null })
      .where(eq(directoryConnections.id, id));
    await writeAudit(tx, {
      actorIdentityId,
      action: "directory.disconnected",
      entityType: "directory_connection",
      entityId: id,
      before: { orgId: conn.orgId, provider: conn.provider },
    });
  });
}

/** Entra's admin consent has landed: record the tenant and run the first sync. */
export async function connectEntra(
  db: Db,
  input: { orgId: string; tenantId: string; actorIdentityId: string },
  deps: DirectoryDeps = {},
): Promise<void> {
  const id = await connectDirectory(db, { ...input, provider: "entra", refreshToken: null });
  await applyDirectorySync(db, id, input.actorIdentityId, deps);
}

/**
 * Google's consent code has landed: exchange it, read the directory once to
 * learn the customer id, record the connection with the sealed refresh token,
 * and apply that same read as the first sync.
 */
export async function connectGoogle(
  db: Db,
  input: { orgId: string; code: string; actorIdentityId: string },
  deps: DirectoryDeps = {},
): Promise<void> {
  const config = googleDirectoryConfig();
  if (!config) throw new DirectoryRefused("not_configured", "GOOGLE_CLIENT_ID / _SECRET are not set.");
  const tokens = await exchangeGoogleDirectoryCode(config, input.code, deps.fetchImpl);
  const snapshot = await readGoogleDirectory({ accessToken: async () => tokens.accessToken, fetchImpl: deps.fetchImpl });
  const id = await connectDirectory(db, {
    orgId: input.orgId,
    provider: "google",
    tenantId: snapshot.tenantId,
    refreshToken: tokens.refreshToken,
    actorIdentityId: input.actorIdentityId,
  });
  await applyDirectorySync(db, id, input.actorIdentityId, { ...deps, snapshot });
}

export function providerName(provider: DirectoryProvider): string {
  return provider === "entra" ? "Microsoft 365" : "Google Workspace";
}

/** The rule group that means every active user in the directory. */
export const EVERYONE = "*";

export interface RuleRow {
  id: string;
  groupExternalId: string;
  groupName: string;
  app: AppId;
  role: string;
  position: number;
}

export async function listRules(db: DbOrTx, connectionId: string): Promise<RuleRow[]> {
  return db
    .select({
      id: directoryRules.id,
      groupExternalId: directoryRules.groupExternalId,
      groupName: directoryRules.groupName,
      app: directoryRules.app,
      role: directoryRules.role,
      position: directoryRules.position,
    })
    .from(directoryRules)
    .where(eq(directoryRules.connectionId, connectionId))
    .orderBy(asc(directoryRules.position));
}

/**
 * Append a rule. It changes nobody's access until the next sync applies it.
 * The group must be one the last read saw (or `*`, everyone); its name is
 * taken from that read, never from the form.
 */
export async function addRule(
  db: Db,
  input: {
    connectionId: string;
    groupExternalId: string;
    app: AppId;
    role: string;
    actorIdentityId: string | null;
  },
): Promise<string> {
  const conn = await liveConnection(db, input.connectionId);
  const groupName =
    input.groupExternalId === EVERYONE
      ? "Everyone"
      : (conn.lastSync as DirectorySyncReport | null)?.groups.find((g) => g.id === input.groupExternalId)?.name;
  if (!groupName) throw new DirectoryRefused("group_not_found", "that group was not in the last directory read; sync first.");
  if (!isRoleValid(input.app, input.role)) {
    throw new DirectoryRefused("role_not_in_app_vocabulary", `"${input.role}" is not a role ${input.app} understands.`);
  }
  const id = newId("drl");
  await db.transaction(async (tx) => {
    const last = await tx
      .select({ position: directoryRules.position })
      .from(directoryRules)
      .where(eq(directoryRules.connectionId, input.connectionId))
      .orderBy(desc(directoryRules.position))
      .limit(1);
    try {
      await tx.insert(directoryRules).values({
        id,
        connectionId: input.connectionId,
        groupExternalId: input.groupExternalId,
        groupName,
        app: input.app,
        role: input.role,
        position: (last[0]?.position ?? 0) + 1,
        createdBy: input.actorIdentityId,
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DirectoryRefused("rule_exists", `there is already a ${input.app} rule for ${groupName}.`);
      }
      throw error;
    }
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "directory_rule.created",
      entityType: "directory_rule",
      entityId: id,
      after: { connectionId: input.connectionId, group: input.groupExternalId, app: input.app, role: input.role },
    });
  });
  return id;
}

/**
 * Remove a rule, keeping its grants rule-sourced.
 *
 * `app_grants.directory_rule_id` would go NULL with the rule and turn every
 * grant it made into a hand-made one the directory can never withdraw. So its
 * live grants move to another rule of the same connection first — the marker
 * means "a rule of this directory", and the next sync revokes or re-roles them
 * exactly as it would have. With no other rule left, the next sync would
 * revoke every one of them, so that is done now instead.
 */
export async function deleteRule(db: Db, ruleId: string, actorIdentityId: string | null): Promise<{ revoked: number }> {
  const rows = await db.select().from(directoryRules).where(eq(directoryRules.id, ruleId)).limit(1);
  const rule = rows[0];
  if (!rule) throw new DirectoryRefused("rule_not_found", "no such rule.");

  const heir = await db
    .select({ id: directoryRules.id })
    .from(directoryRules)
    .where(and(eq(directoryRules.connectionId, rule.connectionId), ne(directoryRules.id, ruleId)))
    .orderBy(asc(directoryRules.position))
    .limit(1);

  let revoked = 0;
  if (!heir[0]) {
    const live = await db
      .select({ identityId: appGrants.identityId, app: appGrants.app })
      .from(appGrants)
      .where(and(eq(appGrants.directoryRuleId, ruleId), isNull(appGrants.revokedAt)));
    for (const grant of live) {
      await revokeApp(db, { ...grant, reason: "grant_revoked", actorIdentityId });
      revoked += 1;
    }
  }

  await db.transaction(async (tx) => {
    if (heir[0]) {
      await tx
        .update(appGrants)
        .set({ directoryRuleId: heir[0].id })
        .where(and(eq(appGrants.directoryRuleId, ruleId), isNull(appGrants.revokedAt)));
    }
    await tx.delete(directoryRules).where(eq(directoryRules.id, ruleId));
    await writeAudit(tx, {
      actorIdentityId,
      action: "directory_rule.deleted",
      entityType: "directory_rule",
      entityId: ruleId,
      before: { connectionId: rule.connectionId, group: rule.groupExternalId, app: rule.app, role: rule.role },
      after: { revoked },
    });
  });
  return { revoked };
}

export interface DirectoryDeps {
  fetchImpl?: typeof fetch;
  /** Skip the read: the connect flow has just read it. */
  snapshot?: DirectorySnapshot;
}

async function readSnapshot(conn: Awaited<ReturnType<typeof liveConnection>>, deps: DirectoryDeps): Promise<DirectorySnapshot> {
  let snapshot = deps.snapshot;
  if (!snapshot && conn.provider === "entra") {
    const config = entraDirectoryConfig();
    if (!config) throw new DirectoryRefused("not_configured", "ENTRA_CLIENT_ID / ENTRA_CLIENT_SECRET are not set.");
    // The allowlist is re-read on every sync, so removing a tenant from it
    // stops the sync as well as the sign-in. No list reads any consented tenant.
    if (!tenantAdmitted(config.allowedTenants, conn.tenantId)) {
      throw new DirectoryRefused("tenant_not_allowed", "this tenant is no longer in ENTRA_ALLOWED_TENANTS.");
    }
    snapshot = await readEntraDirectory({
      tenantId: conn.tenantId,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      fetchImpl: deps.fetchImpl,
    });
  }
  if (!snapshot) {
    const config = googleDirectoryConfig();
    if (!config) throw new DirectoryRefused("not_configured", "GOOGLE_CLIENT_ID / _SECRET are not set.");
    if (!conn.credentialEncrypted || conn.keyVersion === null) {
      throw new DirectoryRefused("not_configured", "this connection holds no credential; reconnect it.");
    }
    const refreshToken = decryptSecret(conn.credentialEncrypted, "directory", conn.keyVersion);
    snapshot = await readGoogleDirectory({
      accessToken: () => refreshGoogleAccessToken(config, refreshToken, deps.fetchImpl),
      fetchImpl: deps.fetchImpl,
    });
  }
  // A Google refresh token belongs to whichever Workspace its admin was in;
  // one that now reads another customer is not this connection any more.
  if (snapshot.provider !== conn.provider || snapshot.tenantId.toLowerCase() !== conn.tenantId.toLowerCase()) {
    throw new DirectoryRefused("tenant_changed", "the directory read belongs to a different tenant than the one connected.");
  }
  return snapshot;
}

/** The report's own problem codes, on top of the planner's closed set. */
export const DIRECTORY_REPORT_PROBLEM_CODES = [
  /** A rule names a home-org-only app for a client org; those grants are skipped. */
  "cross_org_app",
  /** The address belongs to a person in another organization; left alone. */
  "email_in_other_org",
  /** The address belongs to an agent, which no directory knows; left alone. */
  "agent_identity",
  /** A service refused an action at apply time (its message is the detail). */
  "refused",
] as const;

export type DirectoryReportProblemCode = DirectoryProblemCode | (typeof DIRECTORY_REPORT_PROBLEM_CODES)[number];

export interface DirectoryReportProblem {
  code: DirectoryReportProblemCode;
  ref: string;
  detail: string;
}

/** What `last_sync` holds, and what a preview shows. */
export interface DirectorySyncReport {
  at: string;
  /** False for a preview: nothing was written. */
  applied: boolean;
  /** Set when the sync could not run at all (a refused read, a missing credential). */
  error: string | null;
  actions: DirectoryAction[];
  problems: DirectoryReportProblem[];
  invitations: Array<InvitationOutcome & { email: string; identityId: string }>;
  users: number;
  /** The directory's groups, for the rule editor between syncs. */
  groups: Array<{ id: string; name: string; members: number }>;
}

interface SyncState {
  orgKind: OrgKind;
  current: CurrentPerson[];
  idByEmail: Map<string, string>;
  otherOrgEmails: Set<string>;
  agentEmails: Set<string>;
  rules: Array<DirectoryRule & { id: string }>;
}

async function loadState(db: DbOrTx, conn: { id: string; orgId: string; provider: DirectoryProvider }, snapshot: DirectorySnapshot): Promise<SyncState> {
  const org = await db.select({ kind: orgs.kind, status: orgs.status }).from(orgs).where(eq(orgs.id, conn.orgId)).limit(1);
  if (!org[0]) throw new DirectoryRefused("org_not_found", `no organization ${conn.orgId}.`);
  if (org[0].status !== "active") throw new DirectoryRefused("org_not_active", `organization ${conn.orgId} is ${org[0].status}.`);

  const people = await db
    .select({ id: identities.id, email: identities.email, kind: identities.kind, status: identities.status, suspendedByDirectory: identities.suspendedByDirectory })
    .from(identities)
    .where(eq(identities.orgId, conn.orgId));
  const links = await db
    .select({ identityId: ssoLinks.identityId, subject: ssoLinks.subject })
    .from(ssoLinks)
    .innerJoin(identities, eq(ssoLinks.identityId, identities.id))
    .where(and(eq(identities.orgId, conn.orgId), eq(ssoLinks.provider, conn.provider)));
  const grants = await db
    .select({ identityId: appGrants.identityId, app: appGrants.app, role: appGrants.role, ruleConnection: directoryRules.connectionId })
    .from(appGrants)
    .innerJoin(identities, eq(appGrants.identityId, identities.id))
    .leftJoin(directoryRules, eq(appGrants.directoryRuleId, directoryRules.id))
    .where(and(eq(identities.orgId, conn.orgId), isNull(appGrants.revokedAt)));

  const verified = new Set(snapshot.verifiedDomains);
  const subjectOf = new Map(links.map((l) => [l.identityId, l.subject]));
  const current: CurrentPerson[] = people.map((p) => ({
    email: p.email,
    // Bound only on a domain this tenant owns — see the module comment.
    subject: verified.has(domainOf(p.email)) ? (subjectOf.get(p.id) ?? null) : null,
    status: p.status,
    suspendedByDirectory: p.suspendedByDirectory,
    grants: grants
      .filter((g) => g.identityId === p.id)
      // Rule-sourced means "by a rule of THIS connection": the other provider's
      // directory on the same org is, from here, a hand.
      .map((g) => ({ app: g.app, role: g.role, ruleSourced: g.ruleConnection === conn.id })),
  }));

  const emails = [...new Set(snapshot.users.map((u) => normalizeEmail(u.email)))];
  const elsewhere = emails.length
    ? await db
        .select({ email: identities.email })
        .from(identities)
        .where(and(inArray(identities.email, emails), ne(identities.orgId, conn.orgId)))
    : [];

  const rules = await listRules(db, conn.id);
  return {
    orgKind: org[0].kind,
    current,
    idByEmail: new Map(people.map((p) => [p.email, p.id])),
    otherOrgEmails: new Set(elsewhere.map((e) => e.email)),
    agentEmails: new Set(people.filter((p) => p.kind === "agent").map((p) => p.email)),
    rules: rules.map((r) => ({ id: r.id, groupId: r.groupExternalId, app: r.app, role: r.role })),
  };
}

/**
 * Apply this service's own invariants to the planner's actions: drop what
 * would touch a person in another org, or an agent, and grants of
 * home-org-only apps to a client org — and a `create` left with no grant,
 * which the planner makes only for somebody a rule grants to.
 *
 * An agent is made in the console, never by a directory, so no directory
 * speaks for it: a user who happens to share its address must not link a
 * subject to it (that is the takeover the sign-in paths refuse), suspend it,
 * or re-role it. Dropped by address, before any service is called.
 */
export function admitPlan(
  plan: { actions: DirectoryAction[]; problems: DirectoryReportProblem[] },
  ctx: { orgKind: OrgKind; otherOrgEmails: ReadonlySet<string>; agentEmails?: ReadonlySet<string> },
): { actions: DirectoryAction[]; problems: DirectoryReportProblem[] } {
  const problems = [...plan.problems];
  const crossOrg = new Map<AppId, number>();
  const elsewhere = new Set<string>();
  const agents = new Set<string>();

  let actions = plan.actions.filter((action) => {
    if (ctx.agentEmails?.has(action.email)) {
      agents.add(action.email);
      return false;
    }
    if (ctx.otherOrgEmails.has(action.email)) {
      elsewhere.add(action.email);
      return false;
    }
    if (action.kind === "grant" && !isGrantable(action.app, ctx.orgKind)) {
      crossOrg.set(action.app, (crossOrg.get(action.app) ?? 0) + 1);
      return false;
    }
    return true;
  });
  const granted = new Set(actions.filter((a) => a.kind === "grant").map((a) => a.email));
  actions = actions.filter((a) => a.kind !== "create" || granted.has(a.email));

  for (const email of [...elsewhere].sort()) {
    problems.push({ code: "email_in_other_org", ref: email, detail: "this address belongs to a person in another organization" });
  }
  for (const email of [...agents].sort()) {
    problems.push({ code: "agent_identity", ref: email, detail: "this address belongs to an agent, which a directory never changes" });
  }
  for (const [app, count] of crossOrg) {
    problems.push({
      code: "cross_org_app",
      ref: app,
      detail: `${app} may only be granted inside the home organization; ${count} grant${count === 1 ? "" : "s"} skipped`,
    });
  }
  return { actions, problems };
}

/** The first rule that gives this directory user `app` — the one a grant is recorded against. */
function ruleResolver(snapshot: DirectorySnapshot, rules: SyncState["rules"]) {
  const subjectByEmail = new Map(snapshot.users.map((u) => [normalizeEmail(u.email), u.subject]));
  const members = new Map(snapshot.groups.map((g) => [g.id, new Set(g.memberSubjects)]));
  return (email: string, app: AppId): string | null => {
    const subject = subjectByEmail.get(email);
    const rule = rules.find(
      (r) => r.app === app && (r.groupId === EVERYONE || (subject !== undefined && members.get(r.groupId)?.has(subject))),
    );
    return rule?.id ?? null;
  };
}

async function plan(db: DbOrTx, conn: { id: string; orgId: string; provider: DirectoryProvider }, snapshot: DirectorySnapshot) {
  const state = await loadState(db, conn, snapshot);
  const planned = planDirectorySync({ snapshot, rules: state.rules, current: state.current });
  return { state, ...admitPlan(planned, state) };
}

function reportBase(snapshot: DirectorySnapshot | null) {
  return {
    at: new Date().toISOString(),
    invitations: [],
    users: snapshot?.users.length ?? 0,
    groups: (snapshot?.groups ?? []).map((g) => ({ id: g.id, name: g.name, members: g.memberSubjects.length })),
  };
}

/** A read failure an operator can act on, as one line — never a response body. */
function readFailure(error: unknown): string | null {
  if (error instanceof DirectoryRefused || error instanceof DirectoryReadError) return error.message;
  return null;
}

/** Read and plan, write nothing. */
export async function previewDirectorySync(db: Db, connectionId: string, deps: DirectoryDeps = {}): Promise<DirectorySyncReport> {
  const conn = await liveConnection(db, connectionId);
  try {
    const snapshot = await readSnapshot(conn, deps);
    const { actions, problems } = await plan(db, conn, snapshot);
    return { ...reportBase(snapshot), applied: false, error: null, actions, problems };
  } catch (error) {
    const failure = readFailure(error);
    if (failure === null) throw error;
    return { ...reportBase(null), applied: false, error: failure, actions: [], problems: [] };
  }
}

/** The writes an action maps to — the existing services, as a seam for tests. */
export interface DirectoryPorts {
  createPerson(input: { email: string; name: string; subject: string }): Promise<string>;
  linkSubject(identityId: string, subject: string): Promise<void>;
  grant(identityId: string, app: AppId, role: string, ruleId: string | null): Promise<"granted" | "unchanged" | "role_changed">;
  revoke(identityId: string, app: AppId): Promise<void>;
  suspend(identityId: string): Promise<void>;
  reactivate(identityId: string): Promise<void>;
}

export function servicePorts(db: Db, conn: { orgId: string; provider: DirectoryProvider }, actorIdentityId: string | null): DirectoryPorts {
  return {
    createPerson: async ({ email, name, subject }) =>
      (await createIdentity(db, { email, name: name || null, orgId: conn.orgId, provider: conn.provider, subject, actorIdentityId })).id,
    linkSubject: (identityId, subject) => linkSsoSubject(db, identityId, conn.provider, subject, actorIdentityId),
    grant: async (identityId, app, role, directoryRuleId) =>
      (await setAppRole(db, { identityId, app, role, actorIdentityId, directoryRuleId })).outcome,
    revoke: (identityId, app) => revokeApp(db, { identityId, app, reason: "grant_revoked", actorIdentityId }),
    suspend: async (identityId) => {
      await setIdentityStatus(db, identityId, "suspended", actorIdentityId, { byDirectory: true });
    },
    reactivate: async (identityId) => {
      await setIdentityStatus(db, identityId, "active", actorIdentityId);
    },
  };
}

/**
 * Run the admitted actions in the planner's order. A refusal skips that action
 * and is reported; a failed `create` skips the rest of that person's actions.
 * Anything else is a bug and propagates.
 */
export async function executeActions(
  ports: DirectoryPorts,
  actions: readonly DirectoryAction[],
  ctx: { idByEmail: Map<string, string>; ruleFor: (email: string, app: AppId) => string | null },
): Promise<{ applied: DirectoryAction[]; problems: DirectoryReportProblem[]; granted: Array<{ email: string; identityId: string; app: AppId }> }> {
  const ids = new Map(ctx.idByEmail);
  const applied: DirectoryAction[] = [];
  const problems: DirectoryReportProblem[] = [];
  const granted: Array<{ email: string; identityId: string; app: AppId }> = [];
  const failed = new Set<string>();

  for (const action of actions) {
    if (failed.has(action.email)) continue;
    try {
      if (action.kind === "create") {
        ids.set(action.email, await ports.createPerson(action));
      } else {
        const identityId = ids.get(action.email);
        if (!identityId) throw new Error(`directory sync: no identity for ${action.email}`);
        if (action.kind === "link_subject") await ports.linkSubject(identityId, action.subject);
        else if (action.kind === "revoke") await ports.revoke(identityId, action.app);
        else if (action.kind === "suspend") await ports.suspend(identityId);
        else if (action.kind === "reactivate") await ports.reactivate(identityId);
        else {
          const outcome = await ports.grant(identityId, action.app, action.role, ctx.ruleFor(action.email, action.app));
          // A role change re-invites too: a pending invitation still names the old role.
          if (outcome !== "unchanged") granted.push({ email: action.email, identityId, app: action.app });
        }
      }
      applied.push(action);
    } catch (error) {
      if (!(error instanceof GrantRefused || error instanceof IdentityRefused)) throw error;
      problems.push({ code: "refused", ref: action.email, detail: `${action.kind}: ${error.message}` });
      if (action.kind === "create") failed.add(action.email);
    }
  }
  return { applied, problems, granted };
}

/**
 * Read, plan, apply, invite, and record the report on the connection. A read
 * that cannot run is recorded as the report's `error` and returned, not thrown.
 */
export async function applyDirectorySync(
  db: Db,
  connectionId: string,
  actorIdentityId: string | null,
  deps: DirectoryDeps = {},
): Promise<DirectorySyncReport> {
  const conn = await liveConnection(db, connectionId);
  let report: DirectorySyncReport;
  try {
    const snapshot = await readSnapshot(conn, deps);
    const { state, actions, problems } = await plan(db, conn, snapshot);
    const result = await executeActions(servicePorts(db, conn, actorIdentityId), actions, {
      idByEmail: state.idByEmail,
      ruleFor: ruleResolver(snapshot, state.rules),
    });
    // After every grant has committed: a product that is down or has no
    // endpoint yet costs a line in the report, never a grant.
    const invitations = [];
    for (const g of result.granted) {
      invitations.push({ email: g.email, identityId: g.identityId, ...(await inviteIntoProduct(db, g.identityId, g.app, deps)) });
    }
    report = {
      ...reportBase(snapshot),
      applied: true,
      error: null,
      actions: result.applied,
      problems: [...problems, ...result.problems],
      invitations,
    };
  } catch (error) {
    const failure = readFailure(error);
    if (failure === null) throw error;
    // Keep the last good read's groups, so the rule editor still has them.
    report = { ...reportBase(null), groups: (conn.lastSync as DirectorySyncReport | null)?.groups ?? [], applied: true, error: failure, actions: [], problems: [] };
  }

  await db
    .update(directoryConnections)
    .set({
      lastSync: report as unknown as Record<string, unknown>,
      ...(report.error ? {} : { lastSyncedAt: new Date(report.at) }),
    })
    .where(eq(directoryConnections.id, connectionId));
  return report;
}

/** A tenant this deployment may read: any, when no allowlist is set (as for Google), else one on it. */
export function tenantAdmitted(allowedTenants: readonly string[], tenantId: string): boolean {
  return allowedTenants.length === 0 || allowedTenants.some((t) => t.toLowerCase() === tenantId);
}
