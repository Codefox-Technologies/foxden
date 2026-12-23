import { buildGraph, type FieldMeta } from "@/lib/core/computed/graph";
import { notifiesOnAssign, typeSettingsPatchBetween, type TypeSettingsPatch } from "@/lib/core/roles";
import type { ConfigOp } from "./ops";
import { NO_PORTAL, portalDiffers, type ConfigModel, type ModelField } from "./model";
import { wholeLayout } from "@/lib/portal/layout";

/**
 * Matched by immutable id: anything created since is archived, anything archived since is restored (same
 * id, so its data reattaches), and a changed type is converted back with `restoreValues`. Board ownership
 * is not rolled back: it is a human, in-app decision.
 * Order: restores first, then updates, conversions and membership, then archives (views before boards,
 * stages and fields before types).
 */
export function rollbackOps(current: ConfigModel, target: ConfigModel): ConfigOp[] {
  const restores: ConfigOp[] = [];
  const updates: ConfigOp[] = [];
  const archives: ConfigOp[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

  const tTypes = new Map(target.types.map((t) => [t.id, t]));
  for (const cur of current.types) {
    const tgt = tTypes.get(cur.id);
    if (!tgt) {
      for (const f of cur.fields) if (!f.archived) archives.push({ op: "archive_field", objectType: cur.key, key: f.key });
      if (!cur.archived) archives.push({ op: "archive_object_type", key: cur.key });
      continue;
    }
    if (cur.archived && !tgt.archived) restores.push({ op: "restore_object_type", key: cur.key });
    const set: { name?: string; allowedParents?: string[] } & TypeSettingsPatch = {};
    if (cur.name !== tgt.name) set.name = tgt.name;
    if (!same(cur.allowedParents, tgt.allowedParents)) set.allowedParents = tgt.allowedParents;
    // A snapshot from before migration 0069 says nothing about settings, so they stay.
    if (tgt.settings !== undefined) Object.assign(set, typeSettingsPatchBetween(cur.settings, tgt.settings) ?? {});
    if (Object.keys(set).length) updates.push({ op: "update_object_type", key: cur.key, set });

    const tFields = new Map(tgt.fields.map((f) => [f.id, f]));
    for (const f of cur.fields) {
      const tf = tFields.get(f.id);
      if (!tf) {
        if (!f.archived) archives.push({ op: "archive_field", objectType: cur.key, key: f.key });
        continue;
      }
      if (f.archived && !tf.archived) restores.push({ op: "restore_field", objectType: cur.key, key: f.key });
      if (f.type !== tf.type) {
        updates.push({
          op: "convert_field", objectType: cur.key, key: f.key, toType: tf.type as never, restoreValues: true,
          ...(tf.options.choices ? { options: { choices: tf.options.choices.map((c) => ({ id: c.id, label: c.label, colour: c.colour, ...(c.archived ? { archived: true } : {}) })) } } : {}),
        });
      }
      const fset = fieldSet(f, tf);
      if (Object.keys(fset).length) updates.push({ op: "update_field", objectType: cur.key, key: f.key, set: fset });
      if (!f.archived && tf.archived) archives.push({ op: "archive_field", objectType: cur.key, key: f.key });

      const tStages = new Map((tf.stages ?? []).map((s) => [s.id, s]));
      for (const s of f.stages ?? []) {
        const ts = tStages.get(s.id);
        if (!ts) {
          if (!s.archived) archives.push({ op: "archive_stage", objectType: cur.key, field: f.key, key: s.key });
          continue;
        }
        if (s.archived && !ts.archived) restores.push({ op: "restore_stage", objectType: cur.key, field: f.key, key: s.key });
        const sset: Record<string, unknown> = {};
        if (s.label !== ts.label) sset.label = ts.label;
        if (s.colour !== ts.colour) sset.colour = ts.colour;
        if (s.category !== ts.category) sset.category = ts.category;
        if (s.position !== ts.position) sset.position = ts.position;
        if (!same(s.entryRule, ts.entryRule)) sset.entryRule = ts.entryRule ?? null;
        if (Object.keys(sset).length) updates.push({ op: "update_stage", objectType: cur.key, field: f.key, key: s.key, set: sset as never });
        if (!s.archived && ts.archived) archives.push({ op: "archive_stage", objectType: cur.key, field: f.key, key: s.key });
      }
    }
    if (!cur.archived && tgt.archived) archives.push({ op: "archive_object_type", key: cur.key });
  }

  const tBoards = new Map(target.boards.map((b) => [b.id, b]));
  const members: ConfigOp[] = [];
  for (const b of current.boards) {
    const tb = tBoards.get(b.id);
    if (!tb) {
      if (!b.archived) archives.push({ op: "archive_board", key: b.key });
      continue;
    }
    if (b.archived && !tb.archived) restores.push({ op: "restore_board", key: b.key });
    const set: Record<string, unknown> = {};
    if (b.name !== tb.name) set.name = tb.name;
    if ((b.description ?? null) !== (tb.description ?? null)) set.description = tb.description ?? null;
    if (JSON.stringify(b.card ?? null) !== JSON.stringify(tb.card ?? null)) set.card = tb.card ?? null;
    if (b.visibility !== tb.visibility) set.visibility = tb.visibility;
    if (b.editPreset !== tb.editPreset) set.editPreset = tb.editPreset;
    // Unknown on a side from before 0070: left as they are.
    if (b.look !== undefined && tb.look !== undefined && !same(b.look, tb.look)) set.look = tb.look ?? null;
    if (b.folder !== undefined && tb.folder !== undefined && (b.folder ?? null) !== (tb.folder ?? null)) set.folder = tb.folder ?? null;
    if (b.position !== undefined && tb.position !== undefined && (b.position ?? null) !== (tb.position ?? null)) set.position = tb.position ?? null;
    // Unknown on a side from before 0092: left as it is.
    if (b.schedule !== undefined && tb.schedule !== undefined && !same(b.schedule ?? null, tb.schedule ?? null)) set.schedule = tb.schedule ?? null;
    if (Object.keys(set).length) updates.push({ op: "update_board", key: b.key, set: set as never });
    // Absent: none. A board that was open to all clients before is open to them again.
    if ((b.client ?? null) !== (tb.client ?? null)) updates.push({ op: "set_board_client", board: b.key, client: tb.client ?? null, keepShown: true, ...(tb.client ? {} : { openToAll: true }) });
    const tm = new Map(tb.members.map((m) => [m.principalId, m]));
    for (const m of b.members) {
      const was = tm.get(m.principalId);
      if (!was) members.push({ op: "remove_board_member", board: b.key, principal: m.ref });
      else if (was.preset !== m.preset) members.push({ op: "set_board_member", board: b.key, principal: m.ref, preset: was.preset as never });
      tm.delete(m.principalId);
    }
    for (const m of tm.values()) members.push({ op: "set_board_member", board: b.key, principal: m.ref, preset: m.preset as never });
    if (!b.archived && tb.archived) archives.push({ op: "archive_board", key: b.key });
  }

  const tViews = new Map(target.views.map((v) => [v.id, v]));
  const viewArchives: ConfigOp[] = [];
  for (const v of current.views) {
    const tv = tViews.get(v.id);
    if (!tv) {
      if (!v.archived) viewArchives.push({ op: "archive_view", board: v.board, key: v.key });
      continue;
    }
    if (v.archived && !tv.archived) restores.push({ op: "restore_view", board: v.board, key: v.key });
    const set: Record<string, unknown> = {};
    if (v.name !== tv.name) set.name = tv.name;
    if (v.kind !== tv.kind) set.kind = tv.kind;
    if (!same(v.definition, tv.definition)) set.definition = tv.definition;
    if (v.position !== tv.position) set.position = tv.position;
    if (Object.keys(set).length) updates.push({ op: "update_view", board: v.board, key: v.key, set: set as never });
    if (!v.archived && tv.archived) viewArchives.push({ op: "archive_view", board: v.board, key: v.key });
  }

  // Bundles first (a restored rule may name one); rules after the fields and boards they name are back.
  const bundleOps: ConfigOp[] = [];
  const tBundles = new Map((target.roleBundles ?? []).map((b) => [b.id, b]));
  for (const b of current.roleBundles ?? []) {
    const tb = tBundles.get(b.id);
    if (!tb) { if (!b.archived) archives.push({ op: "archive_role_bundle", key: b.key }); continue; }
    if (b.archived && !tb.archived) restores.push({ op: "restore_role_bundle", key: b.key });
    const set: Record<string, unknown> = {};
    if (b.name !== tb.name) set.name = tb.name;
    if (!same(b.capabilities, tb.capabilities)) set.capabilities = tb.capabilities;
    if (!same(b.members, tb.members)) set.members = tb.members;
    if (Object.keys(set).length) bundleOps.push({ op: "update_role_bundle", key: b.key, set: set as never });
    if (!b.archived && tb.archived) archives.push({ op: "archive_role_bundle", key: b.key });
  }
  const ruleOps: ConfigOp[] = [];
  const tRules = new Map((target.accessRules ?? []).map((r) => [r.id, r]));
  for (const r of current.accessRules ?? []) {
    const tr = tRules.get(r.id);
    if (!tr) { if (!r.archived) ruleOps.push({ op: "archive_access_rule", key: r.key }); continue; }
    if (r.archived && !tr.archived) ruleOps.push({ op: "restore_access_rule", key: r.key });
    const set: Record<string, unknown> = {};
    if (r.kind === "record") {
      if (r.board !== tr.board) set.board = tr.board;
      if (!same(r.actions, tr.actions)) set.actions = tr.actions;
      if (!same(r.condition, tr.condition)) set.condition = tr.condition;
    } else if (r.access !== tr.access) set.access = tr.access;
    if (!same(r.appliesTo, tr.appliesTo)) set.appliesTo = tr.appliesTo;
    if (!same(r.except, tr.except)) set.except = tr.except;
    if ((r.description ?? null) !== (tr.description ?? null)) set.description = tr.description ?? null;
    if (Object.keys(set).length) ruleOps.push({ op: "update_access_rule", key: r.key, set: set as never });
    if (!r.archived && tr.archived) ruleOps.push({ op: "archive_access_rule", key: r.key });
  }

  // One set_board_portal per board, naming only what differs, so exposure is checked as for any change.
  // After the fields, views and rules they name are back, before anything is archived. A board archived on
  // both sides takes none. Unknown on either side: left as they are.
  const portalOps: ConfigOp[] = [];
  if (current.portals && target.portals) {
    const cPortals = new Map(current.portals.map((p) => [p.boardId, p]));
    const tPortals = new Map(target.portals.map((p) => [p.boardId, p]));
    for (const id of new Set([...cPortals.keys(), ...tPortals.keys()])) {
      const cb = current.boards.find((b) => b.id === id);
      const tb = tBoards.get(id);
      if (!cb || !tb || (cb.archived && tb.archived)) continue;
      const t = tPortals.get(id) ?? NO_PORTAL;
      const aspects = portalDiffers(cPortals.get(id) ?? NO_PORTAL, t);
      // A layout goes back whole, not merged into the current one.
      if (aspects.length) portalOps.push({ op: "set_board_portal", board: cb.key, set: Object.fromEntries(aspects.map((a) => [a, a === "layout" ? (t.layout ? wholeLayout(t.layout) : null) : t[a] ?? null])) } as ConfigOp);
    }
  }

  // Folders are restored first, so a board can go back into one, and archived last. Unknown on either side
  // (before 0070): left as they are.
  if (current.workspace && target.workspace) {
    const set: Record<string, unknown> = {};
    for (const k of ["name", "timezone", "weekStart", "currency", "linkExpiryDays"] as const) {
      if (current.workspace[k] !== target.workspace[k]) set[k] = target.workspace[k];
    }
    if (Object.keys(set).length) updates.push({ op: "update_workspace", set: set as never });
  }
  if (current.folders && target.folders) {
    const tFolders = new Map(target.folders.map((f) => [f.id, f]));
    for (const f of current.folders) {
      const tf = tFolders.get(f.id);
      if (!tf) { if (!f.archived) archives.push({ op: "archive_folder", key: f.key }); continue; }
      if (f.archived && !tf.archived) restores.push({ op: "restore_folder", key: f.key });
      const set: Record<string, unknown> = {};
      if (f.name !== tf.name) set.name = tf.name;
      if (f.position !== tf.position) set.position = tf.position;
      if (Object.keys(set).length) updates.push({ op: "update_folder", key: f.key, set: set as never });
      if (!f.archived && tf.archived) archives.push({ op: "archive_folder", key: f.key });
    }
  }

  const typeArchives = archives.filter((o) => o.op === "archive_object_type");
  const boardArchives = archives.filter((o) => o.op === "archive_board");
  const rest = archives.filter((o) => o.op !== "archive_object_type" && o.op !== "archive_board");
  // Archive calculated fields in reverse computation order, before their inputs.
  const fields: FieldMeta[] = [];
  const ids = new Map<string, string>();
  const links = new Map<string, { typeId: string; options: ModelField["options"] }>();
  for (const t of current.types) for (const f of t.fields) {
    if (f.archived) continue;
    ids.set(`${t.key}.${f.key}`, f.id);
    if (f.type === "link" || f.type === "dependency") links.set(f.id, { typeId: t.id, options: f.options });
    if (f.type === "formula" || f.type === "lookup" || f.type === "rollup" || f.type === "ai")
      fields.push({ fieldId: f.id, typeId: t.id, type: f.type, options: f.options });
  }
  const graph = buildGraph(fields, links);
  const rank = (op: ConfigOp) => op.op === "archive_field"
    ? graph.nodes.get(ids.get(`${op.objectType}.${op.key}`)!)?.rank ?? -1 : -1;
  rest.sort((a, b) => rank(b) - rank(a));
  return [...restores, ...updates, ...members, ...bundleOps, ...ruleOps, ...portalOps, ...viewArchives, ...rest, ...boardArchives, ...typeArchives];
}

/** What the model holds nothing of, so an undo reads it back from the operations of earlier revisions. */
const FROM_HISTORY: Record<string, string> = {
  calendar: "The working hours", sla_policy: "The SLA policy", recurrence_rule: "The repeating record", approval_policy: "The approval policy",
  automation: "The automation", client_account: "The client account",
};
/** Changed outside change sets too, so their history here isn't whole. */
const ELSEWHERE: Record<string, string> = { document_template: "documents", email_template: "emails", dashboard: "dashboards" };
const OP_RE = new RegExp(`^(create|update|archive|restore)_(${[...Object.keys(FROM_HISTORY), ...Object.keys(ELSEWHERE)].join("|")})$`);
/** The operations `undoFromHistory` reads, as Postgres matches them. */
export const HISTORY_OPS = `${OP_RE.source}|^cancel_automation_runs$|^set_board_reference$|^update_field$`;
/** What an operation that leaves one of these out meant. */
const LEFT_OUT: Record<string, unknown> = { rank: 100, isDefault: false, preset: "edit_content" };

export interface HistoryUndo { first: ConfigOp[]; then: ConfigOp[]; /** Why the revision can't be undone, or null. */ why: string | null }

/**
 * `history` is every revision's operations of HISTORY_OPS, oldest first. All or nothing: `why` says what
 * stands in the way.
 */
export function undoFromHistory(history: Array<{ revision: number; operations: ConfigOp[] }>, revision: number): HistoryUndo {
  const no = (why: string): HistoryUndo => ({ first: [], then: [], why });
  type Raw = { op: string; key?: string; set?: Record<string, unknown> } & Record<string, unknown>;
  const mine = (history.find((h) => h.revision === revision)?.operations ?? []) as Raw[];
  const entities = new Map<string, { kind: string; key: string }>();
  for (const o of mine) {
    if (o.op === "cancel_automation_runs") return no("It cancelled runs, and a cancelled run can't be started again.");
    if (o.op === "set_board_reference") return no("Whether a board is a reference board is set back on the board itself.");
    if (o.op === "update_field") {
      if (["currency", "unit", "clock", "watch", "ai"].some((k) => k in (o.set ?? {}))) return no("How that column worked before isn't kept, so change it on its board.");
      continue;
    }
    const kind = OP_RE.exec(o.op)?.[2];
    if (!kind) continue;
    if (kind in ELSEWHERE) return no(`It changed ${ELSEWHERE[kind]}, which are changed outside this list too. Change them on their own page.`);
    entities.set(`${kind}:${o.key}`, { kind, key: o.key! });
  }
  const first: ConfigOp[] = [], then: ConfigOp[] = [];
  for (const { kind, key } of [...entities.values()].reverse()) {
    const before: Record<string, unknown> = {};
    let made = false, createdHere = false, archivedBefore = false, archived = false;
    const touched = new Set<string>();
    for (const h of history) for (const o of h.operations as Raw[]) {
      const m = OP_RE.exec(o.op);
      if (!m || m[2] !== kind || o.key !== key) continue;
      if (h.revision > revision) return no(`${FROM_HISTORY[kind]} “${key}” changed again since.`);
      const here = h.revision === revision;
      if (m[1] === "create") {
        made = true;
        if (here) createdHere = true;
        else { const { op: _op, key: _key, ...props } = o; Object.assign(before, props); }
      } else if (m[1] === "update") {
        if (here) for (const k of Object.keys(o.set ?? {})) touched.add(k);
        else Object.assign(before, o.set);
      } else {
        archived = m[1] === "archive";
        // The first archive or restore of this revision says how it stood before it.
        if (!here) archivedBefore = archived;
        else if (!mine.slice(0, mine.indexOf(o)).some((x) => x.key === key && /^(archive|restore)_/.test(x.op) && x.op.endsWith(kind))) archivedBefore = !archived;
      }
    }
    if (createdHere) { if (!archived) first.push({ op: `archive_${kind}`, key } as never); continue; }
    const set: Record<string, unknown> = {};
    for (const k of touched) {
      const now = mine.filter((o) => o.key === key && o.op === `update_${kind}`).reduce<unknown>((v, o) => (k in (o.set ?? {}) ? o.set![k] : v), undefined);
      const was = k in before ? before[k] : made ? LEFT_OUT[k] : undefined;
      if (was === undefined) return no(`How ${FROM_HISTORY[kind]!.replace(/^T/, "t")} “${key}” stood before isn't kept.`);
      if (JSON.stringify(was) === JSON.stringify(now)) continue;
      if (k === "isDefault") return no("It changed which working hours are the default. Tick the ones you want in Settings, Workspace.");
      set[k] = was;
    }
    if (archived && (archivedBefore !== archived || Object.keys(set).length)) then.push({ op: `restore_${kind}`, key } as never);
    if (Object.keys(set).length) then.push({ op: `update_${kind}`, key, set } as never);
    if (archivedBefore && (!archived || Object.keys(set).length)) then.push({ op: `archive_${kind}`, key } as never);
  }
  return { first, then, why: null };
}

function fieldSet(f: ModelField, t: ModelField): Record<string, unknown> {
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const set: Record<string, unknown> = {};
  if (f.name !== t.name) set.name = t.name;
  if ((f.description ?? null) !== (t.description ?? null)) set.description = t.description ?? null;
  if (f.required !== t.required) set.required = t.required;
  if (f.locked !== t.locked) set.locked = t.locked;
  if (f.position !== t.position) set.position = t.position;
  if (!same(f.validation, t.validation)) set.validation = t.validation ?? null;
  if (!same(f.default, t.default)) set.default = t.default ?? null;
  if (f.type === t.type) {
    if (t.type === "formula" && t.options.formula !== f.options.formula) set.formula = t.options.formula;
    if (!same(f.options.choices, t.options.choices) && t.options.choices) {
      set.choices = t.options.choices.map((c) => ({ id: c.id, label: c.label, colour: c.colour, ...(c.archived ? { archived: true } : {}) }));
    }
  }
  // The conversion back runs first, so this applies across a type change too: a conversion that dropped the
  // flag gets it back.
  if ((t.type === "person" || t.type === "people") && !!f.options.participant !== !!t.options.participant) set.participant = !!t.options.participant;
  if ((t.type === "person" || t.type === "people") && notifiesOnAssign({ ...f, type: t.type }) !== notifiesOnAssign(t)) set.notifyOnAssign = notifiesOnAssign(t);
  return set;
}
