import { nameFromEmail } from "@/lib/principals/by-email";
import { peopleChangeRefusal } from "@codefox/shared/access";
import { peopleAdminUrl } from "@/lib/config/env";
import { sql, type SQL } from "drizzle-orm";
import { centralDirectory, DIRECTORY_COPY, type CentralDirectory } from "@codefox/shared/access/directory.ts";
import { isRowLocked, memberStatus, type Member, type MemberStatus, type Role } from "@codefox/shared/access/membership.ts";
import { decodeCursor, encodeCursor } from "@codefox/shared/list/cursor.ts";
import type { Actor } from "@/lib/access/actor";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { createPrincipal, setPrincipalActive, setPrincipalRole } from "@/lib/principals/commands";

/**
 * Only an admin in the app sees or does any of it; for everyone else the page and every action are
 * not_found (a member can't learn the page exists). Changes need a recent sign-in and hold the last-admin
 * invariants.
 * A deactivation made here is never lifted by SCIM; a reactivation is the admin's act, and SCIM may
 * deactivate the person again. Roles are Sechura's alone.
 */
export type PeopleKind = "member" | "guest";
export const PEOPLE_KINDS: readonly PeopleKind[] = ["member", "guest"];
export const PEOPLE_STATUSES = ["active", "deactivated"] as const;
export const PEOPLE_SOURCES = ["scim", "sechura"] as const;

export interface PeopleQuery {
  q?: string;
  kind?: PeopleKind;
  role?: Role;
  status?: (typeof PEOPLE_STATUSES)[number];
  /** `scim`: people SCIM manages; `sechura`: everyone else. */
  source?: (typeof PEOPLE_SOURCES)[number];
  cursor?: string | null;
  limit?: number;
}

export interface PersonRow {
  id: Id; name: string; email: string; kind: PeopleKind; role: Role | null; status: MemberStatus;
  lastSignedInAt: Date | null; createdAt: Date;
  scim: { managed: boolean; deactivatedByScim: boolean };
  /** The workspace's last active admin: no demote, no deactivate. */
  onlyAdmin: boolean;
  self: boolean;
}

export const PEOPLE_PAGE_SIZE = 50;

const isPeopleAdmin = (a: Actor) => a.channel === "ui" && a.principal.kind === "member" && a.principal.role === "admin" && !a.principal.deactivatedAt;

function gate(actor: Actor, write: boolean): void {
  if (!isPeopleAdmin(actor)) throw notFound("page");
  if (write) requireLocalPeople();
  if (write && !actor.recentAuth) throw new DomainError("reauth_required", "Please sign in again to confirm.");
}

const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export async function listPeople(tx: Tx, actor: Actor, query: PeopleQuery = {}): Promise<{ rows: PersonRow[]; nextCursor: string | null }> {
  gate(actor, false);
  const ws = actor.principal.workspaceId;
  const limit = Math.min(100, Math.max(1, Math.trunc(query.limit ?? PEOPLE_PAGE_SIZE)));
  const cursor = decodeCursor(query.cursor ?? null);
  if (cursor === "invalid" || (cursor && (!cursor.k || !isUuid(cursor.id)))) throw new DomainError("validation", "That page link is out of date. Start from the first page.");

  const managed = sql`(su.principal_id IS NOT NULL AND su.deleted_at IS NULL)`;
  const conds: SQL[] = [sql`p.workspace_id = ${ws}`, sql`p.kind IN ('member', 'guest')`];
  const text = query.q?.trim();
  if (text) conds.push(sql`(p.name ILIKE ${like(text)} OR p.email ILIKE ${like(text)})`);
  if (query.kind) conds.push(sql`p.kind = ${query.kind}`);
  if (query.role) conds.push(sql`p.role = ${query.role}`);
  if (query.status === "active") conds.push(sql`p.deactivated_at IS NULL`);
  if (query.status === "deactivated") conds.push(sql`p.deactivated_at IS NOT NULL`);
  if (query.source === "scim") conds.push(managed);
  if (query.source === "sechura") conds.push(sql`NOT ${managed}`);
  if (cursor) conds.push(sql`(p.created_at, p.id) > (${cursor.k}::timestamptz, ${cursor.id}::uuid)`);

  const r = await rows<Record<string, unknown>>(tx, sql`
    SELECT p.id, p.name, p.email, p.kind, p.role, p.deactivated_at, p.last_signed_in_at, p.created_at,
      to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS k,
      ${managed} AS scim_managed,
      (su.deactivated_at IS NOT NULL AND p.deactivated_at = su.deactivated_at) AS scim_deactivated
    FROM principal p LEFT JOIN scim_user su ON su.principal_id = p.id
    WHERE ${sql.join(conds, sql` AND `)}
    ORDER BY p.created_at, p.id
    LIMIT ${limit + 1}`);
  const page = r.slice(0, limit);

  const admins: Member[] = (await rows<{ id: Id; email: string; deactivated_at: unknown }>(tx, sql`
    SELECT id, email, deactivated_at FROM principal WHERE workspace_id = ${ws} AND kind = 'member' AND role = 'admin'`))
    .map((a) => ({ id: a.id, email: a.email, role: "admin", status: memberStatus({ deactivatedAt: a.deactivated_at as Date | null }) }));

  const out = page.map((x): PersonRow => ({
    id: x.id as Id, name: x.name as string, email: x.email as string, kind: x.kind as PeopleKind,
    role: (x.role as Role | null) ?? null, status: memberStatus({ deactivatedAt: x.deactivated_at as Date | null }),
    lastSignedInAt: toDate(x.last_signed_in_at), createdAt: toDate(x.created_at)!,
    scim: { managed: x.scim_managed === true, deactivatedByScim: x.scim_deactivated === true },
    onlyAdmin: x.role === "admin" && isRowLocked(admins, x.id as Id),
    self: x.id === actor.principal.id,
  }));
  const last = page[page.length - 1];
  return { rows: out, nextCursor: r.length > limit && last ? encodeCursor({ k: last.k as string, id: last.id as Id }) : null };
}

/** A member or a guest of this workspace, or not_found. */
async function person(tx: Tx, actor: Actor, id: Id): Promise<{ kind: PeopleKind }> {
  const p = isUuid(id) ? await one<{ kind: string }>(tx, sql`SELECT kind FROM principal WHERE id = ${id} AND workspace_id = ${actor.principal.workspaceId}`) : undefined;
  if (!p || (p.kind !== "member" && p.kind !== "guest")) throw notFound("person");
  return { kind: p.kind };
}

/**
 * Null unless this workspace signs in through Admin: the invite form then points there instead. The issuer
 * plus Admin's own origin, never an apex.
 */
export function peopleDirectory(raw: Record<string, string | undefined> = process.env): CentralDirectory | null {
  return centralDirectory({ CODEFOX_AUTH_ISSUER: raw.CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN: raw.CODEFOX_AUTH_ORIGIN });
}

/** A guest has no role and sees only boards they are named on. Nothing is emailed. */
export async function invitePerson(tx: Tx, actor: Actor, input: { email: string; name: string; kind: PeopleKind; role: Role }): Promise<{ id: Id }> {
  gate(actor, true);
  const directory = peopleDirectory();
  if (directory) throw new DomainError("validation", DIRECTORY_COPY.refusal(directory));
  if (!PEOPLE_KINDS.includes(input.kind)) throw new DomainError("validation", "A person is a member or a guest.");
  const email = input.email.trim().toLowerCase();
  const p = await createPrincipal(tx, actor, {
    kind: input.kind, name: input.name.trim() || nameFromEmail(email), email,
    ...(input.kind === "member" ? { role: input.role === "admin" ? "admin" : "member" } : {}),
  });
  return { id: p.id };
}

export async function changeRole(tx: Tx, actor: Actor, input: { principalId: Id; role: Role }): Promise<void> {
  gate(actor, true);
  if ((await person(tx, actor, input.principalId)).kind !== "member") throw notFound("person");
  await setPrincipalRole(tx, actor, input);
}

export async function setPersonActive(tx: Tx, actor: Actor, input: { principalId: Id; active: boolean }): Promise<void> {
  gate(actor, true);
  await person(tx, actor, input.principalId);
  await setPrincipalActive(tx, actor, input);
}

export function requireLocalPeople(): void {
  const url = peopleAdminUrl();
  if (url) throw new DomainError("forbidden", peopleChangeRefusal(url));
}
