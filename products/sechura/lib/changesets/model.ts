import { sql } from "drizzle-orm";
import { rows, type Tx } from "@/lib/db/tx";
import { normaliseTypeSettings, type TypeSettings } from "@/lib/core/roles";
import type { FieldOptions, Id } from "@/lib/core/types";
import { CARD_TABS, type CardLayout } from "@/lib/core/card/layout";
import { normaliseSchedule, scheduleLine, type BoardSchedule } from "@/lib/core/schedule/settings";
import { keyedLayout, type StoredLayout } from "@/lib/portal/layout";

/**
 * The workspace's configuration as one JSON value: the unit of review, of history (`config_revision`) and
 * of rollback. Entities are matched by immutable id; everything is ordered, so two snapshots of the same
 * configuration are byte-identical.
 */
export interface ModelStage { id: Id; key: string; label: string; colour: string; category: string; position: number; entryRule: unknown; archived: boolean }
export interface ModelField {
  id: Id; key: string; name: string; type: string; options: FieldOptions; required: boolean; unique: boolean;
  default: unknown; validation: unknown; locked: boolean; position: number; archived: boolean;
  /** Absent in snapshots stored before migration 0030 (read as null). */
  description?: string | null;
  stages?: ModelStage[];
}
export interface ModelType {
  id: Id; key: string; name: string; numberPrefix: string; allowedParents: string[]; archived: boolean; fields: ModelField[];
  /** Null for the defaults. Absent in older snapshots. */
  settings?: TypeSettings | null;
}
export interface ModelMember { principalId: Id; ref: string; preset: string }
export interface ModelBoard {
  id: Id; key: string; name: string; objectType: string; ownerId: Id; owner: string;
  visibility: string; editPreset: string; archived: boolean; members: ModelMember[];
  /** Absent in snapshots stored before migration 0030 (read as null). */
  description?: string | null;
  /** Null: derived. Absent in older snapshots. */
  look?: { colour?: string; icon?: string } | null;
  folder?: string | null;
  position?: number | null;
  /** The item card's layout. Absent in snapshots stored before migration 0068 (read as null: the default card). */
  card?: CardLayout | null;
  /** Its scheduling settings. Absent in snapshots stored before migration 0092 (read as null: the default). */
  schedule?: BoardSchedule | null;
  /** The client account it is for, by key (0097). Absent: none, as every snapshot from before it had. */
  client?: string;
}
export interface ModelView { id: Id; board: string; key: string; name: string; kind: string; definition: unknown; position: number; archived: boolean }
export interface ModelAccessRule {
  id: Id; key: string; kind: "record" | "field"; objectType: string; board: string | null; field: string | null;
  actions: string[]; condition: unknown; access: string | null; appliesTo: "everyone" | string[]; except: string[];
  description: string | null; archived: boolean;
}
/** `capabilities` null narrows nothing (an audience only). */
export interface ModelBundle { id: Id; key: string; name: string; capabilities: string[] | null; members: string[]; archived: boolean }
/** In `set_board_portal`'s own terms, so a rollback is one plain `set_board_portal`. */
export interface ModelPortal {
  boardId: Id; board: string; enabled: boolean; exposure: unknown; fields: string[]; actions: string[]; requestForm: string | null;
  /** How clients see the board, fields by key (lib/portal/config.ts). Absent in snapshots stored before 0072: unknown. */
  layout?: StoredLayout | null;
}
export interface ConfigModel {
  types: ModelType[]; boards: ModelBoard[]; views: ModelView[];
  /** Absent in snapshots stored before migration 0041 (read as none). */
  accessRules?: ModelAccessRule[];
  roleBundles?: ModelBundle[];
  /** Absent in snapshots stored before it: unknown, so neither diffed nor rolled back. */
  portals?: ModelPortal[];
  /** Absent in snapshots stored before it: unknown, so neither diffed nor rolled back. */
  workspace?: ModelWorkspace;
  folders?: ModelFolder[];
  /** By key: words for the review, never compared or rolled back. */
  clientNames?: Record<string, string>;
}
/** The workspace's own settings, in update_workspace's terms. */
export interface ModelWorkspace { name: string; timezone: string; weekStart: string; currency: string; linkExpiryDays: number }
export interface ModelFolder { id: Id; key: string; name: string; position: number; archived: boolean }

/** What `set_board_portal` starts from. */
export const NO_PORTAL = { enabled: false, exposure: null, fields: [] as string[], actions: [] as string[], requestForm: null, layout: null } as const;
export type PortalAspect = "enabled" | "exposure" | "fields" | "actions" | "requestForm" | "layout";
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));
/**
 * Field and action lists are sets (their order shows nowhere); the exposure rule and the form are compared
 * whole.
 */
export function portalDiffers(a: Omit<ModelPortal, "boardId" | "board">, b: Omit<ModelPortal, "boardId" | "board">): PortalAspect[] {
  const out: PortalAspect[] = [];
  if (a.enabled !== b.enabled) out.push("enabled");
  if (JSON.stringify(a.exposure ?? null) !== JSON.stringify(b.exposure ?? null)) out.push("exposure");
  if (!sameSet(a.fields, b.fields)) out.push("fields");
  if (!sameSet(a.actions, b.actions)) out.push("actions");
  if ((a.requestForm ?? null) !== (b.requestForm ?? null)) out.push("requestForm");
  if (a.layout !== undefined && b.layout !== undefined && JSON.stringify(a.layout ?? null) !== JSON.stringify(b.layout ?? null)) out.push("layout");
  return out;
}

/** Email for people, key for agents. */
export const principalRefSql = sql`COALESCE(p.email, p.key, p.id::text)`;

export async function loadModel(tx: Tx, workspaceId: Id): Promise<ConfigModel> {
  const types = await rows<Record<string, unknown>>(tx, sql`
    SELECT id, key, name, number_prefix, allowed_parent_type_ids, archived_at IS NOT NULL AS archived, settings
    FROM object_type WHERE workspace_id = ${workspaceId} ORDER BY key`);
  const typeKey = new Map(types.map((t) => [t.id as Id, t.key as string]));
  const fields = await rows<Record<string, unknown>>(tx, sql`
    SELECT id, object_type_id, key, name, type, options, required, is_unique, default_value, validation, locked, position, description,
           archived_at IS NOT NULL AS archived
    FROM field WHERE workspace_id = ${workspaceId} AND dropped_at IS NULL ORDER BY position, key`);
  const liveFieldKey = new Map(fields.filter((f) => !f.archived).map((f) => [f.id as Id, f.key as string]));
  const stages = await rows<Record<string, unknown>>(tx, sql`
    SELECT s.id, s.field_id, s.key, s.label, s.colour, s.category, s.position, s.entry_rule, s.archived_at IS NOT NULL AS archived
    FROM stage s JOIN field f ON f.id = s.field_id
    WHERE s.workspace_id = ${workspaceId} AND f.dropped_at IS NULL ORDER BY s.position, s.key`);
  const boards = await rows<Record<string, unknown>>(tx, sql`
    SELECT b.id, b.key, b.name, b.object_type_id, b.owner_id, ${principalRefSql} AS owner, b.visibility, b.edit_preset,
           b.archived_at IS NOT NULL AS archived, b.description, b.card, b.look, bf.key AS folder, b.rail_position, b.schedule,
           ca.key AS client, ca.name AS client_name
    FROM board b JOIN principal p ON p.id = b.owner_id LEFT JOIN board_folder bf ON bf.id = b.folder_id
    LEFT JOIN client_account ca ON ca.id = b.client_account_id
    WHERE b.workspace_id = ${workspaceId} ORDER BY b.key`);
  const ws = await rows<{ name: string; timezone: string; week_start: string; currency: string; link_expiry_days: number }>(tx, sql`
    SELECT name, timezone, week_start, currency, link_expiry_days FROM workspace WHERE id = ${workspaceId}`);
  const folders = await rows<{ id: Id; key: string; name: string; position: number; archived: boolean }>(tx, sql`
    SELECT id, key, name, position, archived_at IS NOT NULL AS archived FROM board_folder WHERE workspace_id = ${workspaceId} ORDER BY key`);
  const members = await rows<Record<string, unknown>>(tx, sql`
    SELECT bm.board_id, bm.principal_id, ${principalRefSql} AS ref, bm.preset
    FROM board_member bm JOIN board b ON b.id = bm.board_id JOIN principal p ON p.id = bm.principal_id
    WHERE b.workspace_id = ${workspaceId} ORDER BY ref`);
  const views = await rows<Record<string, unknown>>(tx, sql`
    SELECT v.id, b.key AS board, v.key, v.name, CASE v.kind WHEN 'map' THEN 'table' ELSE v.kind END AS kind, v.definition - 'map' AS definition, v.position, v.archived_at IS NOT NULL AS archived
    FROM board_view v JOIN board b ON b.id = v.board_id
    WHERE v.workspace_id = ${workspaceId} AND v.owner_id IS NULL ORDER BY b.key, v.position, v.key`); // Personal views aren't configuration

  const bundles = await rows<{ id: Id; key: string; name: string; capabilities: string[] | null; archived: boolean; members: string[] }>(tx, sql`
    SELECT b.id, b.key, b.name, b.capabilities, b.archived_at IS NOT NULL AS archived,
      COALESCE((SELECT array_agg(${principalRefSql} ORDER BY ${principalRefSql}) FROM role_bundle_member m JOIN principal p ON p.id = m.principal_id
                WHERE m.bundle_id = b.id), '{}') AS members
    FROM role_bundle b WHERE b.workspace_id = ${workspaceId} ORDER BY b.key`);
  const bundleKey = new Map(bundles.map((b) => [b.id, b.key]));
  const subjectName = (x: string) => ({ "role:admin": "admins", "role:member": "members", "kind:guest": "guests", "kind:agent": "agents" } as Record<string, string>)[x]
    ?? `bundle:${bundleKey.get(x.slice(7)) ?? x.slice(7)}`;
  const accessRules = await rows<Record<string, unknown>>(tx, sql`
    SELECT a.id, a.key, a.kind, a.object_type_id, bd.key AS board, f.key AS field, a.actions, a.condition, a.effect,
           a.applies_to, a.except_subjects, a.description, a.archived_at IS NOT NULL AS archived
    FROM access_rule a LEFT JOIN board bd ON bd.id = a.board_id LEFT JOIN field f ON f.id = a.field_id
    WHERE a.workspace_id = ${workspaceId} ORDER BY a.key`);
  // Only live fields and a live shared form view count: an archived one shows nothing, and set_board_portal
  // can't name it.
  const portals = await rows<{ board_id: Id; board: string; enabled: boolean; exposure: unknown; fields: string[]; actions: string[]; request_form: string | null; layout: StoredLayout | null }>(tx, sql`
    SELECT bp.board_id, b.key AS board, bp.enabled, bp.exposure, COALESCE(bp.client_actions, '{}') AS actions, v.key AS request_form, bp.layout,
      COALESCE((SELECT array_agg(f.key ORDER BY e.n) FROM unnest(bp.exposed_field_ids) WITH ORDINALITY AS e(id, n)
                JOIN field f ON f.id = e.id AND f.archived_at IS NULL AND f.dropped_at IS NULL), '{}') AS fields
    FROM board_portal bp JOIN board b ON b.id = bp.board_id
    LEFT JOIN board_view v ON v.id = bp.request_view_id AND v.archived_at IS NULL AND v.owner_id IS NULL AND v.kind = 'form'
    WHERE bp.workspace_id = ${workspaceId} ORDER BY b.key`);

  const stagesByField = new Map<Id, ModelStage[]>();
  for (const s of stages) {
    const list = stagesByField.get(s.field_id as Id) ?? [];
    list.push({
      id: s.id as Id, key: s.key as string, label: s.label as string, colour: s.colour as string, category: s.category as string,
      position: s.position as number, entryRule: s.entry_rule ?? null, archived: s.archived as boolean,
    });
    stagesByField.set(s.field_id as Id, list);
  }
  const fieldsByType = new Map<Id, ModelField[]>();
  for (const f of fields) {
    const list = fieldsByType.get(f.object_type_id as Id) ?? [];
    const mf: ModelField = {
      id: f.id as Id, key: f.key as string, name: f.name as string, type: f.type as string,
      options: (f.options as FieldOptions) ?? {}, required: f.required as boolean, unique: f.is_unique as boolean,
      default: f.default_value ?? null, validation: f.validation ?? null, locked: f.locked as boolean,
      position: f.position as number, archived: f.archived as boolean, description: (f.description as string | null) ?? null,
    };
    if (f.type === "status") mf.stages = stagesByField.get(mf.id) ?? [];
    list.push(mf);
    fieldsByType.set(f.object_type_id as Id, list);
  }
  const membersByBoard = new Map<Id, ModelMember[]>();
  for (const m of members) {
    const list = membersByBoard.get(m.board_id as Id) ?? [];
    list.push({ principalId: m.principal_id as Id, ref: m.ref as string, preset: m.preset as string });
    membersByBoard.set(m.board_id as Id, list);
  }
  return {
    types: types.map((t) => ({
      id: t.id as Id, key: t.key as string, name: t.name as string, numberPrefix: t.number_prefix as string,
      allowedParents: ((t.allowed_parent_type_ids as Id[]) ?? []).map((id) => typeKey.get(id) ?? id).sort(),
      archived: t.archived as boolean, fields: fieldsByType.get(t.id as Id) ?? [],
      settings: t.settings ? normaliseTypeSettings(t.settings) : null,
    })),
    boards: boards.map((b) => ({
      id: b.id as Id, key: b.key as string, name: b.name as string, objectType: typeKey.get(b.object_type_id as Id) ?? "",
      ownerId: b.owner_id as Id, owner: b.owner as string, visibility: b.visibility as string, editPreset: b.edit_preset as string,
      archived: b.archived as boolean, members: membersByBoard.get(b.id as Id) ?? [], description: (b.description as string | null) ?? null,
      look: (b.look as ModelBoard["look"]) ?? null, folder: (b.folder as string | null) ?? null, position: (b.rail_position as number | null) ?? null,
      card: (b.card as CardLayout | null) ?? null,
      schedule: b.schedule ? normaliseSchedule(b.schedule) : null,
      ...(b.client ? { client: b.client as string } : {}),
    })),
    views: views.map((v) => ({
      id: v.id as Id, board: v.board as string, key: v.key as string, name: v.name as string, kind: v.kind as string,
      definition: v.definition, position: v.position as number, archived: v.archived as boolean,
    })),
    accessRules: accessRules.map((a) => ({
      id: a.id as Id, key: a.key as string, kind: a.kind as "record" | "field", objectType: typeKey.get(a.object_type_id as Id) ?? "",
      board: (a.board as string | null) ?? null, field: (a.field as string | null) ?? null,
      actions: (a.actions as string[]) ?? [], condition: a.condition ?? null, access: (a.effect as string | null) ?? null,
      appliesTo: a.applies_to ? (a.applies_to as string[]).map(subjectName) : "everyone",
      except: ((a.except_subjects as string[]) ?? []).map(subjectName),
      description: (a.description as string | null) ?? null, archived: a.archived as boolean,
    })),
    roleBundles: bundles.map((b) => ({ id: b.id, key: b.key, name: b.name, capabilities: b.capabilities, members: b.members, archived: b.archived })),
    portals: portals.map((p) => ({
      boardId: p.board_id, board: p.board, enabled: p.enabled, exposure: p.exposure ?? null, fields: p.fields, actions: p.actions, requestForm: p.request_form,
      layout: keyedLayout(p.layout, (id) => liveFieldKey.get(id)),
    })),
    ...(ws[0] ? { workspace: { name: ws[0].name, timezone: ws[0].timezone, weekStart: ws[0].week_start, currency: ws[0].currency, linkExpiryDays: ws[0].link_expiry_days } } : {}),
    folders,
    ...(boards.some((b) => b.client) ? { clientNames: Object.fromEntries(boards.filter((b) => b.client).map((b) => [b.client as string, b.client_name as string])) } : {}),
  };
}

export type ChangeAction = "create" | "update" | "archive" | "restore" | "convert" | "remove";
export interface Change {
  entity: "object_type" | "field" | "stage" | "board" | "member" | "view" | "access_rule" | "role_bundle"
    | "calendar" | "sla_policy" | "recurrence_rule" | "approval_policy"
    | "document_template" | "email_template" | "dashboard" | "client_account"
    | "portal"
    | "workspace" | "folder"
    // A new project's tasks, made with its board.
    | "task";
  action: ChangeAction;
  /** Human path: `job`, `job.amount`, `job.status.done`, `jobs`, `jobs/ada@x`, `jobs:all`. */
  path: string;
  id: Id;
  /** property → before/after, for updates (and a conversion's type). */
  props?: Record<string, { from: unknown; to: unknown }>;
  /** A plain-language line for the review screen. */
  text: string;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function propDiff<T extends object>(a: T, b: T, keys: Array<keyof T>): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of keys) if (!same(a[k], b[k])) out[k as string] = { from: a[k] ?? null, to: b[k] ?? null };
  return out;
}

function lifecycle<T extends { archived: boolean }>(a: T | undefined, b: T): ChangeAction | null {
  if (!a) return "create";
  if (!a.archived && b.archived) return "archive";
  if (a.archived && !b.archived) return "restore";
  return null;
}

const fmt = (v: unknown) => (v === null || v === undefined ? "nothing" : typeof v === "string" ? `"${v}"` : JSON.stringify(v));
function describeProps(props: Record<string, { from: unknown; to: unknown }>): string {
  return Object.entries(props).map(([k, v]) => `${k} ${fmt(v.from)} → ${fmt(v.to)}`).join("; ");
}

/**
 * `ownedByApprover`: boards created without naming an owner. A preview gives them a stand-in, but apply
 * gives them to the approver, so the review says that.
 */
export function diffModels(before: ConfigModel, after: ConfigModel, opts: { ownedByApprover?: ReadonlySet<string> } = {}): Change[] {
  const out: Change[] = [];
  const push = (c: Omit<Change, "text">, text: string) => out.push({ ...c, text });

  const bTypes = new Map(before.types.map((t) => [t.id, t]));
  for (const t of after.types) {
    const a = bTypes.get(t.id);
    const life = lifecycle(a, t);
    if (life === "create") push({ entity: "object_type", action: "create", path: t.key, id: t.id }, `Add object type ${t.name} (${t.key}, numbered ${t.numberPrefix}-…)`);
    else if (life) push({ entity: "object_type", action: life, path: t.key, id: t.id }, `${life === "archive" ? "Archive" : "Restore"} object type ${t.name}`);
    if (a) {
      const props = propDiff(a, t, ["name", "allowedParents"]);
      // A snapshot from before 0069 has no settings to compare.
      if (a.settings !== undefined && t.settings !== undefined && !same(a.settings ?? null, t.settings ?? null)) props.settings = { from: a.settings ?? null, to: t.settings ?? null };
      if (Object.keys(props).length) push({ entity: "object_type", action: "update", path: t.key, id: t.id, props }, `Change object type ${t.name}: ${describeProps(props)}`);
    }
    const bFields = new Map((a?.fields ?? []).map((f) => [f.id, f]));
    for (const f of t.fields) {
      const fa = bFields.get(f.id);
      const path = `${t.key}.${f.key}`;
      const fl = lifecycle(fa, f);
      if (fl === "create") push({ entity: "field", action: "create", path, id: f.id }, `Add field ${f.name} (${f.type}${f.required ? ", required" : ""}${f.unique ? ", unique" : ""}) to ${t.name}`);
      else if (fl) push({ entity: "field", action: fl, path, id: f.id }, `${fl === "archive" ? "Archive" : "Restore"} field ${f.name} on ${t.name}`);
      if (fa) {
        if (fa.type !== f.type) push({ entity: "field", action: "convert", path, id: f.id, props: { type: { from: fa.type, to: f.type } } }, `Convert ${f.name} on ${t.name} from ${fa.type} to ${f.type}`);
        const props = propDiff({ ...fa, description: fa.description ?? null }, { ...f, description: f.description ?? null }, ["name", "description", "required", "unique", "default", "validation", "locked", "position", ...(fa.type === f.type ? (["options"] as const) : [])]);
        if (Object.keys(props).length) push({ entity: "field", action: "update", path, id: f.id, props }, `Change field ${f.name} on ${t.name}: ${describeProps(props)}`);
      }
      const bStages = new Map((fa?.stages ?? []).map((s) => [s.id, s]));
      for (const s of f.stages ?? []) {
        const sa = bStages.get(s.id);
        const spath = `${path}.${s.key}`;
        const sl = lifecycle(sa, s);
        if (sl === "create") push({ entity: "stage", action: "create", path: spath, id: s.id }, `Add stage ${s.label} (${s.category}) to ${f.name} on ${t.name}${s.entryRule ? ", with an entry rule" : ""}`);
        else if (sl) push({ entity: "stage", action: sl, path: spath, id: s.id }, `${sl === "archive" ? "Archive" : "Restore"} stage ${s.label} of ${f.name}`);
        if (sa) {
          const props = propDiff(sa, s, ["label", "colour", "category", "position", "entryRule"]);
          if (Object.keys(props).length) push({ entity: "stage", action: "update", path: spath, id: s.id, props }, `Change stage ${s.label} of ${f.name}: ${describeProps(props)}`);
        }
      }
    }
  }

  const bBoards = new Map(before.boards.map((b) => [b.id, b]));
  for (const b of after.boards) {
    const a = bBoards.get(b.id);
    const life = lifecycle(a, b);
    if (life === "create") push({ entity: "board", action: "create", path: b.key, id: b.id }, `Add board ${b.name} (${b.objectType}, ${b.visibility}, owned by ${opts.ownedByApprover?.has(b.key) ? "the person who approves it" : b.owner})`);
    else if (life) push({ entity: "board", action: life, path: b.key, id: b.id }, `${life === "archive" ? "Archive" : "Restore"} board ${b.name}`);
    if (a) {
      const props = propDiff({ ...a, description: a.description ?? null }, { ...b, description: b.description ?? null }, ["name", "description", "visibility", "editPreset", "owner"]);
      if (Object.keys(props).length) push({ entity: "board", action: "update", path: b.key, id: b.id, props }, `Change board ${b.name}: ${describeProps(props)}`);
      // Unknown on a side from before 0070: nothing said.
      if (a.look !== undefined && b.look !== undefined && !same(a.look ?? null, b.look ?? null)) {
        push({ entity: "board", action: "update", path: b.key, id: b.id, props: { look: { from: a.look ?? null, to: b.look ?? null } } },
          b.look ? `Give board ${b.name} ${[b.look.colour ? `the colour ${b.look.colour}` : "", b.look.icon ? `the icon ${b.look.icon}` : ""].filter(Boolean).join(" and ")}` : `Board ${b.name} takes its colour and icon from its name again`);
      }
      if (a.folder !== undefined && b.folder !== undefined && (a.folder ?? null) !== (b.folder ?? null)) {
        const name = (k: string | null | undefined) => after.folders?.find((f) => f.key === k)?.name ?? before.folders?.find((f) => f.key === k)?.name ?? k;
        push({ entity: "board", action: "update", path: b.key, id: b.id, props: { folder: { from: a.folder ?? null, to: b.folder ?? null } } },
          b.folder ? `Move board ${b.name} into the folder ${name(b.folder)}` : `Take board ${b.name} out of the folder ${name(a.folder)}`);
      }
      if (a.position !== undefined && b.position !== undefined && (a.position ?? null) !== (b.position ?? null)) {
        push({ entity: "board", action: "update", path: b.key, id: b.id, props: { position: { from: a.position ?? null, to: b.position ?? null } } }, `Move board ${b.name} in the rail`);
      }
      if ((a.client ?? null) !== (b.client ?? null)) {
        const name = (k: string) => after.clientNames?.[k] ?? before.clientNames?.[k] ?? k;
        push({ entity: "board", action: "update", path: b.key, id: b.id, props: { client: { from: a.client ?? null, to: b.client ?? null } } },
          b.client ? `Make ${name(b.client)} the client of board ${b.name}${a.client ? `, instead of ${name(a.client)}` : ""}` : `Board ${b.name} is no longer for ${name(a.client!)}`);
      }
      if (!same(a.card ?? null, b.card ?? null)) {
        const type = after.types.find((t) => t.key === b.objectType) ?? before.types.find((t) => t.key === b.objectType);
        const fieldName = (k: string) => (k === "@subitems" ? "Sub-items" : k === "@time" ? "Time" : type?.fields.find((f) => f.key === k)?.name ?? k);
        push({ entity: "board", action: "update", path: b.key, id: b.id, props: { card: { from: a.card ?? null, to: b.card ?? null } } }, cardLine(b.name, b.card ?? null, fieldName));
      }
      // Unknown on a side from before 0092: nothing said.
      if (a.schedule !== undefined && b.schedule !== undefined && !same(a.schedule ?? null, b.schedule ?? null)) {
        const type = after.types.find((t) => t.key === b.objectType) ?? before.types.find((t) => t.key === b.objectType);
        const fieldName = (k: string) => type?.fields.find((f) => f.key === k)?.name ?? k;
        push({ entity: "board", action: "update", path: b.key, id: b.id, props: { schedule: { from: a.schedule ?? null, to: b.schedule ?? null } } }, scheduleLine(b.name, b.schedule ?? null, fieldName));
      }
    }
    const bm = new Map((a?.members ?? []).map((m) => [m.principalId, m]));
    for (const m of b.members) {
      const was = bm.get(m.principalId);
      if (!was) push({ entity: "member", action: "create", path: `${b.key}/${m.ref}`, id: m.principalId }, `Add ${m.ref} to board ${b.name} (${m.preset})`);
      else if (was.preset !== m.preset) push({ entity: "member", action: "update", path: `${b.key}/${m.ref}`, id: m.principalId, props: { preset: { from: was.preset, to: m.preset } } }, `Change ${m.ref} on board ${b.name}: ${was.preset} → ${m.preset}`);
      bm.delete(m.principalId);
    }
    for (const m of bm.values()) push({ entity: "member", action: "remove", path: `${b.key}/${m.ref}`, id: m.principalId }, `Remove ${m.ref} from board ${b.name}`);
  }

  const bViews = new Map(before.views.map((v) => [v.id, v]));
  for (const v of after.views) {
    const a = bViews.get(v.id);
    const path = `${v.board}:${v.key}`;
    const life = lifecycle(a, v);
    if (life === "create") push({ entity: "view", action: "create", path, id: v.id }, `Add ${v.kind} view ${v.name} to board ${v.board}`);
    else if (life) push({ entity: "view", action: life, path, id: v.id }, `${life === "archive" ? "Archive" : "Restore"} view ${v.name} on board ${v.board}`);
    if (a) {
      const props = propDiff(a, v, ["name", "kind", "definition", "position"]);
      if (Object.keys(props).length) push({ entity: "view", action: "update", path, id: v.id, props }, `Change view ${v.name} on board ${v.board}: ${Object.keys(props).join(", ")}`);
    }
  }

  const who = (r: ModelAccessRule) => `${r.appliesTo === "everyone" ? "everyone" : r.appliesTo.join(", ")}${r.except.length ? ` except ${r.except.join(", ")}` : ""}`;
  const what = (r: ModelAccessRule) => r.kind === "field"
    ? `${r.access === "hidden" ? "hides" : "makes read-only"} ${r.objectType}.${r.field} for ${who(r)}`
    : `limits ${r.actions.join(", ")} on ${r.board ? `board ${r.board}` : `every ${r.objectType} board`} for ${who(r)}`;
  const bRules = new Map((before.accessRules ?? []).map((r) => [r.id, r]));
  for (const r of after.accessRules ?? []) {
    const a = bRules.get(r.id);
    const life = lifecycle(a, r);
    if (life === "create") push({ entity: "access_rule", action: "create", path: r.key, id: r.id }, `Add ${r.kind} rule ${r.key}: ${what(r)}`);
    else if (life) push({ entity: "access_rule", action: life, path: r.key, id: r.id }, `${life === "archive" ? "Archive" : "Restore"} ${r.kind} rule ${r.key} (it ${what(r)})`);
    if (a) {
      const props = propDiff(a, r, ["board", "actions", "condition", "access", "appliesTo", "except", "description"]);
      if (Object.keys(props).length) push({ entity: "access_rule", action: "update", path: r.key, id: r.id, props }, `Change ${r.kind} rule ${r.key}: now it ${what(r)}`);
    }
  }
  const bBundles = new Map((before.roleBundles ?? []).map((b) => [b.id, b]));
  for (const b of after.roleBundles ?? []) {
    const a = bBundles.get(b.id);
    const life = lifecycle(a, b);
    if (life === "create") push({ entity: "role_bundle", action: "create", path: b.key, id: b.id }, `Add role bundle ${b.name} (${b.members.length} ${b.members.length === 1 ? "member" : "members"})`);
    else if (life) push({ entity: "role_bundle", action: life, path: b.key, id: b.id }, `${life === "archive" ? "Archive" : "Restore"} role bundle ${b.name}`);
    if (a) {
      const props = propDiff(a, b, ["name", "capabilities", "members"]);
      if (Object.keys(props).length) push({ entity: "role_bundle", action: "update", path: b.key, id: b.id, props }, `Change role bundle ${b.name}: ${Object.keys(props).join(", ")}`);
    }
  }

  // Unknown on a side from before 0070: nothing said.
  if (before.workspace && after.workspace) {
    const words: Record<keyof ModelWorkspace, string> = { name: "name", timezone: "timezone", weekStart: "week start", currency: "default currency", linkExpiryDays: "public links' default life (days)" };
    for (const k of Object.keys(words) as Array<keyof ModelWorkspace>) {
      if (before.workspace[k] === after.workspace[k]) continue;
      push({ entity: "workspace", action: "update", path: "workspace", id: k, props: { [k]: { from: before.workspace[k], to: after.workspace[k] } } },
        `Change the workspace's ${words[k]}: ${fmt(before.workspace[k])} → ${fmt(after.workspace[k])}`);
    }
  }
  if (before.folders && after.folders) {
    const bFolders = new Map(before.folders.map((f) => [f.id, f]));
    for (const f of after.folders) {
      const a = bFolders.get(f.id);
      const life = lifecycle(a, f);
      if (life === "create") push({ entity: "folder", action: "create", path: f.key, id: f.id }, `Add the folder ${f.name} to the rail`);
      else if (life) push({ entity: "folder", action: life, path: f.key, id: f.id }, `${life === "archive" ? "Archive" : "Restore"} the folder ${f.name}`);
      if (a) {
        const props = propDiff(a, f, ["name", "position"]);
        if (Object.keys(props).length) push({ entity: "folder", action: "update", path: f.key, id: f.id, props }, `Change the folder ${f.name}: ${describeProps(props)}`);
      }
    }
  }

  // Unknown on either side: nothing is said.
  if (before.portals && after.portals) {
    const bPortals = new Map(before.portals.map((p) => [p.boardId, p]));
    const types = new Map([...before.types, ...after.types].map((t) => [t.key, t]));
    for (const p of after.portals) {
      const a = bPortals.get(p.boardId) ?? NO_PORTAL;
      const board = after.boards.find((b) => b.id === p.boardId);
      const fieldName = (key: string) => types.get(board?.objectType ?? "")?.fields.find((f) => f.key === key)?.name ?? key;
      const formName = (key: string) => [...after.views, ...before.views].find((v) => v.board === p.board && v.key === key)?.name ?? key;
      for (const aspect of portalDiffers(a, p)) {
        push({ entity: "portal", action: "update", path: p.board, id: p.boardId, props: { [aspect]: { from: a[aspect] ?? null, to: p[aspect] ?? null } } },
          portalLine(board?.name ?? p.board, aspect, a[aspect], p[aspect], fieldName, formName));
      }
    }
  }
  return out;
}

const TAB_WORDS: Record<(typeof CARD_TABS)[number], string> = { updates: "Updates", files: "Files", activity: "Activity" };
export function cardLine(board: string, card: CardLayout | null, fieldName: (key: string) => string): string {
  if (!card) return `Put the item card of board ${board} back to its default layout`;
  const parts: string[] = [];
  if (card.header) parts.push(card.header.length ? `at the top ${and(card.header.map(fieldName))}` : "nothing at the top");
  if (card.sections) {
    const named = card.sections.flatMap((s) => (s.name ? [s.name] : []));
    parts.push(named.length ? `sections ${and(named)}` : "the fields in one list");
  }
  if (card.hidden?.length) parts.push(`hidden ${and(card.hidden.map(fieldName))}`);
  if (card.tabs) parts.push(`tabs ${and(card.tabs.map((t) => TAB_WORDS[t]))}, opening on ${TAB_WORDS[card.tabs[0]!]}`);
  return `Lay out the item card of board ${board}: ${parts.join("; ") || "as by default"}`;
}

const ACTION_WORDS: Record<string, string> = { comment: "comment", upload: "upload files", approve: "approve", request: "raise requests", follow: "follow" };
const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const exposesAll = (c: unknown) => !!c && typeof c === "object" && Array.isArray((c as { all?: unknown }).all) && (c as { all: unknown[] }).all.length === 0;

export function portalLine(board: string, aspect: PortalAspect, from: unknown, to: unknown, fieldName: (key: string) => string, formName: (key: string) => string): string {
  const who = `Clients of board ${board}`;
  switch (aspect) {
    case "enabled": return to ? `Show board ${board} in the client portal` : `Take board ${board} out of the client portal`;
    case "exposure":
      if (to === null || to === undefined) return `${who} see none of its records`;
      if (exposesAll(to)) return `${who} see all their records`;
      return from !== null && from !== undefined && !exposesAll(from) ? `Change the rule for which records clients of board ${board} see` : `${who} see only the records a rule picks`;
    case "fields":
    case "actions": {
      const was = (from as string[]) ?? [];
      const now = (to as string[]) ?? [];
      const word = aspect === "fields" ? fieldName : (k: string) => ACTION_WORDS[k] ?? k;
      const added = now.filter((k) => !was.includes(k)).map(word);
      const removed = was.filter((k) => !now.includes(k)).map(word);
      const verb = aspect === "fields" ? ["now see", "no longer see"] : ["can now", "can no longer"];
      return `${who} ${[added.length ? `${verb[0]} ${and(added)}` : "", removed.length ? `${verb[1]} ${and(removed)}` : ""].filter(Boolean).join(", and ")}`;
    }
    case "requestForm": return to ? `${who} raise requests through the form ${formName(to as string)}` : `${who} have no request form`;
    case "layout": return to ? `Change how clients of board ${board} see it` : `Clients of board ${board} see it as it was first laid out`;
  }
}

/** With its boards, when another type has the same name (every project's is "Task"). */
export function typeLabels(m: { types: ReadonlyArray<{ key: string; name: string; archived: boolean }>; boards: ReadonlyArray<{ name: string; objectType: string; archived: boolean }> }): (key: string) => string {
  const live = m.types.filter((t) => !t.archived);
  return (key) => {
    const t = m.types.find((x) => x.key === key);
    if (!t) return key;
    const on = m.boards.filter((b) => b.objectType === key && !b.archived).map((b) => b.name);
    return on.length && live.some((x) => x.key !== key && x.name === t.name) ? `${t.name} (${on.slice(0, 2).join(", ")}${on.length > 2 ? "…" : ""})` : t.name;
  };
}
