import { sql, type SQL } from "drizzle-orm";
import { oncePerSnapshot, rows, type Tx } from "@/lib/db/tx";
import { boardRowFrom } from "@/lib/core/defs";
import type { BoardRow, EditPreset, Id } from "@/lib/core/types";
import { isSystem, type Actor, type PortalCommandGrant } from "./actor";
import { capabilitiesOf } from "./capabilities";
import { audienceRules, liveRules, loadScopeRules, NO_RULES, type AudienceMember, type ScopeRules } from "./rules/load";

/**
 * What a principal holds on a board:
 * owner: edit_all
 * board member: that member's preset
 * org board: the board's preset, for org MEMBERS only
 * admins board: the board's preset, for admins only
 * private board: nothing beyond owner and members (admins included)
 * Guests and agents never get org/admins visibility; they need ownership or a named membership.
 * A read-scoped credential, or a missing records.write, keeps read but loses the preset.
 * An archived board is read-only.
 */
export interface BoardGrant {
  read: boolean;
  preset: EditPreset | null;
  /** `audience`: only in an automation's computed-read scope, never a record grant. */
  via: "system" | "owner" | "member" | "org" | "admins" | "audience" | "public" | "portal" | null;
}

export const NO_GRANT: BoardGrant = { read: false, preset: null, via: null };

export function boardGrant(actor: Actor, board: BoardRow, memberPreset: EditPreset | null): BoardGrant {
  const caps = capabilitiesOf(actor);
  if (!caps.has("records.read")) return NO_GRANT;
  const p = actor.principal;
  let g: BoardGrant = NO_GRANT;
  if (isSystem(actor)) g = { read: true, preset: "edit_all", via: "system" };
  // An automation's service principal holds exactly the boards it was granted at publish (automation_grant).
  else if (p.kind === "automation") g = actor.channel === "automation" && memberPreset ? { read: true, preset: memberPreset, via: "member" } : NO_GRANT;
  else if (p.kind === "client" || p.kind === "public") g = NO_GRANT; // a public reader's one grant comes from its link (lib/public/scope.ts)
  else if (board.ownerId === p.id) g = { read: true, preset: "edit_all", via: "owner" };
  else if (memberPreset) g = { read: true, preset: memberPreset, via: "member" };
  else if (p.kind === "member" && board.visibility === "org") g = { read: true, preset: board.editPreset, via: "org" };
  else if (p.kind === "member" && board.visibility === "admins" && p.role === "admin") g = { read: true, preset: board.editPreset, via: "admins" };
  if (!g.read) return NO_GRANT;
  if (!caps.has("records.write") || board.archivedAt) return { ...g, preset: null };
  return g;
}

/**
 * The yes/no decision (`canReadRecord`) and the SQL predicate (`recordReadPredicate`) both derive from
 * this one object, so they cannot disagree about which boards are readable.
 */
export interface AccessScope {
  actor: Actor;
  boards: Map<Id, BoardRow>;
  grants: Map<Id, BoardGrant>; // readable boards only
  /**
   * The scope computed values are judged under, when it differs from this one: an automation reads them only
   * through its SCOPE boards' audience. A source board counts when everyone who can read a scope board can
   * read it too, whether or not the automation holds a grant on it; a board it holds only as a write target
   * still hides. Absent: this scope. Read it through `computedReadScope`.
   */
  computed?: AccessScope;
  /**
   * Records this principal is a REQUESTED approver on, for an OPEN approval's CURRENT generation, with their
   * object type. Read from the approval rows, so closing the approval or starting a new generation revokes
   * it.
   */
  approvalRecords: Map<Id, Id>;
  /** Set only for a public link's reader, by `loadPublicScope`: the one view it may read. */
  public?: PublicViewScope;
  portal?: PortalCommandGrant;
  /**
   * The record and field rules that cover this reader. An automation's `computed` scope carries its
   * audience's; a public reader, its confirmer's.
   */
  rules: ScopeRules;
}

export interface PublicViewScope {
  linkId: Id;
  viewId: Id;
  boardId: Id;
  objectTypeId: Id;
  /** The view's saved filter over `<alias>` (true when it has none). Plain own-record operands only. */
  filter: (alias: string) => SQL;
  fieldIds: ReadonlySet<Id>;
  /**
   * Fields a shown computed value may be derived from: the shown fields, plus the type's own link fields
   * (the records at their far end are still checked one by one).
   */
  sourceFieldIds: ReadonlySet<Id>;
  /** Whether the view shows the title column (search and display follow it). */
  titleShown: boolean;
}

export const computedReadScope = (scope: AccessScope): AccessScope => scope.computed ?? scope;

export function loadAccessScope(tx: Tx, actor: Actor): Promise<AccessScope> {
  // Once per read snapshot and actor: a board page asks for it about a dozen times.
  return oncePerSnapshot(tx, loadAccessScope, actor, () => buildAccessScope(tx, actor));
}

async function buildAccessScope(tx: Tx, actor: Actor): Promise<AccessScope> {
  if (actor.principal.kind === "public") return (await import("@/lib/public/scope")).loadPublicScope(tx, actor);
  // A client never reaches the staff path.
  if (actor.principal.kind === "client") return (await import("./portal")).loadPortalCommandScope(tx, actor);
  // Independent reads, pipelined in one round trip.
  const [boardRows, approvalRecords, rules] = await Promise.all([
    rows<Record<string, unknown>>(tx, sql`
      SELECT b.*, COALESCE(bm.preset, ag.preset) AS member_preset, ag.scope AS automation_scope
      FROM board b
      LEFT JOIN board_member bm ON bm.board_id = b.id AND bm.principal_id = ${actor.principal.id}
      LEFT JOIN automation_grant ag ON ag.board_id = b.id AND ag.principal_id = ${actor.principal.id}
      WHERE b.workspace_id = ${actor.principal.workspaceId}`),
    loadApprovalRecords(tx, actor),
    loadScopeRules(tx, actor),
  ]);
  const boards = new Map<Id, BoardRow>();
  const grants = new Map<Id, BoardGrant>();
  const scopeBoards = new Set<Id>();
  for (const r of boardRows) {
    const b = boardRowFrom(r);
    boards.set(b.id, b);
    const g = boardGrant(actor, b, (r.member_preset as EditPreset | null) ?? null);
    if (g.read) grants.set(b.id, g);
    if (r.automation_scope === true) scopeBoards.add(b.id);
  }
  const scope: AccessScope = { actor, boards, grants, approvalRecords, rules };
  if (actor.principal.kind === "automation" && actor.channel === "automation") {
    const computed = new Map([...grants].filter(([id]) => scopeBoards.has(id)));
    const audience: BoardGrant = { read: true, preset: null, via: "audience" };
    for (const id of await audienceSupersetBoards(tx, actor.principal.workspaceId, [...computed.keys()])) if (!computed.has(id)) computed.set(id, audience);
    // That audience's rules too: what a rule hides from, or narrows for, any of them isn't read by the
    // audience.
    let rules = NO_RULES;
    const all = await liveRules(tx, actor.principal.workspaceId);
    if (all.length) {
      const a = await audienceRules(tx, all, await scopeAudience(tx, actor.principal.workspaceId, [...scopeBoards]));
      for (const id of [...computed.keys()]) if (a.restrictedBoards(id, boards.get(id)!.objectTypeId)) computed.delete(id);
      if (a.hidden.size || a.fingerprint) rules = { ...NO_RULES, hidden: a.hidden, fingerprint: a.fingerprint };
    }
    const same = computed.size === grants.size && [...computed.keys()].every((id) => grants.has(id));
    if (!same || rules !== NO_RULES) scope.computed = { actor, boards, grants: computed, approvalRecords: scope.approvalRecords, rules };
  }
  return scope;
}

async function scopeAudience(tx: Tx, ws: Id, scopeIds: Id[]): Promise<AudienceMember[]> {
  if (!scopeIds.length) return [];
  const scopeArr = sql`ARRAY[${sql.join(scopeIds.map((id) => sql`${id}`), sql`, `)}]::uuid[]`;
  const r = await rows<{ id: Id; kind: AudienceMember["kind"]; role: AudienceMember["role"]; bundles: Id[] }>(tx, sql`
    SELECT p.id, p.kind, p.role,
      COALESCE((SELECT array_agg(m.bundle_id) FROM role_bundle_member m JOIN role_bundle rb ON rb.id = m.bundle_id
                WHERE m.principal_id = p.id AND rb.archived_at IS NULL), '{}') AS bundles
    FROM principal p
    WHERE p.workspace_id = ${ws} AND p.deactivated_at IS NULL AND p.kind IN ('member', 'guest', 'agent')
      AND EXISTS (SELECT 1 FROM board s WHERE s.id = ANY(${scopeArr}) AND s.workspace_id = ${ws}
        AND (s.owner_id = p.id
          OR (p.kind = 'member' AND (s.visibility = 'org' OR (s.visibility = 'admins' AND p.role = 'admin')))
          OR EXISTS (SELECT 1 FROM board_member bm WHERE bm.board_id = s.id AND bm.principal_id = p.id)))`);
  return r.map((x) => ({ id: x.id, kind: x.kind, role: x.role, bundleIds: x.bundles }));
}

/**
 * The boards readable by EVERYONE who can read at least one of `scopeIds`. The predicate must mirror
 * `boardGrant`.
 * Capabilities are ignored on both sides, which can only make the check stricter.
 * No readers of the scope at all: nothing extra (never a vacuous superset).
 */
async function audienceSupersetBoards(tx: Tx, ws: Id, scopeIds: Id[]): Promise<Id[]> {
  if (!scopeIds.length) return [];
  const reads = (b: string) => sql`(${sql.raw(b)}.owner_id = p.id
      OR (p.kind = 'member' AND (${sql.raw(b)}.visibility = 'org' OR (${sql.raw(b)}.visibility = 'admins' AND p.role = 'admin')))
      OR EXISTS (SELECT 1 FROM board_member m WHERE m.board_id = ${sql.raw(b)}.id AND m.principal_id = p.id))`;
  const scopeArr = sql`ARRAY[${sql.join(scopeIds.map((id) => sql`${id}`), sql`, `)}]::uuid[]`;
  const r = await rows<{ id: Id }>(tx, sql`
    WITH aud AS (
      SELECT p.id, p.kind, p.role FROM principal p
      WHERE p.workspace_id = ${ws} AND p.deactivated_at IS NULL AND p.kind IN ('member', 'guest', 'agent')
        AND EXISTS (SELECT 1 FROM board s WHERE s.id = ANY(${scopeArr}) AND s.workspace_id = ${ws} AND ${reads("s")}))
    SELECT b.id FROM board b
    WHERE b.workspace_id = ${ws} AND EXISTS (SELECT 1 FROM aud)
      AND NOT EXISTS (SELECT 1 FROM aud p WHERE NOT ${reads("b")})`);
  return r.map((x) => x.id);
}

async function loadApprovalRecords(tx: Tx, actor: Actor): Promise<Map<Id, Id>> {
  const k = actor.principal.kind;
  if (k !== "member" && k !== "guest" && k !== "agent") return new Map();
  const r = await rows<{ record_id: Id; object_type_id: Id }>(tx, sql`
    SELECT DISTINCT a.record_id, a.object_type_id
    FROM approval_assignment s
    JOIN approval a ON a.id = s.approval_id AND a.generation = s.generation
    WHERE s.principal_id = ${actor.principal.id} AND s.requested_at IS NOT NULL
      AND a.state = 'open' AND a.workspace_id = ${actor.principal.workspaceId}`);
  return new Map(r.map((x) => [x.record_id, x.object_type_id]));
}

export const grantOn = (scope: AccessScope, boardId: Id): BoardGrant => scope.grants.get(boardId) ?? NO_GRANT;

/** Undefined when the actor can't read it, like a missing board: no existence leak. */
export function readableBoardByKey(scope: AccessScope, key: string): BoardRow | undefined {
  for (const b of scope.boards.values()) if (b.key === key && scope.grants.has(b.id)) return b;
  return undefined;
}
