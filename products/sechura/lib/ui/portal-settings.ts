import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { canReadRecord, mayShareWithClient, recordAccessView } from "@/lib/access/decision";
import { fieldsHiddenFromMembers } from "@/lib/access/rules/load";
import { clientAccountKeys, listClientAccounts, mayListClientAccounts } from "@/lib/clients/accounts";
import { ident } from "@/lib/core/ddl/manager";
import { recordReadPredicate } from "@/lib/access/predicate";
import { maskComputed } from "@/lib/core/computed/sources";
import { loadTypeDefs } from "@/lib/core/defs";
import { DomainError, notFound } from "@/lib/core/errors";
import { fieldType, isComputed } from "@/lib/core/fields/registry";
import type { Condition } from "@/lib/core/query/ast";
import { loadRecords } from "@/lib/core/records/rows";
import type { BoardRow, FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import type { FormSettings } from "@/lib/core/views/types";
import { one, rows, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { workspaceBrand } from "@/lib/in-admin";
import { accentTokens, portalLook } from "@/lib/portal/auth/brand";
import { portalFirmName, portalSettings } from "@/lib/portal/auth/settings";
import { requestFormProblems } from "@/lib/portal/config";
import { CLIENT_ACTIONS, type ClientAction, type PortalActor } from "@/lib/portal/contract";
import type { PortalFieldMeta } from "@/lib/portal/format";
import { keyedLayout, LIST_PARTS, type ProjectedLayout, type StoredLayout } from "@/lib/portal/layout";
import { portalBoardPage } from "@/lib/portal/views";
import { resolveBoard } from "./board-data";
import { rolesOf } from "@/lib/core/roles";

/**
 * A board's "Client portal" section, applied through the in-place path; nothing here decides who may
 * change what. A person is never shown anything here they couldn't already see: the section never names a
 * field hidden from them, nor a records rule that reads one, and the preview reads the portal's own copy
 * (withPortalRead), then shows only what the viewer can read themselves.
 */

/** The portal's own settings that a person may change here, as the change set names them. */
export interface PortalSettingsView {
  /** An admin's, in Configuration. */
  portalOn: boolean;
  admin: boolean;
  enabled: boolean;
  /** Reached only through a link, so it takes no client action. */
  reference: boolean;
  /** `locked`: the rule reads a field this person can't see, so it isn't shown. */
  records: { mode: "none" | "all" | "where"; condition: Condition | null; locked: boolean };
  /** Only those this person can see, in board order. */
  options: Array<{ key: string; name: string; type: string }>;
  /** Only those this person can see, by key. */
  fields: string[];
  /** And why. */
  blocked: Record<string, string>;
  actions: ClientAction[];
  /** By key; `hidden` when it asks a field this person can't see. */
  requestForm: { key: string; name: string } | { hidden: true } | null;
  forms: Array<{ key: string; name: string; problems: string[] }>;
  /** Clients see "being updated" until the portal's copy is rebuilt. */
  updating: boolean;
  /** Null when this person can't list client accounts. */
  accounts: Array<{ id: Id; key: string; name: string }> | null;
  /**
   * Null: none, so every client holding records here sees them, by the rule. `hidden`: its live records this
   * person can read that are kept from it, and whether they decide that.
   */
  client: { id: Id; key: string; name: string; hidden: number; may: boolean } | null;
  /** As this person can read them, on a board that is for one client. */
  unassigned: number;
  /** Naming only fields this person can see; null: every part is the default. */
  layout: StoredLayout | null;
  /** By key, once a person has chosen one; null until then. */
  mainStatus: string | null;
}

const HIDDEN_FROM_MEMBERS = "A field rule hides it from members, and clients never see more than the staff who serve them.";

/** A person in the app who may send configuration changes. */
function mayOpen(actor: Actor): void {
  if (actor.channel !== "ui" || actor.principal.kind !== "member" || !capabilitiesOf(actor).has("config.propose"))
    throw new DomainError("forbidden", "Only people in the app who can change boards see their client portal settings.");
}

/** On either side. */
function operandsOf(c: Condition | null): string[] {
  const out: string[] = [];
  const walk = (x: unknown): void => {
    if (!x || typeof x !== "object") return;
    const o = x as Record<string, unknown>;
    for (const k of ["all", "any"]) if (Array.isArray(o[k])) (o[k] as unknown[]).forEach(walk);
    if (o.not) walk(o.not);
    for (const side of [o.left, o.right]) if (side && typeof side === "object" && !Array.isArray(side) && "field" in side) out.push(String((side as { field: unknown }).field));
    if (Array.isArray(o.right)) for (const v of o.right) if (v && typeof v === "object" && "field" in v) out.push(String((v as { field: unknown }).field));
  };
  walk(c);
  return out;
}

const byRef = (defs: ObjectTypeDef, ref: string) => defs.fields.find((f) => f.key === ref || f.id === ref);
/** A hidden field is never named to them. */
const visibleTo =(scope: AccessScope) => (f: FieldDef | undefined): f is FieldDef => !!f && !scope.rules.hidden.has(f.id);
/** They hold a value a client could be shown. */
const showable = (f: FieldDef) => !f.archivedAt && !f.conversionId && fieldType(f.type).storage !== "none";

interface PortalRow { enabled: boolean; exposure: Condition | null; exposed: Id[]; actions: string[]; requestView: Id | null; layout: StoredLayout | null }

async function portalRowOf(tx: Tx, boardId: Id): Promise<PortalRow> {
  const r = await one<{ enabled: boolean; exposure: Condition | null; exposed_field_ids: Id[]; client_actions: string[]; request_view_id: Id | null; layout: StoredLayout | null }>(tx, sql`
    SELECT enabled, exposure, exposed_field_ids, client_actions, request_view_id, layout FROM board_portal WHERE board_id = ${boardId}`);
  return {
    enabled: !!r?.enabled, exposure: r?.exposure ?? null, exposed: r?.exposed_field_ids ?? [], actions: r?.client_actions ?? [],
    requestView: r?.request_view_id ?? null, layout: r?.layout ?? null,
  };
}

async function boardClientState(tx: Tx, scope: AccessScope, defs: ObjectTypeDef, boardId: Id, accountId: Id): Promise<Pick<PortalSettingsView, "client" | "unassigned">> {
  const named = (await clientAccountKeys(tx, [accountId])).get(accountId)!;
  const n = (await one<{ hidden: number; unassigned: number }>(tx, sql`
    SELECT count(*) FILTER (WHERE r.client_account_id = ${accountId} AND ri.client_hidden)::int AS hidden, count(*) FILTER (WHERE r.client_account_id IS NULL)::int AS unassigned FROM ${ident(defs.tableName)} r JOIN record_index ri ON ri.id = r.id
    WHERE r.board_id = ${boardId} AND r.archived_at IS NULL AND ${recordReadPredicate(scope, defs, "r")}`))!;
  return { client: { id: accountId, ...named, hidden: n.hidden, may: mayShareWithClient(scope, boardId) }, unassigned: n.unassigned };
}

/** As this person may see it. `not_found` for a board they can't read. */
export async function loadPortalSettings(tx: Tx, actor: Actor, boardKey: string): Promise<PortalSettingsView> {
  mayOpen(actor);
  const { board } = await resolveBoard(tx, actor, boardKey);
  const scope = await loadAccessScope(tx, actor);
  const defs = await loadTypeDefs(tx, board.objectTypeId);
  const seen = visibleTo(scope);
  const row = await portalRowOf(tx, board.id);
  const reference = !!(await one<{ r: boolean }>(tx, sql`SELECT is_reference AS r FROM board WHERE id = ${board.id}`))?.r;

  const reads = operandsOf(row.exposure).map((ref) => byRef(defs, ref));
  const locked = reads.some((f) => !seen(f));
  const all = !!row.exposure && "all" in row.exposure && Array.isArray(row.exposure.all) && row.exposure.all.length === 0;
  const mode = row.exposure === null ? "none" : all ? "all" : "where";

  const hiddenFromMembers = await fieldsHiddenFromMembers(tx, actor.principal.workspaceId);
  const blocked: Record<string, string> = {};
  for (const f of defs.fields) if (seen(f) && showable(f) && hiddenFromMembers.has(f.id)) blocked[f.key] = HIDDEN_FROM_MEMBERS;

  // Each with what stands in the way of binding it (the applier's own words).
  const views = await rows<{ id: Id; key: string; name: string; definition: { form?: FormSettings } }>(tx, sql`
    SELECT id, key, name, definition FROM board_view
    WHERE board_id = ${board.id} AND kind = 'form' AND owner_id IS NULL AND archived_at IS NULL ORDER BY position, key`);
  const readable = views.filter((v) => (v.definition.form?.fields ?? []).every((k) => seen(defs.fields.find((f) => f.key === k))));
  const forms = readable.map((v) => ({ key: v.key, name: v.name, problems: requestFormProblems(defs, v.definition.form!, row.exposed) }));
  const bound = row.requestView ? views.find((v) => v.id === row.requestView) : null;

  const forClient = board.clientAccountId && mayListClientAccounts(actor) ? await boardClientState(tx, scope, defs, board.id, board.clientAccountId) : null;
  const gen = await one<{ live: number | null }>(tx, sql`SELECT live FROM portal_generation WHERE board_id = ${board.id}`);
  return {
    portalOn: (await portalSettings(tx, actor.principal.workspaceId)).enabled,
    admin: actor.principal.role === "admin",
    enabled: row.enabled, reference,
    records: { mode, condition: mode === "where" && !locked ? row.exposure : null, locked },
    options: defs.fields.filter((f) => seen(f) && showable(f)).map((f) => ({ key: f.key, name: f.name, type: f.type })),
    fields: row.exposed.map((id) => defs.fields.find((f) => f.id === id)).filter((f): f is FieldDef => seen(f) && showable(f)).map((f) => f.key),
    blocked,
    actions: row.actions.filter((a): a is ClientAction => (CLIENT_ACTIONS as readonly string[]).includes(a)),
    requestForm: bound ? (readable.includes(bound) ? { key: bound.key, name: bound.name } : { hidden: true }) : null,
    forms,
    updating: row.enabled && !!gen && gen.live === null,
    accounts: mayListClientAccounts(actor) ? (await listClientAccounts(tx, actor)).map((a) => ({ id: a.id, key: a.key, name: a.name })) : null,
    client: forClient?.client ?? null, unassigned: forClient?.unassigned ?? 0,
    layout: keyedLayout(row.layout, (id) => { const f = defs.fields.find((x) => x.id === id); return seen(f) && showable(f) ? f.key : undefined; }),
    mainStatus: (() => { const r = rolesOf(defs); return r.chosen.status && r.status && seen(r.status) ? r.status.key : null; })(),
  };
}

/**
 * The field list sent is the whole list, so it may name only fields the person can see, and it may not
 * replace a list holding one they can't. Returns the names of fields they can't see, so a refusal never
 * says one.
 */
export async function checkPortalFields(tx: Tx, actor: Actor, board: BoardRow, op: Record<string, unknown>): Promise<{ unseen: string[] }> {
  const scope = await loadAccessScope(tx, actor);
  const defs = await loadTypeDefs(tx, board.objectTypeId);
  const hidden = defs.fields.filter((f) => scope.rules.hidden.has(f.id));
  const set = (op.set ?? {}) as { fields?: unknown; exposure?: unknown; layout?: unknown };
  if (hidden.length) {
    const refs = new Set(hidden.flatMap((f) => [f.key, f.id]));
    // Answered exactly like one that doesn't exist.
    const named = [...(Array.isArray(set.fields) ? set.fields.map(String) : []), ...operandsOf((set.exposure ?? null) as Condition | null), ...layoutNames(set.layout)]
      .find((k) => refs.has(k));
    if (named !== undefined) throw new DomainError("validation", `"${named}" isn't a field of ${defs.name}.`, { code: "unknown_reference" });
    const row = Array.isArray(set.fields) || set.layout !== undefined ? await portalRowOf(tx, board.id) : null;
    if (Array.isArray(set.fields) && row!.exposed.some((id) => hidden.some((f) => f.id === id)))
      throw new DomainError("validation", "This board's portal shows clients a field you can't see, so someone who can see it changes which fields clients see.");
    // A part of the layout is replaced whole, so it may not replace one placing a field they can't see.
    if (set.layout !== undefined && layoutPlaces(row!.layout, set.layout, new Set(hidden.map((f) => f.id))))
      throw new DomainError("validation", "How clients see this board places a field you can't see, so someone who can see it changes that part.");
  }
  return { unseen: hidden.map((f) => f.name) };
}

/** Read defensively: the op isn't validated yet. */
function layoutNames(layout: unknown): string[] {
  if (!layout || typeof layout !== "object") return [];
  const l = layout as Record<string, unknown>;
  const out: string[] = [];
  for (const part of LIST_PARTS) if (Array.isArray(l[part])) out.push(...(l[part] as unknown[]).map(String));
  for (const part of ["status", "kanban"]) if (typeof l[part] === "string") out.push(l[part] as string);
  if (l.labels && typeof l.labels === "object") out.push(...Object.keys(l.labels));
  return out;
}

/** A part naming one of `hidden`, replaced or reset. */
function layoutPlaces(stored: StoredLayout | null, layout: unknown, hidden: ReadonlySet<Id>): boolean {
  if (!stored) return false;
  const patch = (layout ?? null) as Record<string, unknown> | null;
  const touches = (part: string) => patch === null || part in patch;
  return LIST_PARTS.some((p) => touches(p) && (stored[p] ?? []).some((id) => hidden.has(id)))
    || (["status", "kanban"] as const).some((p) => touches(p) && !!stored[p] && hidden.has(stored[p]!))
    || (touches("labels") && Object.keys(stored.labels ?? {}).some((id) => hidden.has(id)));
}

export const PORTAL_UNSEEN = "A field you can't see stands in the way of this change, so a manager needs to make it.";

/** One that names a field its reader can't see is replaced by a plain sentence. */
export function redactUnseen(message: string, unseen: string[]): string {
  return unseen.some((n) => n && message.includes(n)) ? PORTAL_UNSEEN : message;
}

export const PREVIEW_ROWS = 50;
/** A preview reads as the account, never as one of its people. */
const NO_CONTACT = "00000000-0000-0000-0000-000000000000";

export interface PreviewBrand { accent: { accent: string; fill: string; ink: string } | null; logoUrl: string | null }

export type PortalPreview =
  | { shown: false; account: string; portalOn: boolean; firm: string; brand: PreviewBrand }
  | {
      shown: true; account: string; portalOn: boolean; firm: string; brand: PreviewBrand; updating: boolean;
      board: { name: string; actions: ClientAction[]; requestForm: { heading: string; fields: string[] } | null; layout: ProjectedLayout | null };
      fields: PortalFieldMeta[];
      rows: Array<{ id: Id; displayId: string; title: string; values: Record<Id, unknown> }>;
      /** Each one the client sees and this person can read; `more` past PREVIEW_ROWS. */
      count: number; more: boolean;
    };

/**
 * Read as wl_portal as that account, then narrowed to the records, fields and calculated values the viewer
 * can see. `not_found` for a board they can't read or an account they can't name.
 */
export async function previewPortal(actor: Actor, boardKey: string, accountId: string): Promise<PortalPreview> {
  mayOpen(actor);
  if (!mayListClientAccounts(actor)) throw new DomainError("forbidden", "You can't see client accounts.");
  const { board, account, portalOn, firm, brand } = await withReadSnapshot(async (tx) => {
    const { board } = await resolveBoard(tx, actor, boardKey);
    const account = isUuid(accountId) ? (await listClientAccounts(tx, actor)).find((a) => a.id === accountId) : undefined;
    if (!account) throw notFound("client account");
    const settings = await portalSettings(tx, actor.principal.workspaceId);
    const look = portalLook(settings, workspaceBrand());
    const t = look.accent ? accentTokens(look.accent) : null;
    const brand: PreviewBrand = { accent: t ? { accent: t.accent, fill: t.fill, ink: t.ink } : null, logoUrl: look.logoUrl };
    return { board, account, portalOn: settings.enabled, firm: await portalFirmName(tx, actor.principal.workspaceId, settings), brand };
  });
  const as: PortalActor = {
    kind: "portal", workspaceId: actor.principal.workspaceId, principalId: NO_CONTACT, clientAccountId: account.id,
    name: account.name, email: "", sessionId: null,
  };
  const page = await portalBoardPage(as, board.id);
  if (!page) return { shown: false, account: account.name, portalOn, firm, brand };

  return withReadSnapshot(async (tx) => {
    const scope = await loadAccessScope(tx, actor);
    const defs = await loadTypeDefs(tx, board.objectTypeId);
    const seen = visibleTo(scope);
    const defOf = new Map(defs.fields.filter((f) => seen(f)).map((f) => [f.id, f]));
    const fields = page.board.fields.filter((f) => defOf.has(f.id));
    const loaded = (await loadRecords(tx, defs, page.rows.map((r) => r.id)))
      .filter((l) => l.row.boardId === board.id && !l.row.archivedAt && canReadRecord(scope, recordAccessView(defs, l.row)));
    await maskComputed(tx, scope, defs, loaded);
    const mine = new Map(loaded.map((l) => [l.row.id, l]));
    const both = page.rows.filter((r) => mine.has(r.id));
    const rowsOut = both.slice(0, PREVIEW_ROWS).map((r) => {
      const l = mine.get(r.id)!;
      const values: Record<Id, unknown> = {};
      for (const f of fields) {
        // A calculated value masked for the viewer stays blank here.
        if (isComputed(defOf.get(f.id)!) && (l.stored.get(f.id) ?? null) === null) continue;
        if (r.values[f.id] !== undefined) values[f.id] = r.values[f.id];
      }
      return { id: r.id, displayId: r.displayId, title: r.title, values };
    });
    const form = page.board.requestForm;
    return {
      shown: true, account: account.name, portalOn, firm, brand, updating: page.board.updating,
      board: {
        name: page.board.name, actions: page.board.actions,
        // The layout names only exposed fields; any this person can't see are dropped by resolveLayout with them.
        layout: page.board.layout,
        requestForm: form ? { heading: form.heading, fields: form.fields.flatMap((id) => (defOf.has(id) ? [defOf.get(id)!.name] : [])) } : null,
      },
      fields, rows: rowsOut, count: both.length, more: both.length > PREVIEW_ROWS,
    };
  });
}
