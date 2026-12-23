import { nameFromEmail } from "./by-email";
import { sql } from "drizzle-orm";
import { FIRST_ADMIN_LOCK_KEY } from "@codefox/shared/auth/first-admin.ts";
import { isSystem, principalRowFrom, type Actor } from "@/lib/access/actor";
import { AGENT_CAPABILITIES, capabilitiesOf } from "@/lib/access/capabilities";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id, PrincipalKind, PrincipalRow, Role } from "@/lib/core/types";
import { canChangeRole, isRole, memberStatus, type Member } from "@codefox/shared/access/membership.ts";
import { isUuid, newId } from "@/lib/ids";
import { loadAccessScope } from "@/lib/access/boards";
import { automationsUsingTeams } from "@/lib/teams/references";
import { teamNameKey } from "@/lib/teams/name";
import { one, rows, type Tx } from "@/lib/db/tx";
import { recordSecurityEvent } from "@/lib/audit/security";

const KEY_RE = /^[a-z][a-z0-9_]{0,62}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const invalid = (m: string) => new DomainError("validation", m);

/**
 * An admin, the System actor, or the directory (SCIM's `directory.sync`), which reaches MEMBER principals
 * only and never sets a role.
 */
function membersAuthority(actor: Actor): "admin" | "directory" {
  if (isSystem(actor)) return "admin";
  const caps = capabilitiesOf(actor);
  if (caps.has("members.manage")) return "admin";
  if (caps.has("directory.sync")) return "directory";
  throw new DomainError("forbidden", "You don't have permission to do that.");
}

/**
 * So the last-admin check and the write it guards can't interleave with another. An advisory lock: a row
 * lock would deadlock two admins deactivating each other. Taken before any row lock.
 */
export async function lockMembership(tx: Tx, workspaceId: Id): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sechura_membership:${workspaceId}`}, 0))`);
}

/**
 * Idempotent on the admin's email. Takes the suite's first-admin advisory lock first, so the operator's
 * script and a first sign-in as SEED_OWNER_EMAIL can never make two workspaces.
 */
export async function provisionWorkspace(
  tx: Tx,
  input: { name: string; timezone?: string; admin: { email: string; name: string } },
): Promise<{ workspaceId: Id; adminId: Id; systemId: Id }> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${FIRST_ADMIN_LOCK_KEY})`);
  const existing = await one<{ id: Id }>(tx, sql`SELECT id FROM workspace ORDER BY created_at LIMIT 1`);
  if (existing) {
    const admin = await one<{ id: Id }>(tx, sql`SELECT id FROM principal WHERE workspace_id = ${existing.id} AND email = ${input.admin.email.toLowerCase()} AND kind <> 'client'`);
    const system = await one<{ id: Id }>(tx, sql`SELECT id FROM principal WHERE workspace_id = ${existing.id} AND kind = 'automation' ORDER BY created_at LIMIT 1`);
    if (!admin || !system) throw invalid("This install already has a workspace; add people from inside it.");
    return { workspaceId: existing.id, adminId: admin.id, systemId: system.id };
  }
  const email = input.admin.email.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw invalid("The admin needs a valid email address.");
  const workspaceId = newId();
  const systemId = newId();
  const adminId = newId();
  await tx.execute(sql`INSERT INTO workspace (id, name, timezone) VALUES (${workspaceId}, ${input.name.trim()}, ${input.timezone ?? "Europe/London"})`);
  await tx.execute(sql`INSERT INTO principal (id, workspace_id, kind, name) VALUES (${systemId}, ${workspaceId}, 'automation', 'System')`);
  await tx.execute(sql`INSERT INTO principal (id, workspace_id, kind, role, email, name) VALUES (${adminId}, ${workspaceId}, 'member', 'admin', ${email}, ${input.admin.name.trim() || nameFromEmail(email)})`);
  await recordSecurityEvent(tx, { kind: "principal.created", channel: "operator", workspaceId, subjectId: adminId, detail: { kind: "member", role: "admin", firstAdmin: true } });
  return { workspaceId, adminId, systemId };
}

/** Needs members.manage (admins, from the app) or the System actor. */
export async function createPrincipal(
  tx: Tx, actor: Actor,
  input: { kind: Exclude<PrincipalKind, "automation" | "client">; name: string; email?: string; role?: Role; key?: string; capabilities?: string[] },
): Promise<PrincipalRow> {
  const by = membersAuthority(actor);
  if (by === "directory" && (input.kind !== "member" || (input.role ?? "member") !== "member"))
    throw new DomainError("forbidden", "The directory adds members, never guests, agents or admins.");
  const name = input.name?.trim();
  if (!name) throw invalid("A name is required.");
  const email = input.email?.trim().toLowerCase() ?? null;
  if (input.kind !== "agent" && (!email || !EMAIL_RE.test(email))) throw invalid("A valid email address is required.");
  if (input.kind === "agent" && (!input.key || !KEY_RE.test(input.key))) throw invalid("An agent needs a key.");
  // An agent is clamped to member level; an admin's capabilities are never granted to one.
  if (input.kind === "agent") assertAgentCapabilities(input.capabilities ?? []);
  const role = input.kind === "member" ? (input.role ?? "member") : null;
  // A client contact may hold the same address.
  if (email && (await one(tx, sql`SELECT 1 FROM principal WHERE workspace_id = ${actor.principal.workspaceId} AND email = ${email} AND kind <> 'client'`)))
    throw invalid("Someone with that email address already exists.");
  const row = await one<Record<string, unknown>>(tx, sql`
    INSERT INTO principal (id, workspace_id, kind, role, email, name, key, capabilities)
    VALUES (${newId()}, ${actor.principal.workspaceId}, ${input.kind}, ${role}, ${email}, ${name},
            ${input.kind === "agent" ? input.key! : null},
            ARRAY[${sql.join((input.capabilities ?? []).map((c) => sql`${c}`), sql`, `)}]::text[])
    RETURNING *`);
  const p = principalRowFrom(row!);
  await recordSecurityEvent(tx, { kind: "principal.created", actor, subjectId: p.id, detail: {
    kind: p.kind, role: p.role, ...(p.kind === "agent" ? { capabilities: p.capabilities.join(", ") } : {}) } });
  return p;
}

/** Member-level capabilities only. */
export function assertAgentCapabilities(caps: unknown): asserts caps is string[] {
  if (!Array.isArray(caps) || caps.some((c) => typeof c !== "string")) throw invalid("Capabilities are a list.");
  const bad = caps.filter((c) => !(AGENT_CAPABILITIES as readonly string[]).includes(c));
  if (bad.length) throw new DomainError("validation", `An agent can't hold ${bad.join(", ")}: agents are member-level only.`, { reason: "agent_member_only" });
}

export async function setPrincipalActive(tx: Tx, actor: Actor, input: { principalId: Id; active: boolean }): Promise<void> {
  const by = membersAuthority(actor);
  await lockMembership(tx, actor.principal.workspaceId);
  const p = await one<{ role: string | null; kind: string; active: boolean }>(tx, sql`
    SELECT role, kind, deactivated_at IS NULL AS active FROM principal WHERE id = ${input.principalId} AND workspace_id = ${actor.principal.workspaceId}`);
  if (!p || (by === "directory" && p.kind !== "member")) throw notFound("person");
  if (!input.active && p.role === "admin") {
    const admins = await rows(tx, sql`SELECT 1 FROM principal WHERE workspace_id = ${actor.principal.workspaceId} AND role = 'admin' AND deactivated_at IS NULL AND id <> ${input.principalId}`);
    if (!admins.length) throw new DomainError("validation", "You can't deactivate the last admin.", { reason: "last_admin" });
  }
  await tx.execute(sql`UPDATE principal SET deactivated_at = ${input.active ? null : sql`now()`} WHERE id = ${input.principalId}`);
  if (p.active !== input.active)
    await recordSecurityEvent(tx, { kind: input.active ? "principal.reactivated" : "principal.deactivated", actor, subjectId: input.principalId });
  // A deactivated principal's sessions end with it.
  if (!input.active) {
    const ended = await rows(tx, sql`DELETE FROM session WHERE principal_id = ${input.principalId} RETURNING 1`);
    if (ended.length) await recordSecurityEvent(tx, { kind: "session.revoked", actor, subjectId: input.principalId, detail: { sessions: ended.length, reason: "deactivated" } });
  }
}

/**
 * By an admin, or the directory for a member. The email is the sign-in address: one person per address,
 * lower-cased, across staff principals.
 */
export async function updatePrincipalProfile(tx: Tx, actor: Actor, input: { principalId: Id; name?: string; email?: string }): Promise<void> {
  const by = membersAuthority(actor);
  const p = await one<{ kind: string; email: string | null }>(tx, sql`
    SELECT kind, email FROM principal WHERE id = ${input.principalId} AND workspace_id = ${actor.principal.workspaceId} FOR NO KEY UPDATE`);
  if (!p || (by === "directory" && p.kind !== "member") || p.kind === "automation") throw notFound("person");
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw invalid("A name is required.");
    await tx.execute(sql`UPDATE principal SET name = ${name} WHERE id = ${input.principalId}`);
  }
  if (input.email !== undefined) {
    const email = input.email.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) throw invalid("A valid email address is required.");
    if (email === p.email) return;
    // A client contact may share the address, and the schema decides whether it can here.
    if (await one(tx, sql`SELECT 1 FROM principal WHERE workspace_id = ${actor.principal.workspaceId} AND email = ${email} AND kind <> 'client' AND id <> ${input.principalId}`))
      throw new DomainError("unique_violation", "Someone with that email address already exists.");
    await tx.execute(sql`UPDATE principal SET email = ${email} WHERE id = ${input.principalId}`);
  }
}

/**
 * An admin's act, never the directory's, and only for a member. Decided by the shared `canChangeRole`
 * under the membership lock: the last active admin is never demoted; self-demotion is otherwise allowed.
 */
export async function setPrincipalRole(tx: Tx, actor: Actor, input: { principalId: Id; role: Role }): Promise<void> {
  if (membersAuthority(actor) === "directory") throw new DomainError("forbidden", "SCIM never sets a role.");
  if (!isRole(input.role)) throw invalid("A role is admin or member.");
  const ws = actor.principal.workspaceId;
  await lockMembership(tx, ws);
  const target = await one<{ kind: string; role: Role | null }>(tx, sql`SELECT kind, role FROM principal WHERE id = ${input.principalId} AND workspace_id = ${ws} FOR NO KEY UPDATE`);
  if (!target || target.kind !== "member") throw notFound("person");
  const snapshot = await rows<{ id: Id; email: string; role: Role; deactivated_at: unknown }>(tx, sql`
    SELECT id, email, role, deactivated_at FROM principal
    WHERE workspace_id = ${ws} AND kind = 'member' AND (role = 'admin' OR id = ${input.principalId})`);
  const members: Member[] = snapshot.map((m) => ({ id: m.id, email: m.email, role: m.role, status: memberStatus({ deactivatedAt: m.deactivated_at as Date | null }) }));
  const verdict = canChangeRole(members, input.principalId, input.role);
  if (verdict.reason === "no-op") return;
  if (verdict.reason === "last-admin") throw new DomainError("validation", "You can't demote the last admin.", { reason: "last_admin" });
  if (!verdict.allowed) throw notFound("person");
  await tx.execute(sql`UPDATE principal SET role = ${input.role} WHERE id = ${input.principalId}`);
  await recordSecurityEvent(tx, { kind: "principal.role_changed", actor, subjectId: input.principalId, detail: { from: target.role, to: input.role } });
}

/**
 * Admin's word alone (lib/people/from-admin.ts), so only the System actor. `null`: a guest, whose old
 * sessions end. Boards they own or are named on stay theirs. Never the last active admin.
 */
export async function setPrincipalKind(tx: Tx, actor: Actor, input: { principalId: Id; to: Role | "guest" }): Promise<void> {
  if (!isSystem(actor)) throw new DomainError("forbidden", "You don't have permission to do that.");
  const ws = actor.principal.workspaceId;
  await lockMembership(tx, ws);
  const p = await one<{ kind: string; role: Role | null }>(tx, sql`SELECT kind, role FROM principal WHERE id = ${input.principalId} AND workspace_id = ${ws} FOR NO KEY UPDATE`);
  const kind = input.to === "guest" ? "guest" : "member";
  if (!p || (p.kind !== "member" && p.kind !== "guest")) throw notFound("person");
  if (p.kind === kind) return;
  if (p.role === "admin" && !(await one(tx, sql`
    SELECT 1 FROM principal WHERE workspace_id = ${ws} AND role = 'admin' AND deactivated_at IS NULL AND id <> ${input.principalId}`)))
    throw new DomainError("validation", "You can't make the last admin a guest.", { reason: "last_admin" });
  await tx.execute(sql`UPDATE principal SET kind = ${kind}, role = ${input.to === "guest" ? null : input.to} WHERE id = ${input.principalId}`);
  await recordSecurityEvent(tx, { kind: "principal.role_changed", actor, subjectId: input.principalId, detail: { from: p.role ?? "guest", to: input.to } });
  if (kind !== "guest") return;
  const ended = await rows(tx, sql`DELETE FROM session WHERE principal_id = ${input.principalId} RETURNING 1`);
  if (ended.length) await recordSecurityEvent(tx, { kind: "session.revoked", actor, subjectId: input.principalId, detail: { sessions: ended.length, reason: "made_guest" } });
}

// Teams are changed under `membersAuthority`: an admin, the System actor, or the directory for members
// only.

const TEAM_NAME_MAX = 200;
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
function teamName(raw: string): string {
  const name = (raw ?? "").trim();
  if (!name) throw invalid("A team needs a name.");
  if (INVISIBLE.test(name)) throw invalid("A team name can't contain invisible or control characters.");
  if (name.length > TEAM_NAME_MAX) throw invalid(`A team's name is at most ${TEAM_NAME_MAX} characters.`);
  return name.replace(/\s+/g, " "); // White space as the app draws it (one space), as SCIM's displayName
}

/**
 * Compared by `teamNameKey`, as SCIM does: two teams with one name can't be told apart in a person field.
 * Archived teams don't count, so restoring one needs its name back.
 */
async function assertTeamNameFree(tx: Tx, workspaceId: Id, name: string, selfId: Id | null): Promise<void> {
  const key = teamNameKey(name);
  const live = await rows<{ name: string }>(tx, sql`
    SELECT name FROM team WHERE workspace_id = ${workspaceId} AND archived_at IS NULL ${selfId ? sql`AND id <> ${selfId}` : sql``}`);
  if (live.some((t) => teamNameKey(t.name) === key))
    throw new DomainError("validation", `There's already a team called ${name}. Choose another name, or archive that team first.`, { reason: "team_name_taken" });
}

type TeamAction = "created" | "renamed" | "archived" | "restored" | "member_added" | "member_removed";
/** In the command's transaction. */
async function teamEvent(tx: Tx, actor: Actor, teamId: Id, action: TeamAction, extra: { principalId?: Id; detail?: Record<string, string> } = {}): Promise<void> {
  await tx.execute(sql`
    INSERT INTO team_event (id, workspace_id, team_id, actor_id, channel, action, principal_id, detail)
    VALUES (${newId()}, ${actor.principal.workspaceId}, ${teamId}, ${actor.principal.id}, ${actor.channel}, ${action},
            ${extra.principalId ?? null}, ${JSON.stringify(extra.detail ?? {})}::jsonb)`);
}

/**
 * `archived` (a workspace archive's restore): its members don't count as in it, and its name needn't be
 * free.
 */
export async function createTeam(tx: Tx, actor: Actor, input: { key: string; name: string; memberIds?: Id[]; archived?: boolean }): Promise<Id> {
  membersAuthority(actor);
  if (!KEY_RE.test(input.key)) throw invalid("A team key uses a–z, 0–9 and _.");
  const name = teamName(input.name);
  if (!input.archived) await assertTeamNameFree(tx, actor.principal.workspaceId, name, null);
  if (await one(tx, sql`SELECT 1 FROM team WHERE workspace_id = ${actor.principal.workspaceId} AND key = ${input.key}`))
    throw new DomainError("validation", `There's already a team with the key "${input.key}" (keys are never reused, archived teams included).`, { reason: "team_key_taken" });
  const id = newId();
  await tx.execute(sql`INSERT INTO team (id, workspace_id, key, name) VALUES (${id}, ${actor.principal.workspaceId}, ${input.key}, ${name})`);
  await teamEvent(tx, actor, id, "created", { detail: { name } });
  for (const m of input.memberIds ?? []) {
    await tx.execute(sql`INSERT INTO team_member (team_id, principal_id) VALUES (${id}, ${m})`);
    await teamEvent(tx, actor, id, "member_added", { principalId: m });
  }
  if (input.archived) {
    await tx.execute(sql`UPDATE team SET archived_at = now() WHERE id = ${id}`);
    await teamEvent(tx, actor, id, "archived");
  }
  return id;
}

async function teamRow(tx: Tx, actor: Actor, teamId: Id): Promise<{ id: Id; key: string; name: string; archived: boolean }> {
  const t = isUuid(teamId) ? await one<{ id: Id; key: string; name: string; archived_at: unknown }>(tx, sql`
    SELECT id, key, name, archived_at FROM team WHERE id = ${teamId} AND workspace_id = ${actor.principal.workspaceId} FOR NO KEY UPDATE`) : undefined;
  if (!t) throw notFound("team");
  return { id: t.id, key: t.key, name: t.name, archived: t.archived_at !== null };
}

export async function renameTeam(tx: Tx, actor: Actor, input: { teamId: Id; name: string }): Promise<void> {
  membersAuthority(actor);
  const name = teamName(input.name);
  const t = await teamRow(tx, actor, input.teamId);
  if (t.name === name) return;
  if (!t.archived) await assertTeamNameFree(tx, actor.principal.workspaceId, name, t.id);
  await tx.execute(sql`UPDATE team SET name = ${name} WHERE id = ${input.teamId}`);
  await teamEvent(tx, actor, t.id, "renamed", { detail: { from: t.name, to: name } });
}

/**
 * Never deleted, so history and the automations that name it still resolve. An automation that assigns or
 * notifies it then reaches nobody, so when a live one names it only an admin may archive it, having seen
 * which (`acknowledge`): otherwise `team_in_use` lists them.
 */
export async function archiveTeam(tx: Tx, actor: Actor, teamId: Id, opts: { acknowledge?: boolean } = {}): Promise<void> {
  membersAuthority(actor);
  const t = await teamRow(tx, actor, teamId);
  if (t.archived) return;
  // The automations an admin can see are named, the rest counted; anyone else is refused without a name.
  const admin = actor.principal.kind === "member" && actor.principal.role === "admin";
  const boards = admin ? [...(await loadAccessScope(tx, actor)).grants.keys()] : [];
  const uses = (await automationsUsingTeams(tx, actor.principal.workspaceId, [t], boards)).get(t.id)!;
  const count = uses.named.length + uses.unseen;
  if (count) {
    if (!admin) throw new DomainError("forbidden", `Only a manager can archive ${t.name}: automations use it.`, { reason: "team_in_use" });
    const names = [
      ...uses.named.map((u) => `"${u.name}"`),
      ...(uses.unseen ? [`${uses.unseen} on ${uses.unseen === 1 ? "a board" : "boards"} you can't see`] : []),
    ].join(", ");
    if (!opts.acknowledge)
      throw new DomainError("validation", `${count === 1 ? "An automation uses" : `${count} automations use`} ${t.name}: ${names}. Archived, it gets no more work or notices from them.`,
        { reason: "team_in_use", automations: uses.named, unseenAutomations: uses.unseen });
  }
  await tx.execute(sql`UPDATE team SET archived_at = now() WHERE id = ${teamId}`);
  await teamEvent(tx, actor, t.id, "archived");
}

export async function restoreTeam(tx: Tx, actor: Actor, teamId: Id): Promise<void> {
  membersAuthority(actor);
  const t = await teamRow(tx, actor, teamId);
  if (!t.archived) return;
  await assertTeamNameFree(tx, actor.principal.workspaceId, t.name, t.id);
  await tx.execute(sql`UPDATE team SET archived_at = NULL WHERE id = ${teamId}`);
  await teamEvent(tx, actor, t.id, "restored");
}

/**
 * Idempotent (true when a row was added). Never an automation's or a client's principal; SCIM adds members
 * only.
 */
export async function addTeamMember(tx: Tx, actor: Actor, input: { teamId: Id; principalId: Id }): Promise<boolean> {
  const by = membersAuthority(actor);
  const t = await teamRow(tx, actor, input.teamId);
  const p = isUuid(input.principalId) ? await one<{ kind: string }>(tx, sql`
    SELECT kind FROM principal WHERE id = ${input.principalId} AND workspace_id = ${actor.principal.workspaceId}`) : undefined;
  if (!p || p.kind === "automation" || p.kind === "client" || (by === "directory" && p.kind !== "member")) throw notFound("person");
  const r = await rows(tx, sql`
    INSERT INTO team_member (team_id, principal_id) VALUES (${t.id}, ${input.principalId}) ON CONFLICT DO NOTHING RETURNING team_id`);
  if (r.length) await teamEvent(tx, actor, t.id, "member_added", { principalId: input.principalId });
  return r.length > 0;
}

export async function removeTeamMember(tx: Tx, actor: Actor, input: { teamId: Id; principalId: Id }): Promise<boolean> {
  membersAuthority(actor);
  const t = await teamRow(tx, actor, input.teamId);
  if (!isUuid(input.principalId)) throw notFound("person");
  const r = await rows(tx, sql`DELETE FROM team_member WHERE team_id = ${t.id} AND principal_id = ${input.principalId} RETURNING team_id`);
  if (r.length) await teamEvent(tx, actor, t.id, "member_removed", { principalId: input.principalId });
  return r.length > 0;
}
