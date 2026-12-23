import { sql } from "drizzle-orm";
import type { ConfigOp, Issue, OpOf } from "@/lib/changesets/ops";
import { validationError } from "@/lib/changesets/ops";
import type { Resolver } from "@/lib/changesets/execute";
import { refsOf } from "@/lib/core/computed/graph";
import { loadTypeDefs } from "@/lib/core/defs";
import { DomainError } from "@/lib/core/errors";
import { fieldType, isComputed } from "@/lib/core/fields/registry";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import type { Condition } from "@/lib/core/query/ast";
import { one, rows, type Tx } from "@/lib/db/tx";
import { exposureFieldKeys, validateExposure } from "./exposure";
import { emitProjection } from "./projection";
import { fieldsHiddenFromMembers } from "@/lib/access/rules/load";
import { FORM_FIELD_TYPES, type FormSettings } from "@/lib/core/views/types";
import { LIST_PARTS, type PortalWords, type ProjectedLayout, type StoredLayout } from "./layout";
import { rolesOf } from "@/lib/core/roles";

/**
 * Applied through change sets only, by a person in the app: both operations are machine-forbidden
 * (classify.ts). Every change bumps the generation of the board and of the boards that read it.
 */

const invalid = (message: string, code?: string) => new DomainError("validation", message, code ? { code } : undefined);
const idArray = (ids: Id[]) => sql`ARRAY[${ids.length ? sql.join(ids.map((i) => sql`${i}`), sql`, `) : sql``}]::uuid[]`;

interface PortalRow { enabled: boolean; exposure: unknown; exposed: Id[]; actions: string[]; requestView: Id | null; layout: StoredLayout | null }

async function portalRow(tx: Tx, boardId: Id): Promise<PortalRow | null> {
  const r = await one<{ enabled: boolean; exposure: unknown; exposed_field_ids: Id[]; client_actions: string[]; request_view_id: Id | null; layout: StoredLayout | null }>(tx, sql`
    SELECT enabled, exposure, exposed_field_ids, client_actions, request_view_id, layout FROM board_portal WHERE board_id = ${boardId}`);
  return r ? { enabled: r.enabled, exposure: r.exposure, exposed: r.exposed_field_ids ?? [], actions: r.client_actions ?? [], requestView: r.request_view_id ?? null, layout: r.layout ?? null } : null;
}

/** Shared (never someone's personal view), live, a form. */
async function requestFormView(tx: Tx, boardId: Id, ref: { key: string } | { id: Id }): Promise<{ id: Id; key: string; form: FormSettings } | null> {
  const r = await one<{ id: Id; key: string; kind: string; definition: { form?: FormSettings } }>(tx, sql`
    SELECT id, key, kind, definition FROM board_view
    WHERE board_id = ${boardId} AND archived_at IS NULL AND owner_id IS NULL AND ${"key" in ref ? sql`key = ${ref.key}` : sql`id = ${ref.id}`}`);
  return r && r.kind === "form" && r.definition?.form ? { id: r.id, key: r.key, form: r.definition.form } : null;
}

/**
 * Every field it asks must be exposed on the board (a client writes only what it can see) and of a form
 * field type; every required field without a default must be asked. Empty when it may be bound.
 */
export function requestFormProblems(defs: ObjectTypeDef, form: FormSettings, exposed: Id[]): string[] {
  const out: string[] = [];
  const asked = new Set<Id>();
  for (const k of form.fields) {
    const f = defs.fields.find((x) => x.key === k && !x.archivedAt);
    if (!f) continue;
    asked.add(f.id);
    if (!exposed.includes(f.id)) out.push(`The request form asks for ${f.name}, which this board doesn't show clients: expose it, or take it off the form.`);
    else if (!(FORM_FIELD_TYPES as readonly string[]).includes(f.type)) out.push(`${f.name} can't be asked on a portal request form.`);
  }
  for (const f of defs.fields)
    if (f.required && !f.archivedAt && f.type !== "checkbox" && fieldType(f.type).storage !== "none" && fieldType(f.type).storage !== "link"
      && !asked.has(f.id) && (f.defaultValue === null || f.defaultValue === undefined) && f.type !== "status")
      out.push(`${f.name} is required, so the request form must ask for it (or give it a default).`);
  return out;
}

type LayoutPatch = NonNullable<OpOf<"set_board_portal">["set"]["layout"]>;

/** Keys become ids; every field named must be shown to clients. */
export function patchLayout(cur: StoredLayout | null, p: LayoutPatch, defs: ObjectTypeDef, exposed: Id[]): StoredLayout {
  const out: StoredLayout = { ...(cur ?? {}) };
  const shown = (k: string, what: string): FieldDef => {
    const f = defs.fields.find((x) => x.key === k && !x.archivedAt);
    if (!f) throw invalid(`"${k}" isn't a field of ${defs.name}.`, "unknown_reference");
    if (!exposed.includes(f.id)) throw invalid(`${f.name} isn't shown to clients, so it can't be ${what}: show it first.`);
    return f;
  };
  const status = (k: string, what: string) => {
    const f = shown(k, what);
    if (f.type !== "status") throw invalid(`${f.name} isn't a status field, so it can't be ${what}.`);
    return f.id;
  };
  if (p.name !== undefined) { if (p.name === null) delete out.name; else out.name = p.name; }
  if (p.labels !== undefined) {
    const labels: Record<Id, string> = {};
    for (const [k, v] of Object.entries(p.labels ?? {})) labels[shown(k, "given a label for clients").id] = v;
    if (Object.keys(labels).length) out.labels = labels; else delete out.labels;
  }
  for (const part of LIST_PARTS) {
    const v = p[part];
    if (v === undefined) continue;
    if (v === null) { delete out[part]; continue; }
    const ids: Id[] = [];
    for (const k of v) {
      const f = shown(k, `on the ${part === "linked" ? "linked records" : part === "details" ? "record page" : part}`);
      if (f.type === "link" || f.type === "dependency") throw invalid(`${f.name} is a link: its records show on each record's page, not as a value.`);
      if (!ids.includes(f.id)) ids.push(f.id);
    }
    out[part] = ids;
  }
  if (p.status !== undefined) { if (p.status === null) delete out.status; else out.status = status(p.status, "the main status"); }
  if (p.kanban !== undefined) {
    if (p.kanban === null) delete out.kanban;
    else out.kanban = p.kanban === "off" ? "off" : status(p.kanban, "what the board view lays out by");
  }
  if (p.sections !== undefined) { if (p.sections === null) delete out.sections; else out.sections = [...p.sections]; }
  if (p.words !== undefined) {
    const words = Object.fromEntries(Object.entries(p.words ?? {}).filter(([, v]) => v !== undefined)) as Partial<PortalWords>;
    if (Object.keys(words).length) out.words = words; else delete out.words;
  }
  return out;
}

/**
 * Only fields the portal shows (`shown`: exposed, live, holding a value), so nothing internal reaches
 * wl_portal's rows. Null when nothing is set.
 */
export function projectLayout(stored: StoredLayout | null, shown: FieldDef[]): ProjectedLayout | null {
  if (!stored) return null;
  const ids = new Set(shown.map((f) => f.id));
  const statuses = new Set(shown.filter((f) => f.type === "status").map((f) => f.id));
  const out: ProjectedLayout = {};
  for (const part of LIST_PARTS) if (stored[part]) out[part] = stored[part]!.filter((id) => ids.has(id));
  if (stored.status && statuses.has(stored.status)) out.status = stored.status;
  if (stored.kanban === "off" || (stored.kanban && statuses.has(stored.kanban))) out.kanban = stored.kanban;
  if (stored.sections) out.sections = stored.sections;
  if (stored.words && Object.keys(stored.words).length) out.words = stored.words;
  return Object.keys(out).length ? out : null;
}

async function bumpConfigRevision(tx: Tx, ws: Id): Promise<void> {
  await tx.execute(sql`UPDATE workspace SET config_revision = config_revision + 1 WHERE id = ${ws}`);
}

export async function applySetBoardPortal(tx: Tx, ws: Id, r: Resolver, op: OpOf<"set_board_portal">): Promise<void> {
  const b = await r.board(op.board);
  const board = await one<{ is_reference: boolean }>(tx, sql`SELECT is_reference FROM board WHERE id = ${b.id}`);
  const defs = await loadTypeDefs(tx, b.objectTypeId);
  const cur = await portalRow(tx, b.id);
  const wasExposed = cur?.exposed ?? []; // `next` below is `cur` itself: keep the old list for the exposure boundary
  const next: PortalRow = cur ?? { enabled: false, exposure: null, exposed: [], actions: [], requestView: null, layout: null };
  const s = op.set;
  if (s.enabled !== undefined) next.enabled = s.enabled;
  if (s.exposure !== undefined) next.exposure = s.exposure === null ? null : validateExposure(s.exposure, defs, (t) => (t === defs.id ? defs : undefined));
  if (s.fields !== undefined) {
    next.exposed = [];
    for (const k of s.fields) {
      const f = defs.fields.find((x) => x.key === k && !x.archivedAt);
      if (!f) throw invalid(`"${k}" isn't a field of ${defs.name}.`, "unknown_reference");
      if (fieldType(f.type).storage === "none") throw invalid(`${f.name} holds no value to show.`);
      if (!next.exposed.includes(f.id)) next.exposed.push(f.id);
    }
  }
  if (s.actions !== undefined) next.actions = [...new Set(s.actions)];
  if (board!.is_reference && next.actions.length) throw invalid("A reference board's records are reached only through a link: clients can't act on them.");
  // A shared form view of this board asking only exposed fields.
  if (s.requestForm !== undefined) {
    if (s.requestForm === null) next.requestView = null;
    else {
      const v = await requestFormView(tx, b.id, { key: s.requestForm });
      if (!v) throw invalid(`"${s.requestForm}" isn't a shared form view of this board.`, "unknown_reference");
      next.requestView = v.id;
    }
  }
  // Checked against the fields this set leaves shown.
  if (s.layout !== undefined) next.layout = s.layout === null ? null : patchLayout(next.layout, s.layout, defs, next.exposed);
  if (next.requestView && next.enabled) {
    const v = await requestFormView(tx, b.id, { id: next.requestView });
    const problems = v ? requestFormProblems(defs, v.form, next.exposed) : ["The request form was archived: pick another."];
    if (problems.length) throw validationError(problems.map((message) => ({ path: ["set", "requestForm"], code: "portal_request_form", message })));
  }

  // Never a field a field rule hides from members: clients see no more than staff.
  if (next.enabled && next.exposed.length) {
    const hidden = await fieldsHiddenFromMembers(tx, ws);
    const refused = next.exposed.filter((id) => hidden.has(id));
    if (refused.length) throw validationError(refused.map((id) => ({
      path: ["set", "fields"], code: "portal_field_hidden",
      message: `${defs.fields.find((f) => f.id === id)?.name ?? "That field"} is hidden from members by the field rule ${hidden.get(id)}, so clients can't be shown it: they never see more than the staff who serve them.`,
    })));
  }
  // What an exposed field reads must be shown too, where it is read.
  const problems = next.enabled ? await exposureIssues(tx, ws, { id: b.id, defs, reference: board!.is_reference, exposed: next.exposed }) : [];
  if (problems.length) throw validationError(problems.map((message) => ({ path: ["set", "fields"], code: "portal_input_hidden", message })));

  await bumpConfigRevision(tx, ws);
  await tx.execute(sql`
    INSERT INTO board_portal (board_id, workspace_id, enabled, exposure, exposed_field_ids, client_actions, request_view_id, layout, updated_at)
    VALUES (${b.id}, ${ws}, ${next.enabled}, ${next.exposure === null ? null : JSON.stringify(next.exposure)}::jsonb,
            ${idArray(next.exposed)}, ${`{${next.actions.join(",")}}`}::text[], ${next.requestView},
            ${next.layout && Object.keys(next.layout).length ? JSON.stringify(next.layout) : null}::jsonb, now())
    ON CONFLICT (board_id) DO UPDATE SET enabled = EXCLUDED.enabled, exposure = EXCLUDED.exposure,
      exposed_field_ids = EXCLUDED.exposed_field_ids, client_actions = EXCLUDED.client_actions,
      request_view_id = EXCLUDED.request_view_id, layout = EXCLUDED.layout, updated_at = now()`);
  // A field's history reaches clients from when it was last exposed on this board. A newly exposed field
  // records the newest record event allocated so far (an edit still in flight included), a field that stays
  // exposed keeps its boundary, and an unexposed one loses it.
  await tx.execute(sql`
    UPDATE board_portal SET exposed_since = (
      SELECT COALESCE(jsonb_object_agg(f::text, CASE WHEN f = ANY(${idArray(wasExposed)}) THEN COALESCE(exposed_since -> f::text, '0')
        ELSE to_jsonb(COALESCE(pg_sequence_last_value(pg_get_serial_sequence('record_event', 'id')::regclass), 0)) END), '{}')
      FROM unnest(exposed_field_ids) f)
    WHERE board_id = ${b.id}`);
  // A change of layout alone changes no record's copy, so the board stays live instead of rebuilding.
  if (Object.keys(s).some((k) => k !== "layout")) await emitProjection(tx, { kind: "board", workspaceId: ws, boardId: b.id, cause: "config" });
  await refreshPortalConfig(tx, ws, [b.id]);
}

/**
 * Called once the flag has changed. What the portal may show is checked again, and the board and every
 * board reading it are rebuilt: a reference row is reached by grants instead of by account.
 */
export async function onBoardReferenceChanged(tx: Tx, ws: Id, boardId: Id): Promise<void> {
  const b = await one<{ object_type_id: Id; is_reference: boolean }>(tx, sql`SELECT object_type_id, is_reference FROM board WHERE id = ${boardId}`);
  const p = await portalRow(tx, boardId);
  if (b!.is_reference && p) {
    if (p.actions.length) throw invalid("A reference board's records are reached only through a link: turn off its client actions first.");
    if (p.enabled) {
      const problems = await exposureIssues(tx, ws, { id: boardId, defs: await loadTypeDefs(tx, b!.object_type_id), reference: true, exposed: p.exposed });
      if (problems.length) throw validationError(problems.map((message) => ({ path: ["reference"], code: "portal_input_hidden", message })));
    }
  }
  await emitProjection(tx, { kind: "board", workspaceId: ws, boardId, cause: "config" });
  await refreshPortalConfig(tx, ws, [boardId]);
}

interface BoardCfg { id: Id; defs: ObjectTypeDef; reference: boolean; exposed: Id[] }

/**
 * A computed field may be exposed only if every input is exposed where it is read, and every link it
 * crosses is same-account or into a reference board. On a reference board, only calculations over the
 * record's own fields: a value drawn from other records can't be blanked for one account alone.
 */
export async function exposureIssues(tx: Tx, ws: Id, board: BoardCfg): Promise<string[]> {
  const out: string[] = [];
  const portals = await rows<{ board_id: Id; object_type_id: Id; reference: boolean; exposed: Id[]; name: string }>(tx, sql`
    SELECT bp.board_id, b.object_type_id, b.is_reference AS reference, bp.exposed_field_ids AS exposed, b.name
    FROM board_portal bp JOIN board b ON b.id = bp.board_id
    WHERE bp.workspace_id = ${ws} AND bp.enabled AND b.archived_at IS NULL AND bp.board_id <> ${board.id}`);
  const boardsOf = async (typeId: Id): Promise<BoardCfg[]> => {
    const own = typeId === board.defs.id ? [board] : [];
    const others = portals.filter((p) => p.object_type_id === typeId);
    const defs = others.length ? await loadTypeDefs(tx, typeId) : null;
    return [...own, ...others.map((p) => ({ id: p.board_id, defs: defs!, reference: p.reference, exposed: p.exposed }))];
  };
  const seen = new Set<string>();
  const need = async (f: FieldDef, boards: BoardCfg[], why: string): Promise<void> => {
    for (const b of boards) {
      if (!b.exposed.includes(f.id)) { out.push(`${why} reads ${f.name}, which ${b.id === board.id ? "this board" : "a board it reads from"} doesn't show clients.`); return; }
    }
    if (isComputed(f)) await check(f, boards);
  };
  const check = async (f: FieldDef, boards: BoardCfg[]): Promise<void> => {
    const k = `${f.id}:${boards.map((b) => b.id).sort().join(",")}`;
    if (seen.has(k)) return;
    seen.add(k);
    const defs = boards[0]!.defs;
    const o = f.options;
    // Each declared input must be shown where it is read, as a formula's references are.
    if (f.type === "ai") {
      for (const ref of o.ai?.inputs ?? []) {
        if (ref === "title") continue;
        const g = defs.fields.find((x) => x.id === ref);
        if (g) await need(g, boards, f.name);
      }
      return;
    }
    if (f.type === "formula") {
      for (const ref of refsOf(o)) {
        if (ref === "title" || ref === "number") continue;
        const g = defs.fields.find((x) => x.id === ref);
        if (g) await need(g, boards, f.name);
      }
      return;
    }
    if (o.via === "self") {
      const sf = o.sourceField && o.sourceField !== "$time" && o.sourceField !== "title" ? defs.fields.find((x) => x.id === o.sourceField) : null;
      if (sf) await need(sf, boards, f.name);
      return;
    }
    if (boards.some((b) => b.reference)) { out.push(`${f.name} draws on other records, which a reference board can't show: a reference record is shared by every client that reaches it.`); return; }
    let srcType: Id | undefined;
    if (o.via === "children") srcType = o.childType;
    else {
      const via = defs.fields.find((x) => x.id === o.via);
      if (!via) { out.push(`${f.name} reads a link that no longer exists.`); return; }
      for (const b of boards) if (!b.exposed.includes(via.id)) { out.push(`${f.name} reads through ${via.name}, which isn't shown to clients.`); return; }
      srcType = o.sourceType ?? via.options.targetObjectTypeId;
      const forward = via.options.inverseOf ? (await loadTypeDefs(tx, srcType!)).fields.find((x) => x.id === via.options.inverseOf) : via;
      const sources = srcType ? await boardsOf(srcType) : [];
      const intoReference = sources.length > 0 && sources.every((b) => b.reference);
      if (!forward?.options.sameAccount && !intoReference)
        out.push(`${f.name} reads through ${via.name}, which isn't a same-account link: it could count another client's records.`);
    }
    if (!srcType) return;
    const sources = await boardsOf(srcType);
    if (!sources.length) { out.push(`${f.name} reads records no client can see (no board of that type is in the portal).`); return; }
    const sf = o.sourceField && o.sourceField !== "$time" && o.sourceField !== "title" ? sources[0]!.defs.fields.find((x) => x.id === o.sourceField) : null;
    if (sf) await need(sf, sources, f.name);
  };
  for (const id of board.exposed) {
    const f = board.defs.fields.find((x) => x.id === id);
    if (f && isComputed(f)) await check(f, [board]);
  }
  return [...new Set(out)];
}

/**
 * A row per enabled, live board and per exposed live field of it: this is all the portal reads of the
 * configuration. Default: every board with portal settings.
 */
export async function refreshPortalConfig(tx: Tx, ws: Id, boardIds?: Id[]): Promise<void> {
  const boards = await rows<{ board_id: Id; object_type_id: Id; name: string; reference: boolean; enabled: boolean; archived: boolean; exposed: Id[]; actions: string[]; request_view_id: Id | null; layout: StoredLayout | null; client: Id | null }>(tx, sql`
    SELECT bp.board_id, b.object_type_id, b.client_account_id AS client, b.name, b.is_reference AS reference, bp.enabled, b.archived_at IS NOT NULL AS archived,
           bp.exposed_field_ids AS exposed, bp.client_actions AS actions, bp.request_view_id, bp.layout
    FROM board_portal bp JOIN board b ON b.id = bp.board_id
    WHERE bp.workspace_id = ${ws} ${boardIds ? sql`AND bp.board_id = ANY(${idArray(boardIds)})` : sql``}`);
  const ids = boardIds ?? boards.map((b) => b.board_id);
  if (!ids.length) return;
  await tx.execute(sql`DELETE FROM portal_field WHERE board_id = ANY(${idArray(ids)})`);
  await tx.execute(sql`DELETE FROM portal_board WHERE board_id = ANY(${idArray(ids)})`);
  for (const b of boards) {
    if (!b.enabled || b.archived) continue;
    const defs = await loadTypeDefs(tx, b.object_type_id);
    let requestForm: Record<string, unknown> | null = null;
    if (b.request_view_id && (b.actions ?? []).includes("request")) {
      const v = await requestFormView(tx, b.board_id, { id: b.request_view_id });
      if (v) {
        const fields = v.form.fields.map((k) => defs.fields.find((f) => f.key === k && !f.archivedAt))
          .filter((f): f is FieldDef => !!f && (b.exposed ?? []).includes(f.id) && (FORM_FIELD_TYPES as readonly string[]).includes(f.type));
        requestForm = {
          heading: v.form.heading, intro: v.form.intro, titleLabel: v.form.titleLabel, submitLabel: v.form.submitLabel, thanks: v.form.thanks,
          fields: fields.map((f) => f.id), required: fields.filter((f) => f.required).map((f) => f.id),
        };
      }
    }
    const fields = defs.fields.filter((f) => (b.exposed ?? []).includes(f.id) && !f.archivedAt && fieldType(f.type).storage !== "none");
    // Under the names clients are meant to see.
    let layout = projectLayout(b.layout, fields);
    // The type's main status once a person has chosen one and clients are shown it; otherwise the first status
    // shown.
    const roles = rolesOf(defs);
    if (!layout?.status && roles.chosen.status && roles.status && fields.some((f) => f.id === roles.status!.id)) layout = { ...(layout ?? {}), status: roles.status.id };
    await tx.execute(sql`
      INSERT INTO portal_board (board_id, workspace_id, object_type_id, name, reference, client_actions, request_form, layout, client_account_id)
      VALUES (${b.board_id}, ${ws}, ${b.object_type_id}, ${b.layout?.name ?? b.name}, ${b.reference}, ${`{${(b.actions ?? []).join(",")}}`}::text[],
              ${requestForm ? JSON.stringify(requestForm) : null}::jsonb, ${layout ? JSON.stringify(layout) : null}::jsonb, ${b.client})`);
    if (!fields.length) continue;
    await tx.execute(sql`
      INSERT INTO portal_field (board_id, field_id, workspace_id, key, name, type, display, position, client_account_id)
      VALUES ${sql.join(fields.map((f) => sql`(${b.board_id}, ${f.id}, ${ws}, ${f.key}, ${b.layout?.labels?.[f.id] ?? f.name}, ${f.type},
        ${JSON.stringify(displayOf(defs, f))}::jsonb, ${f.position}, ${b.client})`), sql`, `)}`);
  }
}

/** And nothing more: no formula, no source, no other field. */
function displayOf(defs: ObjectTypeDef, f: FieldDef): Record<string, unknown> {
  const o = f.options;
  const out: Record<string, unknown> = {};
  if (o.choices) out.choices = o.choices.map((c) => ({ id: c.id, label: c.label, colour: c.colour, ...(c.archived ? { archived: true } : {}) }));
  if (f.type === "status")
    out.stages = (defs.stages.get(f.id) ?? []).map((s) => ({ id: s.id, key: s.key, label: s.label, colour: s.colour, category: s.category, ...(s.archivedAt ? { archived: true } : {}) }));
  if (o.currency) out.currency = o.currency;
  if (o.decimals !== undefined) out.decimals = o.decimals;
  if (o.max !== undefined) out.max = o.max;
  if (o.many !== undefined) out.many = o.many;
  if (o.resultType) out.resultType = o.resultType;
  return out;
}

/**
 * Every other op is display only. A field op counts where that field is exposed or read by the exposure
 * rule.
 */
const BUMPS: ReadonlySet<ConfigOp["op"]> = new Set<ConfigOp["op"]>([
  "archive_field", "restore_field", "convert_field", "archive_object_type", "restore_object_type", "archive_board", "restore_board",
]);

/**
 * In the change set's transaction, preview and apply alike. Every touched portal board has its rendered
 * configuration refreshed; one whose values change shape is bumped with its readers and rebuilt; an
 * exposed calculated field whose formula changed must still pass the exposure check.
 */
export async function portalAfterOps(tx: Tx, ws: Id, ops: ConfigOp[]): Promise<void> {
  const any = await one<{ n: boolean }>(tx, sql`SELECT EXISTS (SELECT 1 FROM board_portal WHERE workspace_id = ${ws}) AS n`);
  if (!any?.n) return;
  const typeKeys = new Set<string>();
  const boardKeys = new Set<string>();
  const bumpTypes = new Set<string>();
  const bumpBoardKeys = new Set<string>();
  const bumpFields: Array<{ type: string; key: string }> = [];
  const formulaFields: Array<{ type: string; key: string }> = [];
  for (const op of ops) {
    if ("objectType" in op && typeof op.objectType === "string" && op.op !== "create_board") typeKeys.add(op.objectType);
    if (op.op === "update_object_type" || op.op === "archive_object_type" || op.op === "restore_object_type") typeKeys.add(op.key);
    if (op.op === "update_board" || op.op === "archive_board" || op.op === "restore_board") boardKeys.add(op.key);
    if (op.op === "update_view" || op.op === "archive_view" || op.op === "restore_view") boardKeys.add(op.board);
    if (BUMPS.has(op.op)) {
      if (op.op === "archive_board" || op.op === "restore_board") bumpBoardKeys.add(op.key);
      else if (op.op === "archive_object_type" || op.op === "restore_object_type") bumpTypes.add(op.key);
      else bumpFields.push({ type: (op as { objectType: string }).objectType, key: (op as { key: string }).key });
    }
    if (op.op === "update_field" && (op.set.formula !== undefined || op.set.ai?.inputs !== undefined)) formulaFields.push({ type: op.objectType, key: op.key });
  }
  if (!typeKeys.size && !boardKeys.size) return;
  const portals = await rows<{ board_id: Id; type_key: string; board_key: string }>(tx, sql`
    SELECT bp.board_id, ot.key AS type_key, b.key AS board_key FROM board_portal bp
    JOIN board b ON b.id = bp.board_id JOIN object_type ot ON ot.id = b.object_type_id
    WHERE bp.workspace_id = ${ws}`);
  const touched = portals.filter((p) => typeKeys.has(p.type_key) || boardKeys.has(p.board_key)).map((p) => p.board_id);
  const bump = portals.filter((p) => bumpTypes.has(p.type_key) || bumpBoardKeys.has(p.board_key)).map((p) => p.board_id);
  // Where it is shown, and where the board's exposure rule reads it: archived, restored or converted, the
  // rule decides differently for every record at once.
  for (const f of bumpFields) {
    for (const r of await rows<{ board_id: Id; shown: boolean; exposure: Condition | null }>(tx, sql`
      SELECT bp.board_id, fd.id = ANY(bp.exposed_field_ids) AS shown, bp.exposure FROM board_portal bp
      JOIN board b ON b.id = bp.board_id JOIN object_type ot ON ot.id = b.object_type_id
      JOIN field fd ON fd.object_type_id = ot.id AND fd.key = ${f.key} AND fd.dropped_at IS NULL
      WHERE bp.workspace_id = ${ws} AND ot.key = ${f.type}`))
      if ((r.shown || exposureFieldKeys(r.exposure).has(f.key)) && !bump.includes(r.board_id)) bump.push(r.board_id);
  }
  for (const boardId of bump) await emitProjection(tx, { kind: "board", workspaceId: ws, boardId, cause: "config" });
  if (touched.length) await refreshPortalConfig(tx, ws, touched);

  const issues: Issue[] = [];
  for (const ff of formulaFields) {
    const exposedOn = await rows<{ board_id: Id; object_type_id: Id; reference: boolean; exposed: Id[] }>(tx, sql`
      SELECT bp.board_id, b.object_type_id, b.is_reference AS reference, bp.exposed_field_ids AS exposed
      FROM board_portal bp JOIN board b ON b.id = bp.board_id JOIN object_type ot ON ot.id = b.object_type_id
      JOIN field f ON f.object_type_id = ot.id AND f.key = ${ff.key} AND f.dropped_at IS NULL
      WHERE bp.workspace_id = ${ws} AND bp.enabled AND ot.key = ${ff.type} AND f.id = ANY(bp.exposed_field_ids)`);
    for (const p of exposedOn) {
      const defs = await loadTypeDefs(tx, p.object_type_id);
      for (const message of await exposureIssues(tx, ws, { id: p.board_id, defs, reference: p.reference, exposed: p.exposed }))
        issues.push({ path: ["operations", ops.findIndex((o) => o.op === "update_field" && o.objectType === ff.type && o.key === ff.key)], code: "portal_input_hidden", message });
    }
  }
  if (issues.length) throw validationError(issues);
}
