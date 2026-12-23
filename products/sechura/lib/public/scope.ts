import { sql } from "drizzle-orm";
import { actorFromPrincipal, loadActor, principalRowFrom, type Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope, type BoardGrant } from "@/lib/access/boards";
import { rulesFor, rulesSql } from "@/lib/access/rules/decide";
import { NO_RULES } from "@/lib/access/rules/load";
import { boardRowFrom, loadTypeDefs } from "@/lib/core/defs";
import type { Condition } from "@/lib/core/query/ast";
import { compileCondition } from "@/lib/core/query/compile";
import { compileContextFor } from "@/lib/core/query/list";
import type { BoardRow, Id, PrincipalRow } from "@/lib/core/types";
import type { ViewDefinition, ViewKind } from "@/lib/core/views/types";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { definitionProblem, maySharePublicly, publicColumns } from "./policy";

/**
 * The public reader's access scope, so every read runs through the SAME seams as everyone else's: one
 * read-only grant on the view's board; `public.filter`, the view's SAVED filter ANDed in, which a computed
 * value's sources must match too; `public.fieldIds`, the view's visible fields.
 * The link is re-read once per transaction, so revoking, expiry, the workspace switch, a changed view or a
 * sharer who lost the right all take effect on the next request, with a scope of NO grants (fail closed).
 */

export interface LinkRow {
  id: Id; workspace_id: Id; board_id: Id; view_id: Id; created_by: Id; confirmed_by: Id;
  created_at: unknown; expires_at: unknown; revoked_at: unknown;
  password_hash: string | null; password_version: number; failed_attempts: number; locked_until: unknown;
  allow_search: boolean; allow_csv: boolean; embed_any: boolean; embed_origins: string[]; definition_hash: string; token_box: string;
  view_kind: ViewKind; view_key: string; view_name: string; definition: ViewDefinition; view_personal: boolean; view_archived: unknown;
  current_hash: string; enabled: boolean;
}

/** In SQL: jsonb's text form is canonical. */
export const definitionHashSql = (alias: string) => sql`encode(sha256(convert_to(${sql.identifier(alias)}.definition::text, 'UTF8')), 'hex')`;

export async function loadLinkRow(tx: Tx, where: { id: Id } | { tokenHash: Buffer }): Promise<LinkRow | null> {
  const cond = "id" in where ? sql`l.id = ${where.id}::uuid` : sql`l.token_hash = ${where.tokenHash}`;
  return (await one<LinkRow>(tx, sql`
    SELECT l.*, v.kind AS view_kind, v.key AS view_key, v.name AS view_name, v.definition, (v.owner_id IS NOT NULL) AS view_personal,
           v.archived_at AS view_archived, ${definitionHashSql("v")} AS current_hash, w.public_links_enabled AS enabled
    FROM public_link l JOIN board_view v ON v.id = l.view_id JOIN workspace w ON w.id = l.workspace_id
    WHERE ${cond}`)) ?? null;
}

export type LinkState = "live" | "revoked" | "expired" | "disabled" | "view_gone" | "paused" | "no_authority" | "unshowable";

/** For the sharer's dialog and the log; the reason is never shown to a visitor. */
export async function linkState(tx: Tx, link: LinkRow, now = new Date()): Promise<{ state: LinkState; board: BoardRow | null }> {
  if (link.revoked_at) return { state: "revoked", board: null };
  const exp = toDate(link.expires_at);
  if (exp && exp <= now) return { state: "expired", board: null };
  if (!link.enabled) return { state: "disabled", board: null };
  const b = await one<Record<string, unknown>>(tx, sql`SELECT * FROM board WHERE id = ${link.board_id}`);
  const board = b ? boardRowFrom(b) : null;
  if (!board || board.archivedAt || link.view_archived || link.view_personal) return { state: "view_gone", board };
  // Whoever last vouched for this definition must still be allowed to share it.
  const p = await one<Record<string, unknown>>(tx, sql`SELECT * FROM principal WHERE id = ${link.confirmed_by}`);
  if (!p || !maySharePublicly(actorFromPrincipal(principalRowFrom(p), [], { channel: "ui" }), board)) return { state: "no_authority", board };
  if (link.current_hash !== link.definition_hash) return { state: "paused", board };
  const defs = await loadTypeDefs(tx, board.objectTypeId);
  if (definitionProblem(defs, link.view_kind, link.definition)) return { state: "unshowable", board };
  return { state: "live", board };
}

/** Their rules cap the link. Null when they are gone. */
async function confirmerScope(tx: Tx, principalId: Id): Promise<AccessScope | null> {
  const p = await one<Record<string, unknown>>(tx, sql`SELECT * FROM principal WHERE id = ${principalId}`);
  if (!p || p.deactivated_at) return null;
  return loadAccessScope(tx, await loadActor(tx, principalId, { channel: "ui" }));
}

/** It exists only for this request. */
export function publicActor(link: Pick<LinkRow, "id" | "workspace_id">): Actor {
  const principal: PrincipalRow = {
    id: link.id, workspaceId: link.workspace_id, kind: "public", role: null, email: null,
    name: "Public link", capabilities: [], deactivatedAt: null,
  };
  return actorFromPrincipal(principal, [], { channel: "public", scope: "read" });
}

/**
 * One per transaction and link: every listRecords / groupCounts in a visit asks for it, and in one
 * snapshot the answer can't change.
 */
const perTx = new WeakMap<Tx, Map<Id, Promise<AccessScope>>>();

export function loadPublicScope(tx: Tx, actor: Actor): Promise<AccessScope> {
  if (actor.principal.kind !== "public" || actor.channel !== "public") throw new Error("loadPublicScope needs a public reader");
  let m = perTx.get(tx);
  if (!m) perTx.set(tx, (m = new Map()));
  let scope = m.get(actor.principal.id);
  if (!scope) m.set(actor.principal.id, (scope = buildPublicScope(tx, actor)));
  return scope;
}

async function buildPublicScope(tx: Tx, actor: Actor): Promise<AccessScope> {
  const boards = new Map<Id, BoardRow>();
  for (const r of await rows<Record<string, unknown>>(tx, sql`SELECT * FROM board WHERE workspace_id = ${actor.principal.workspaceId}`)) {
    const b = boardRowFrom(r);
    boards.set(b.id, b);
  }
  const scope: AccessScope = { actor, boards, grants: new Map(), approvalRecords: new Map(), rules: NO_RULES };
  const link = await loadLinkRow(tx, { id: actor.principal.id });
  if (!link || link.workspace_id !== actor.principal.workspaceId) return scope;
  const { state, board } = await linkState(tx, link);
  if (state !== "live" || !board) return scope;
  const defs = await loadTypeDefs(tx, board.objectTypeId);
  // No field hidden from the confirmer, and no record their read rules on this board leave out (`me` is the
  // confirmer). Their participant grants don't travel.
  const confirmer = await confirmerScope(tx, link.confirmed_by);
  if (!confirmer) return scope;
  const capRules = rulesFor(confirmer, defs.id, board.id, "read");
  const cols = publicColumns(defs, link.view_kind, link.definition, confirmer.rules.hidden);
  const grant: BoardGrant = { read: true, preset: null, via: "public" };
  const live: AccessScope = { ...scope, grants: new Map([[board.id, grant]]), rules: { ...NO_RULES, hidden: confirmer.rules.hidden, fingerprint: confirmer.rules.fingerprint } };
  let filter: (alias: string) => ReturnType<typeof compileCondition>;
  try {
    // `definitionProblem` has refused every operand that would read another record, so this never re-enters
    // the predicate. A filter on a field the confirmer can't see doesn't compile: the link fails closed.
    const cc = await compileContextFor(tx, live, defs);
    // For a visitor, records in a kanban's hidden stages are out of the link altogether: lanes, counts, cards
    // and search alike.
    const hiddenStages = link.view_kind === "kanban" && cols.statusField ? link.definition.kanban?.hidden ?? [] : [];
    const shownStages: Condition | null = hiddenStages.length ? { any: [
      { op: "is_empty", left: { field: cols.statusField!.key } },
      { op: "not_in", left: { field: cols.statusField!.key }, right: hiddenStages },
    ] } : null;
    const saved = link.definition.filter && shownStages ? { all: [link.definition.filter, shownStages] } : link.definition.filter ?? shownStages;
    if (saved) compileCondition(cc, saved, "acc_pv"); // Compiles now, or the link fails closed
    const view = saved ? (alias: string) => compileCondition(cc, saved, alias) : () => sql`true`;
    filter = capRules.length ? (alias) => sql`(${view(alias)} AND ${rulesSql(confirmer, defs, capRules, alias)})` : view;
  } catch {
    return scope;
  }
  live.public = {
    linkId: link.id, viewId: link.view_id, boardId: board.id, objectTypeId: defs.id, filter,
    fieldIds: new Set(cols.fields.map((f) => f.id)), titleShown: cols.titleShown,
    sourceFieldIds: new Set([...cols.fields.map((f) => f.id), ...defs.fields.filter((f) => (f.type === "link" || f.type === "dependency") && !confirmer.rules.hidden.has(f.id)).map((f) => f.id)]),
  };
  return live;
}
