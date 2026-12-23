import { sql, type SQL } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { isDomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, pgCode, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import {
  addTeamMember, archiveTeam, createPrincipal, createTeam, lockMembership, removeTeamMember, renameTeam,
  setPrincipalActive, updatePrincipalProfile,
} from "@/lib/principals/commands";
import type { ScimOutcome } from "./audit";
import { scimAllowedDomains } from "./dark";
import { invalidValue, ScimError, scimNotFound } from "./errors";
import { GROUP_FILTER_ATTRS, parseFilter, USER_FILTER_ATTRS, type FilterTerm } from "./filter";
import {
  applyGroupOps, applyUserOps, groupFromResource, parsePatch, principalName, teamNameKey, userFromResource, type GroupDraft, type UserDraft,
} from "./patch";
import {
  etagMatches, groupResource, listResponse, MAX_RESULTS, project, readProjection, userResource, type GroupView, type UserView,
} from "./resources";

/**
 * Enforced here or in lib/principals/commands.ts, never in a route:
 * - A User is a MEMBER principal. Guests, clients, agents and System are invisible: 404 by id, absent from
 * every list.
 * - SCIM never reads or sets a role, never touches boards, and never deletes: `active: false` and DELETE
 * deactivate; DELETE also hides the person from SCIM until a later POST for the address.
 * - Only what SCIM did is undone by SCIM; a hand's deactivation, team or membership stays, and the call
 * reports it as kept.
 * - The last active admin is never deactivated, and an admin's address never moves. A member's moves only
 * while ALLOWED_EMAIL_DOMAINS is set.
 * - One person per staff address; a POST for a member SCIM doesn't hold yet adopts them.
 * Every write takes the membership lock first, then the row.
 */

export interface ScimCall {
  actor: Actor;
  base: string;
  url: URL;
  req: Request;
  id?: string;
  body?: unknown;
}

export interface ScimAudit {
  action: string;
  outcome: ScimOutcome;
  reason?: string;
  targetType?: "user" | "group";
  targetId?: Id;
  detail?: Record<string, unknown>;
}

export interface ScimReply {
  status: number;
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
  audit: ScimAudit;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ws = (c: ScimCall) => c.actor.principal.workspaceId;
const taken = (what: string) => new ScimError(409, "uniqueness", `That ${what} is already in use in this workspace.`, "uniqueness");
const stale = () => new ScimError(412, undefined, "The resource changed since that version. Read it again.", "precondition_failed");

function paging(url: URL): { startIndex: number; count: number } {
  const num = (name: string, dflt: number) => {
    const raw = url.searchParams.get(name);
    if (raw === null || raw === "") return dflt;
    if (!/^-?\d{1,9}$/.test(raw.trim())) throw invalidValue(`${name} is a whole number.`);
    return Number(raw);
  };
  return {
    startIndex: Math.max(1, num("startIndex", 1)),
    count: Math.min(MAX_RESULTS, Math.max(0, num("count", 100))),
  };
}

function filterOf(url: URL, attrs: typeof USER_FILTER_ATTRS): FilterTerm[] {
  const f = url.searchParams.get("filter");
  return f === null || !f.trim() ? [] : parseFilter(f, attrs);
}

interface MemberRow {
  id: Id; email: string; name: string; role: string | null; deactivated: boolean; createdAt: Date; lastModified: Date;
  bound: boolean; createdByScim: boolean; hidden: boolean;
  /** True while the current deactivation is the one SCIM made. */
  scimDeactivated: boolean;
  userName: string; externalId: string | null; givenName: string | null; familyName: string | null; formatted: string | null; displayName: string | null;
}

const USER_SELECT = sql`
  SELECT p.id, p.email, p.name, p.role, p.deactivated_at IS NOT NULL AS deactivated, p.created_at,
    GREATEST(p.created_at, su.updated_at, p.deactivated_at) AS last_modified,
    su.principal_id IS NOT NULL AS bound, COALESCE(su.created_by_scim, false) AS created_by_scim, su.deleted_at IS NOT NULL AS hidden,
    (su.deactivated_at IS NOT NULL AND p.deactivated_at = su.deactivated_at) AS scim_deactivated,
    COALESCE(su.user_name, p.email) AS user_name, su.external_id, su.given_name, su.family_name, su.formatted_name, su.display_name
  FROM principal p LEFT JOIN scim_user su ON su.principal_id = p.id`;

const memberRow = (x: Record<string, unknown>): MemberRow => ({
  id: x.id as Id, email: x.email as string, name: x.name as string, role: (x.role as string | null) ?? null,
  deactivated: x.deactivated === true, createdAt: toDate(x.created_at)!, lastModified: toDate(x.last_modified)!,
  bound: x.bound === true, createdByScim: x.created_by_scim === true, hidden: x.hidden === true, scimDeactivated: x.scim_deactivated === true,
  userName: x.user_name as string, externalId: (x.external_id as string | null) ?? null,
  givenName: (x.given_name as string | null) ?? null, familyName: (x.family_name as string | null) ?? null,
  formatted: (x.formatted_name as string | null) ?? null, displayName: (x.display_name as string | null) ?? null,
});

/** Kind member, not hidden by a SCIM DELETE. */
const visibleUser = (workspaceId: Id) => sql`p.workspace_id = ${workspaceId} AND p.kind = 'member' AND su.deleted_at IS NULL`;

async function loadUser(tx: Tx, c: ScimCall, id: string | undefined, lock = false): Promise<MemberRow> {
  if (!isUuid(id)) throw scimNotFound();
  const r = await one<Record<string, unknown>>(tx, sql`${USER_SELECT} WHERE p.id = ${id} AND ${visibleUser(ws(c))}${lock ? sql` FOR NO KEY UPDATE OF p` : sql``}`);
  if (!r) throw scimNotFound();
  return memberRow(r);
}

const userView = (m: MemberRow): UserView => ({
  id: m.id, userName: m.userName, externalId: m.externalId, givenName: m.givenName, familyName: m.familyName,
  formatted: m.formatted, name: m.name, email: m.email, active: !m.deactivated, created: m.createdAt, lastModified: m.lastModified,
});

const draftOf = (m: MemberRow): UserDraft => ({
  userName: m.userName, externalId: m.externalId, givenName: m.givenName, familyName: m.familyName,
  formatted: m.formatted, displayName: m.displayName, email: m.email, active: !m.deactivated,
});

function userWhere(terms: FilterTerm[]): SQL {
  const conds = terms.map((t): SQL => {
    if (t.attr === "id") return isUuid(t.value) ? sql`p.id = ${t.value}` : sql`false`;
    if (typeof t.value !== "string") return sql`false`;
    switch (t.attr) {
      case "userName": return sql`lower(COALESCE(su.user_name, p.email)) = lower(${t.value})`;
      case "externalId": return sql`su.external_id = ${t.value}`;
      default: return sql`p.email = lower(${t.value})`; // emails.value
    }
  });
  return conds.length ? sql.join(conds, sql` AND `) : sql`true`;
}

export async function listUsers(tx: Tx, c: ScimCall): Promise<ScimReply> {
  const terms = filterOf(c.url, USER_FILTER_ATTRS);
  const { startIndex, count } = paging(c.url);
  const where = sql`${visibleUser(ws(c))} AND ${userWhere(terms)}`;
  const total = Number((await one<{ n: string }>(tx, sql`SELECT count(*) AS n FROM principal p LEFT JOIN scim_user su ON su.principal_id = p.id WHERE ${where}`))!.n);
  const page = count === 0 ? [] : await rows<Record<string, unknown>>(tx, sql`
    ${USER_SELECT} WHERE ${where} ORDER BY p.created_at, p.id LIMIT ${count} OFFSET ${startIndex - 1}`);
  const proj = readProjection(c.url);
  const resources = page.map((r) => project(userResource(userView(memberRow(r)), c.base).resource, proj));
  return {
    status: 200, body: listResponse(resources, total, startIndex),
    audit: { action: "users.list", outcome: "ok", detail: { filter: terms.map((t) => t.attr), startIndex, count, returned: resources.length } },
  };
}

export async function getUser(tx: Tx, c: ScimCall): Promise<ScimReply> {
  const m = await loadUser(tx, c, c.id);
  const { resource, version } = userResource(userView(m), c.base);
  const audit: ScimAudit = { action: "users.get", outcome: "ok", targetType: "user", targetId: m.id };
  if (etagMatches(c.req.headers.get("if-none-match"), version)) return { status: 304, headers: { ETag: version }, audit };
  return { status: 200, body: project(resource, readProjection(c.url)), headers: { ETag: version }, audit };
}

function checkIfMatch(c: ScimCall, version: string): void {
  const h = c.req.headers.get("if-match");
  if (h !== null && !etagMatches(h, version)) throw stale();
}

/** Another visible resource already presents this userName (or externalId). */
async function assertUnique(tx: Tx, c: ScimCall, selfId: Id | null, d: UserDraft): Promise<void> {
  const others = selfId ? sql`AND p.id <> ${selfId}` : sql``;
  if (await one(tx, sql`SELECT 1 FROM principal p LEFT JOIN scim_user su ON su.principal_id = p.id
      WHERE ${visibleUser(ws(c))} ${others} AND lower(COALESCE(su.user_name, p.email)) = lower(${d.userName})`)) throw taken("userName");
  if (d.externalId && await one(tx, sql`SELECT 1 FROM scim_user su JOIN principal p ON p.id = su.principal_id
      WHERE ${visibleUser(ws(c))} ${others} AND su.external_id = ${d.externalId}`)) throw taken("externalId");
}

/** Its email, else a userName that is one. */
function addressOf(d: UserDraft): string {
  const address = (d.email ?? (EMAIL_RE.test(d.userName) ? d.userName : null))?.trim().toLowerCase();
  if (!address) throw invalidValue("A Sechura member needs an email address: send emails, or a userName that is an address.", "email_required");
  if (!EMAIL_RE.test(address) || address.length > 254) throw invalidValue("That email address isn't valid.", "email_invalid");
  return address;
}

function assertDomain(email: string): void {
  const allowed = scimAllowedDomains();
  if (allowed && !allowed.includes(email.split("@")[1] ?? ""))
    throw invalidValue("That email address isn't on one of this workspace's allowed sign-in domains (ALLOWED_EMAIL_DOMAINS), so SCIM can't add or change this person.", "domain_not_allowed");
}

function fromDomain(e: unknown): never {
  // A sign-in admitting the same address between the check and the insert (it takes no membership lock).
  if (pgCode(e) === "23505") throw taken("email address");
  if (!isDomainError(e)) throw e;
  if (e.code === "unique_violation") throw taken("email address");
  if (e.details?.reason === "last_admin")
    throw new ScimError(400, "mutability", "This is the workspace's last active manager, so Sechura keeps them active. Make someone else a manager first.", "last_admin");
  if (e.code === "not_found") throw scimNotFound();
  // A live automation names the team, which only an admin may archive, having seen which; or a live team
  // took the name in a race past assertGroupUnique.
  if (e.details?.reason === "team_in_use")
    throw new ScimError(400, "mutability", "Automations route work to this team, so Sechura keeps it. A manager can archive it in the app.", "team_in_use");
  if (e.details?.reason === "team_name_taken") throw taken("displayName");
  if (e.code === "validation") throw invalidValue(e.message);
  throw e;
}

const DEACTIVATED_AT = (id: Id) => sql`(SELECT deactivated_at FROM principal WHERE id = ${id})`;

const nameParts = (x: UserDraft) => JSON.stringify([x.displayName, x.formatted, x.givenName, x.familyName]);

/**
 * Under the membership lock and the member's row lock. Returns what changed, and whether a hand's
 * deactivation was kept. The person's name follows SCIM's only when the request changed it, so a call
 * about something else never undoes a rename made in Sechura.
 */
async function applyUser(tx: Tx, c: ScimCall, m: MemberRow, d: UserDraft): Promise<{ changed: string[]; kept: boolean }> {
  assertDomain(m.email);
  const email = addressOf(d);
  assertDomain(email);
  await assertUnique(tx, c, m.id, d);
  const changed: string[] = [];
  if (email !== m.email) {
    if (m.role === "admin")
      throw new ScimError(400, "mutability", "A manager's email address changes in Sechura, by a manager: SCIM never moves a manager's account to a new address.", "admin_email");
    // The new address signs in as this person, private boards included. Without an allowed-domains list
    // nothing vouches for who holds it, so a leaked token could take any member's account.
    if (!scimAllowedDomains())
      throw new ScimError(400, "mutability", "Sechura changes a member's sign-in address through SCIM only while the workspace limits sign-in to its own domains (ALLOWED_EMAIL_DOMAINS): without that list, the new address could be anyone's, and it would sign in as this person.", "email_needs_domains");
    await updatePrincipalProfile(tx, c.actor, { principalId: m.id, email }).catch(fromDomain);
    changed.push("emails");
  }
  if (nameParts(d) !== nameParts(draftOf(m)) && principalName(d) !== m.name) {
    await updatePrincipalProfile(tx, c.actor, { principalId: m.id, name: principalName(d) }).catch(fromDomain);
    changed.push("name");
  }
  if (d.userName !== m.userName) changed.push("userName");
  if ((d.externalId ?? null) !== m.externalId) changed.push("externalId");

  await tx.execute(sql`
    INSERT INTO scim_user (principal_id, workspace_id, user_name, external_id, given_name, family_name, formatted_name, display_name, created_by_scim)
    VALUES (${m.id}, ${ws(c)}, ${d.userName}, ${d.externalId}, ${d.givenName}, ${d.familyName}, ${d.formatted}, ${d.displayName}, false)
    ON CONFLICT (principal_id) DO UPDATE SET
      user_name = EXCLUDED.user_name, external_id = EXCLUDED.external_id, given_name = EXCLUDED.given_name,
      family_name = EXCLUDED.family_name, formatted_name = EXCLUDED.formatted_name, display_name = EXCLUDED.display_name,
      deleted_at = NULL, updated_at = now()`);

  let kept = false;
  if (d.active === m.deactivated) {
    if (!d.active) {
      await setPrincipalActive(tx, c.actor, { principalId: m.id, active: false }).catch(fromDomain);
      await tx.execute(sql`UPDATE scim_user SET deactivated_at = ${DEACTIVATED_AT(m.id)} WHERE principal_id = ${m.id}`);
      changed.push("active");
    } else if (m.scimDeactivated) {
      await setPrincipalActive(tx, c.actor, { principalId: m.id, active: true }).catch(fromDomain);
      await tx.execute(sql`UPDATE scim_user SET deactivated_at = NULL WHERE principal_id = ${m.id}`);
      changed.push("active");
    } else {
      kept = true; // A hand deactivated them: only a hand reactivates them
    }
  }
  return { changed, kept };
}

function userAction(changed: string[], d: UserDraft, kept: boolean): string {
  if (kept) return "user.reactivate";
  if (changed.includes("active")) return d.active ? "user.reactivate" : "user.deactivate";
  return "user.update";
}

async function userReply(tx: Tx, c: ScimCall, id: Id, status: number, audit: ScimAudit): Promise<ScimReply> {
  const m = memberRow((await one<Record<string, unknown>>(tx, sql`${USER_SELECT} WHERE p.id = ${id}`))!);
  const { resource, version } = userResource(userView(m), c.base);
  return { status, body: resource, headers: { ETag: version, ...(status === 201 ? { Location: `${c.base}/Users/${id}` } : {}) }, audit };
}

export async function createUser(tx: Tx, c: ScimCall): Promise<ScimReply> {
  await lockMembership(tx, ws(c));
  const { draft, ignored } = userFromResource(c.body);
  const email = addressOf(draft);
  assertDomain(email);
  const holder = await one<{ id: Id; kind: string; bound: boolean; hidden: boolean }>(tx, sql`
    SELECT p.id, p.kind, su.principal_id IS NOT NULL AS bound, su.deleted_at IS NOT NULL AS hidden
    FROM principal p LEFT JOIN scim_user su ON su.principal_id = p.id
    WHERE p.workspace_id = ${ws(c)} AND p.email = ${email} AND p.kind <> 'client' FOR NO KEY UPDATE OF p`);
  // A guest or agent holding the address is not SCIM's, and a member SCIM already holds is a conflict. A
  // client contact is never matched here.
  if (holder && (holder.kind !== "member" || (holder.bound && !holder.hidden))) throw taken("email address");

  if (holder) {
    // Unbound, or hidden by an earlier DELETE.
    const m = await loadUserAny(tx, c, holder.id);
    const { changed, kept } = await applyUser(tx, c, m, { ...draft, email });
    return userReply(tx, c, m.id, 201, {
      action: "user.adopt", outcome: kept ? "kept" : "ok", ...(kept ? { reason: "hand_deactivated" } : {}),
      targetType: "user", targetId: m.id, detail: { changed, ignored },
    });
  }

  // Sign-in reads an unset list as no domain, so SCIM makes no new person without it either.
  if (!scimAllowedDomains())
    throw invalidValue("Sechura adds people through SCIM only while the workspace limits sign-in to its own domains: set ALLOWED_EMAIL_DOMAINS. Without it, sign-in admits no new address, and a SCIM token could plant one.", "create_needs_domains");
  await assertUnique(tx, c, null, draft);
  const p = await createPrincipal(tx, c.actor, { kind: "member", role: "member", name: principalName(draft), email }).catch(fromDomain);
  await tx.execute(sql`
    INSERT INTO scim_user (principal_id, workspace_id, user_name, external_id, given_name, family_name, formatted_name, display_name, created_by_scim)
    VALUES (${p.id}, ${ws(c)}, ${draft.userName}, ${draft.externalId}, ${draft.givenName}, ${draft.familyName}, ${draft.formatted}, ${draft.displayName}, true)`);
  if (!draft.active) {
    await setPrincipalActive(tx, c.actor, { principalId: p.id, active: false }).catch(fromDomain);
    await tx.execute(sql`UPDATE scim_user SET deactivated_at = ${DEACTIVATED_AT(p.id)} WHERE principal_id = ${p.id}`);
  }
  return userReply(tx, c, p.id, 201, { action: "user.create", outcome: "ok", targetType: "user", targetId: p.id, detail: { ignored } });
}

/** Hidden or not: a POST may bring a hidden one back. */
async function loadUserAny(tx: Tx, c: ScimCall, id: Id): Promise<MemberRow> {
  const r = await one<Record<string, unknown>>(tx, sql`${USER_SELECT} WHERE p.id = ${id} AND p.workspace_id = ${ws(c)} AND p.kind = 'member'`);
  if (!r) throw scimNotFound();
  const m = memberRow(r);
  // Never a stale one: a hidden member presents its address again until the draft sets a userName.
  return m.hidden ? { ...m, userName: m.email, externalId: null } : m;
}

async function updateUser(tx: Tx, c: ScimCall, mode: "put" | "patch"): Promise<ScimReply> {
  await lockMembership(tx, ws(c));
  const m = await loadUser(tx, c, c.id, true);
  checkIfMatch(c, userResource(userView(m), c.base).version);
  const { draft, ignored } = mode === "put" ? userFromResource(c.body, draftOf(m)) : applyUserOps(draftOf(m), parsePatch(c.body));
  const { changed, kept } = await applyUser(tx, c, m, draft);
  return userReply(tx, c, m.id, 200, {
    action: userAction(changed, draft, kept), outcome: kept ? "kept" : "ok", ...(kept ? { reason: "hand_deactivated" } : {}),
    targetType: "user", targetId: m.id, detail: { changed, ignored },
  });
}

export const replaceUser = (tx: Tx, c: ScimCall) => updateUser(tx, c, "put");
export const patchUser = (tx: Tx, c: ScimCall) => updateUser(tx, c, "patch");

/** Deactivates (never deletes), and hides from SCIM. The last admin stays, visible. */
export async function deleteUser(tx: Tx, c: ScimCall): Promise<ScimReply> {
  await lockMembership(tx, ws(c));
  const m = await loadUser(tx, c, c.id, true);
  checkIfMatch(c, userResource(userView(m), c.base).version);
  assertDomain(m.email);
  await tx.execute(sql`
    INSERT INTO scim_user (principal_id, workspace_id, user_name, created_by_scim) VALUES (${m.id}, ${ws(c)}, ${m.userName}, false)
    ON CONFLICT (principal_id) DO NOTHING`);
  const deactivate = !m.deactivated;
  if (deactivate) {
    await setPrincipalActive(tx, c.actor, { principalId: m.id, active: false }).catch(fromDomain);
    await tx.execute(sql`UPDATE scim_user SET deactivated_at = ${DEACTIVATED_AT(m.id)} WHERE principal_id = ${m.id}`);
  }
  await tx.execute(sql`UPDATE scim_user SET deleted_at = now(), updated_at = now() WHERE principal_id = ${m.id}`);
  return { status: 204, audit: { action: "user.delete", outcome: "ok", targetType: "user", targetId: m.id, detail: { deactivated: deactivate } } };
}

interface TeamRow { id: Id; name: string; externalId: string | null; created: Date; lastModified: Date }

const GROUP_SELECT = sql`
  SELECT t.id, t.name, sg.external_id, sg.created_at, sg.updated_at FROM team t JOIN scim_group sg ON sg.team_id = t.id`;
const visibleGroup = (workspaceId: Id) => sql`t.workspace_id = ${workspaceId} AND sg.deleted_at IS NULL AND t.archived_at IS NULL`;
const teamRow = (x: Record<string, unknown>): TeamRow => ({
  id: x.id as Id, name: x.name as string, externalId: (x.external_id as string | null) ?? null,
  created: toDate(x.created_at)!, lastModified: toDate(x.updated_at)!,
});

/** Members only, not hidden, with whether SCIM added each. */
async function membersOf(tx: Tx, teamIds: Id[]): Promise<Map<Id, Array<{ id: Id; name: string; scim: boolean }>>> {
  const out = new Map<Id, Array<{ id: Id; name: string; scim: boolean }>>(teamIds.map((id) => [id, []]));
  if (!teamIds.length) return out;
  const r = await rows<{ team_id: Id; id: Id; name: string; scim: boolean }>(tx, sql`
    SELECT tm.team_id, p.id, p.name, stm.team_id IS NOT NULL AS scim
    FROM team_member tm JOIN principal p ON p.id = tm.principal_id
    LEFT JOIN scim_user su ON su.principal_id = p.id
    LEFT JOIN scim_team_member stm ON stm.team_id = tm.team_id AND stm.principal_id = tm.principal_id
    WHERE tm.team_id = ANY(ARRAY[${sql.join(teamIds.map((id) => sql`${id}`), sql`, `)}]::uuid[])
      AND p.kind = 'member' AND su.deleted_at IS NULL
    ORDER BY p.created_at, p.id`);
  for (const x of r) out.get(x.team_id)!.push({ id: x.id, name: x.name, scim: x.scim === true });
  return out;
}

const groupView = (t: TeamRow, members: Array<{ id: Id; name: string }>): GroupView => ({
  id: t.id, displayName: t.name, externalId: t.externalId, members: members.map(({ id, name }) => ({ id, name })),
  created: t.created, lastModified: t.lastModified,
});

async function loadGroup(tx: Tx, c: ScimCall, lock = false): Promise<{ team: TeamRow; members: Array<{ id: Id; name: string; scim: boolean }> }> {
  if (!isUuid(c.id)) throw scimNotFound();
  const r = await one<Record<string, unknown>>(tx, sql`${GROUP_SELECT} WHERE t.id = ${c.id} AND ${visibleGroup(ws(c))}${lock ? sql` FOR NO KEY UPDATE OF t` : sql``}`);
  if (!r) throw scimNotFound();
  const team = teamRow(r);
  return { team, members: (await membersOf(tx, [team.id])).get(team.id)! };
}

function groupWhere(terms: FilterTerm[]): SQL {
  const conds = terms.map((t): SQL => {
    if (t.attr === "id") return isUuid(t.value) ? sql`t.id = ${t.value}` : sql`false`;
    if (typeof t.value !== "string") return sql`false`;
    switch (t.attr) {
      case "displayName": return sql`lower(t.name) = lower(${t.value})`;
      case "externalId": return sql`sg.external_id = ${t.value}`;
      default: // members.value
        return isUuid(t.value) ? sql`EXISTS (
          SELECT 1 FROM team_member tm JOIN principal p ON p.id = tm.principal_id LEFT JOIN scim_user su ON su.principal_id = p.id
          WHERE tm.team_id = t.id AND tm.principal_id = ${t.value} AND p.kind = 'member' AND su.deleted_at IS NULL)` : sql`false`;
    }
  });
  return conds.length ? sql.join(conds, sql` AND `) : sql`true`;
}

export async function listGroups(tx: Tx, c: ScimCall): Promise<ScimReply> {
  const terms = filterOf(c.url, GROUP_FILTER_ATTRS);
  const { startIndex, count } = paging(c.url);
  const where = sql`${visibleGroup(ws(c))} AND ${groupWhere(terms)}`;
  const total = Number((await one<{ n: string }>(tx, sql`SELECT count(*) AS n FROM team t JOIN scim_group sg ON sg.team_id = t.id WHERE ${where}`))!.n);
  const teams = count === 0 ? [] : (await rows<Record<string, unknown>>(tx, sql`
    ${GROUP_SELECT} WHERE ${where} ORDER BY sg.created_at, t.id LIMIT ${count} OFFSET ${startIndex - 1}`)).map(teamRow);
  const proj = readProjection(c.url);
  const members = proj.excluded.includes("members") || (proj.attributes && !proj.attributes.includes("members"))
    ? new Map<Id, Array<{ id: Id; name: string; scim: boolean }>>() : await membersOf(tx, teams.map((t) => t.id));
  const resources = teams.map((t) => project(groupResource(groupView(t, members.get(t.id) ?? []), c.base).resource, proj));
  return {
    status: 200, body: listResponse(resources, total, startIndex),
    audit: { action: "groups.list", outcome: "ok", detail: { filter: terms.map((t) => t.attr), startIndex, count, returned: resources.length } },
  };
}

export async function getGroup(tx: Tx, c: ScimCall): Promise<ScimReply> {
  const { team, members } = await loadGroup(tx, c);
  const { resource, version } = groupResource(groupView(team, members), c.base);
  const audit: ScimAudit = { action: "groups.get", outcome: "ok", targetType: "group", targetId: team.id };
  if (etagMatches(c.req.headers.get("if-none-match"), version)) return { status: 304, headers: { ETag: version }, audit };
  return { status: 200, body: project(resource, readProjection(c.url)), headers: { ETag: version }, audit };
}

async function assertGroupUnique(tx: Tx, c: ScimCall, selfId: Id | null, d: GroupDraft): Promise<void> {
  const others = selfId ? sql`AND t.id <> ${selfId}` : sql``;
  // A hand's team included: two teams with one name can't be told apart in a person field. Compared as the
  // app draws them, so a look-alike collides too.
  const key = teamNameKey(d.displayName);
  const live = await rows<{ name: string }>(tx, sql`SELECT t.name FROM team t WHERE t.workspace_id = ${ws(c)} AND t.archived_at IS NULL ${others}`);
  if (live.some((t) => teamNameKey(t.name) === key)) throw taken("displayName");
  if (d.externalId && await one(tx, sql`SELECT 1 FROM team t JOIN scim_group sg ON sg.team_id = t.id WHERE ${visibleGroup(ws(c))} ${others} AND sg.external_id = ${d.externalId}`))
    throw taken("externalId");
}

/** One sentence for anything that isn't a member SCIM can see. */
async function assertMembers(tx: Tx, c: ScimCall, ids: Id[]): Promise<void> {
  if (!ids.length) return;
  const ok = ids.every(isUuid) ? new Set((await rows<{ id: Id }>(tx, sql`
    SELECT p.id FROM principal p LEFT JOIN scim_user su ON su.principal_id = p.id
    WHERE ${visibleUser(ws(c))} AND p.id = ANY(ARRAY[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::uuid[])`)).map((r) => r.id)) : new Set<Id>();
  if (ids.some((id) => !ok.has(id))) throw invalidValue("A member must be a user SCIM can see.", "unknown_member");
}

/** Lower-case words joined by _, unique in the workspace (archived teams included). Never changes after. */
async function teamKey(tx: Tx, c: ScimCall, name: string): Promise<string> {
  let base = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50);
  if (!/^[a-z]/.test(base)) base = `team_${base}`.replace(/_+$/, "");
  const used = new Set((await rows<{ key: string }>(tx, sql`SELECT key FROM team WHERE workspace_id = ${ws(c)} AND (key = ${base} OR key LIKE ${`${base}\\_%`})`)).map((r) => r.key));
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}_${n}`)) return `${base}_${n}`;
}

async function addScimMembers(tx: Tx, c: ScimCall, teamId: Id, ids: Id[]): Promise<number> {
  let added = 0;
  for (const id of ids) {
    if (await addTeamMember(tx, c.actor, { teamId, principalId: id }).catch(fromDomain)) {
      await tx.execute(sql`INSERT INTO scim_team_member (team_id, principal_id) VALUES (${teamId}, ${id})`);
      added++;
    }
  }
  return added;
}

export async function createGroup(tx: Tx, c: ScimCall): Promise<ScimReply> {
  await lockMembership(tx, ws(c));
  const d = groupFromResource(c.body);
  await assertGroupUnique(tx, c, null, d);
  await assertMembers(tx, c, d.members);
  const id = await createTeam(tx, c.actor, { key: await teamKey(tx, c, d.displayName), name: d.displayName }).catch(fromDomain);
  await tx.execute(sql`INSERT INTO scim_group (team_id, workspace_id, external_id) VALUES (${id}, ${ws(c)}, ${d.externalId})`);
  const added = await addScimMembers(tx, c, id, d.members);
  const { team, members } = await loadGroup(tx, { ...c, id });
  const { resource, version } = groupResource(groupView(team, members), c.base);
  return {
    status: 201, body: resource, headers: { ETag: version, Location: `${c.base}/Groups/${id}` },
    audit: { action: "group.create", outcome: "ok", targetType: "group", targetId: id, detail: { added } },
  };
}

async function updateGroup(tx: Tx, c: ScimCall, mode: "put" | "patch"): Promise<ScimReply> {
  await lockMembership(tx, ws(c));
  const { team, members } = await loadGroup(tx, c, true);
  checkIfMatch(c, groupResource(groupView(team, members), c.base).version);
  const current: GroupDraft = { displayName: team.name, externalId: team.externalId, members: members.map((m) => m.id) };
  const { draft, ignored } = mode === "put"
    ? { draft: groupFromResource(c.body, current), ignored: [] as string[] }
    : applyGroupOps(current, parsePatch(c.body), team.id);
  await assertGroupUnique(tx, c, team.id, draft);
  const changed: string[] = [];
  if (draft.displayName !== team.name) {
    await renameTeam(tx, c.actor, { teamId: team.id, name: draft.displayName }).catch(fromDomain);
    changed.push("displayName");
  }
  if (draft.externalId !== team.externalId) changed.push("externalId");
  await tx.execute(sql`UPDATE scim_group SET external_id = ${draft.externalId}, updated_at = now() WHERE team_id = ${team.id}`);

  const have = new Map(members.map((m) => [m.id, m]));
  const want = new Set(draft.members);
  const toAdd = draft.members.filter((id) => !have.has(id));
  await assertMembers(tx, c, toAdd);
  const added = await addScimMembers(tx, c, team.id, toAdd);
  let removed = 0;
  const kept: Id[] = [];
  for (const m of members) {
    if (want.has(m.id)) continue;
    if (!m.scim) { kept.push(m.id); continue; } // A hand added them: only a hand removes them
    await removeTeamMember(tx, c.actor, { teamId: team.id, principalId: m.id }).catch(fromDomain);
    removed++;
  }
  if (added || removed) changed.push("members");
  const audit: ScimAudit = {
    action: "group.update", outcome: kept.length ? "kept" : "ok", ...(kept.length ? { reason: "hand_membership" } : {}),
    targetType: "group", targetId: team.id, detail: { changed, added, removed, kept, ignored },
  };
  const after = await loadGroup(tx, c);
  const { resource, version } = groupResource(groupView(after.team, after.members), c.base);
  return mode === "put" ? { status: 200, body: resource, headers: { ETag: version }, audit } : { status: 204, headers: { ETag: version }, audit };
}

export const replaceGroup = (tx: Tx, c: ScimCall) => updateGroup(tx, c, "put");
export const patchGroup = (tx: Tx, c: ScimCall) => updateGroup(tx, c, "patch");

/** Archived (never deleted) and hidden from SCIM. */
export async function deleteGroup(tx: Tx, c: ScimCall): Promise<ScimReply> {
  await lockMembership(tx, ws(c));
  const { team, members } = await loadGroup(tx, c, true);
  checkIfMatch(c, groupResource(groupView(team, members), c.base).version);
  await archiveTeam(tx, c.actor, team.id).catch(fromDomain);
  await tx.execute(sql`UPDATE scim_group SET deleted_at = now(), updated_at = now() WHERE team_id = ${team.id}`);
  return { status: 204, audit: { action: "group.delete", outcome: "ok", targetType: "group", targetId: team.id } };
}
