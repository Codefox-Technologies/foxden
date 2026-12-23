import { sql } from "drizzle-orm";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { notFound } from "@/lib/core/errors";
import type { Channel, Id, PrincipalRow } from "@/lib/core/types";

export type CredentialScope = "read" | "readwrite";

export interface Actor {
  principal: PrincipalRow;
  teamIds: Id[];
  channel: Channel;
  /** ui only: interactive sign-in or re-auth within RECENT_AUTH_MS. */
  recentAuth: boolean;
  credentialId: Id | null;
  scope: CredentialScope;
  /**
   * A client's one write, granted only by `authorizeClientAction` (lib/portal/actions). Never on a staff
   * actor.
   */
  portal?: PortalCommandGrant;
}

/**
 * What a client's domain command may do: one write action on one record of its own account on one board,
 * or (a request) one new record there.
 */
export interface PortalCommandGrant {
  readonly accountId: Id;
  readonly boardId: Id;
  /** The record written; null for a request, which creates one. */
  readonly recordId: Id | null;
  /** The command's write action: a comment (and its files), an exposed file field's upload, a request. */
  readonly write: "comment" | "update" | "create";
  /** For `update`: the only fields it may change, by key (the exposed file field it uploads into). */
  readonly fieldKeys?: readonly string[];
}

export const RECENT_AUTH_MS = 12 * 60 * 60 * 1000;

export function actorFromPrincipal(
  principal: PrincipalRow,
  teamIds: Id[],
  opts: { channel?: Channel; recentAuth?: boolean; credentialId?: Id | null; scope?: CredentialScope } = {},
): Actor {
  return {
    principal, teamIds,
    channel: opts.channel ?? "ui",
    recentAuth: opts.recentAuth ?? false,
    credentialId: opts.credentialId ?? null,
    scope: opts.scope ?? "readwrite",
  };
}

export function systemActor(system: PrincipalRow): Actor {
  if (system.kind !== "automation") throw new Error("systemActor needs the automation principal");
  return actorFromPrincipal(system, [], { channel: "internal" });
}

export const isSystem = (a: Actor) => a.principal.kind === "automation" && a.channel === "internal";

export function principalRowFrom(p: Record<string, unknown>): PrincipalRow {
  return {
    id: p.id as Id, workspaceId: p.workspace_id as Id, kind: p.kind as PrincipalRow["kind"],
    role: (p.role as PrincipalRow["role"]) ?? null, email: (p.email as string | null) ?? null,
    name: p.name as string, capabilities: (p.capabilities as string[]) ?? [],
    deactivatedAt: toDate(p.deactivated_at),
    bundleCapabilities: (p.bundle_capabilities as string[] | null) ?? null,
  };
}

export async function loadPrincipal(tx: Tx, id: Id): Promise<PrincipalRow> {
  const p = await one<Record<string, unknown>>(tx, sql`SELECT * FROM principal WHERE id = ${id}`);
  if (!p) throw notFound("person");
  return principalRowFrom(p);
}

export async function teamIdsOf(tx: Tx, principalId: Id): Promise<Id[]> {
  const r = await rows<{ team_id: Id }>(tx, sql`
    SELECT tm.team_id FROM team_member tm JOIN team t ON t.id = tm.team_id
    WHERE tm.principal_id = ${principalId} AND t.archived_at IS NULL`);
  return r.map((x) => x.team_id);
}

export async function loadActor(tx: Tx, principalId: Id, opts: Parameters<typeof actorFromPrincipal>[2] = {}): Promise<Actor> {
  const p = await loadPrincipal(tx, principalId);
  return actorFromPrincipal(p, await teamIdsOf(tx, p.id), opts);
}

export async function loadSystemPrincipal(tx: Tx, workspaceId: Id): Promise<PrincipalRow> {
  const p = await one<Record<string, unknown>>(tx, sql`
    SELECT * FROM principal WHERE workspace_id = ${workspaceId} AND kind = 'automation' ORDER BY created_at LIMIT 1`);
  if (!p) throw new Error("workspace has no System principal");
  return principalRowFrom(p);
}
