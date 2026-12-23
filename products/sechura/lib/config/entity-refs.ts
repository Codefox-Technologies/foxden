import { isUuid } from "./refs";
import { WORKSPACE_SECTIONS } from "./sections";
import type { CoreFile } from "./sections/core";

/**
 * Every place the file names a workspace-level entity by key. A template install namespaces all of them
 * through `mapEntityRefs`, and checks a template names only what it defines. An id is left alone, and so
 * are endpoints (they hold secrets) and fields, stages and views (keyed inside their parent).
 */

export type EntityRefKind =
  | "type" | "board" | "automation" | "approvalPolicy" | "slaPolicy" | "calendar" | "recurrenceRule"
  | "documentTemplate" | "emailTemplate" | "dashboard"
  | "roleBundle" | "accessRule";

export type RefMapper = (kind: EntityRefKind, key: string, where: string) => string;

type O = Record<string, unknown>;
const isObj = (v: unknown): v is O => !!v && typeof v === "object" && !Array.isArray(v);

export function mapCondition(c: unknown, f: RefMapper, where: string): unknown {
  if (Array.isArray(c)) return c.map((x, i) => mapCondition(x, f, `${where}[${i}]`));
  if (!isObj(c)) return c;
  const out: O = Object.fromEntries(Object.entries(c).map(([k, v]) => [k, mapCondition(v, f, `${where}.${k}`)]));
  if (isObj(c.left) && c.left.attr === "board" && "right" in c) {
    const one = (v: unknown) => (typeof v === "string" && !isUuid(v) ? f("board", v, `${where}.right`) : v);
    out.right = Array.isArray(c.right) ? c.right.map(one) : one(c.right);
  }
  return out;
}

function mapAction(a: unknown, f: RefMapper, where: string): unknown {
  if (!isObj(a)) return a;
  const x: O = { ...a };
  const key = (prop: string, kind: EntityRefKind) => {
    if (typeof x[prop] === "string" && !isUuid(x[prop])) x[prop] = f(kind, x[prop] as string, `${where}.${prop}`);
  };
  switch (a.kind) {
    case "move_board": case "duplicate": case "create_linked_record": key("board", "board"); break;
    case "create_record": key("board", "board"); key("objectType", "type"); break;
    case "create_from_rows": key("board", "board"); break;
    case "find_record":
      if (isObj(a.orCreate) && typeof a.orCreate.board === "string" && !isUuid(a.orCreate.board)) x.orCreate = { ...a.orCreate, board: f("board", a.orCreate.board, `${where}.orCreate.board`) };
      break;
    case "start_sla": case "pause_sla": case "resume_sla": case "stop_sla": key("policy", "slaPolicy"); break;
    case "request_approval": key("policy", "approvalPolicy"); break;
    case "render_document": key("template", "documentTemplate"); break;
    case "send_email": key("template", "emailTemplate"); break;
    case "branch":
      x.if = mapCondition(a.if, f, `${where}.if`);
      x.then = Array.isArray(a.then) ? a.then.map((y, i) => mapAction(y, f, `${where}.then[${i}]`)) : a.then;
      x.else = Array.isArray(a.else) ? a.else.map((y, i) => mapAction(y, f, `${where}.else[${i}]`)) : a.else;
      break;
    case "for_each":
      if (isObj(a.over) && typeof a.over.board === "string" && !isUuid(a.over.board)) x.over = { ...a.over, board: f("board", a.over.board, `${where}.over.board`) };
      if (a.where !== undefined) x.where = mapCondition(a.where, f, `${where}.where`);
      x.do = Array.isArray(a.do) ? a.do.map((y, i) => mapAction(y, f, `${where}.do[${i}]`)) : a.do;
      break;
    case "wait_for":
      x.onTimeout = Array.isArray(a.onTimeout) ? a.onTimeout.map((y, i) => mapAction(y, f, `${where}.onTimeout[${i}]`)) : a.onTimeout;
      break;
  }
  return x;
}

function mapAutomationDefinition(def: unknown, f: RefMapper, where: string): unknown {
  if (!isObj(def)) return def;
  const d: O = { ...def };
  if (isObj(def.trigger)) {
    const t: O = { ...def.trigger };
    if ((t.kind === "sla.warning" || t.kind === "sla.breached") && typeof t.policy === "string" && !isUuid(t.policy)) t.policy = f("slaPolicy", t.policy, `${where}.trigger.policy`);
    if (t.kind === "recurrence.due" && typeof t.rule === "string" && !isUuid(t.rule)) t.rule = f("recurrenceRule", t.rule, `${where}.trigger.rule`);
    if (t.kind === "record.field_matches") t.where = mapCondition(t.where, f, `${where}.trigger.where`);
    d.trigger = t;
  }
  if (def.conditions !== undefined) d.conditions = mapCondition(def.conditions, f, `${where}.conditions`);
  if (Array.isArray(def.actions)) d.actions = def.actions.map((a, i) => mapAction(a, f, `${where}.actions[${i}]`));
  return d;
}

const keys = (list: unknown, kind: EntityRefKind, f: RefMapper, where: string) =>
  Array.isArray(list) ? list.map((k, i) => (typeof k === "string" && !isUuid(k) ? f(kind, k, `${where}[${i}]`) : k)) : list;

export function mapEntityRefs(file: CoreFile, f: RefMapper): CoreFile {
  const own = (kind: EntityRefKind, key: string, where: string) => f(kind, key, where);
  // Registered sections rewrite their own references (lib/config/section-io.ts).
  const more = Object.fromEntries(WORKSPACE_SECTIONS.flatMap((s) => {
    const v = (file as Record<string, unknown>)[s.key];
    return s.io?.mapRefs && v !== undefined ? [[s.key, s.io.mapRefs(v, f)]] : [];
  }));
  return {
    ...file,
    ...more,
    types: file.types?.map((t) => ({
      ...t, key: own("type", t.key, `types.${t.key}`),
      ...(t.allowedParents ? { allowedParents: keys(t.allowedParents, "type", f, `types.${t.key}.allowedParents`) as string[] } : {}),
      fields: t.fields?.map((x) => ({
        ...x,
        ...(x.options ? { options: {
          ...x.options,
          ...(x.options.targetBoards ? { targetBoards: keys(x.options.targetBoards, "board", f, `types.${t.key}.${x.key}.targetBoards`) as string[] } : {}),
          ...(x.options.sourceType ? { sourceType: f("type", x.options.sourceType, `types.${t.key}.${x.key}.sourceType`) } : {}),
          ...(x.options.target ? { target: f("type", x.options.target, `types.${t.key}.${x.key}.target`) } : {}),
          ...(x.options.childType ? { childType: f("type", x.options.childType, `types.${t.key}.${x.key}.childType`) } : {}),
        } } : {}),
        stages: x.stages?.map((s) => ({ ...s, ...(s.entryRule !== undefined ? { entryRule: mapCondition(s.entryRule, f, `types.${t.key}.${x.key}.${s.key}.entryRule`) } : {}) })),
      })),
    })),
    boards: file.boards?.map((b) => ({
      ...b, key: own("board", b.key, `boards.${b.key}`), objectType: f("type", b.objectType, `boards.${b.key}.objectType`),
      views: b.views?.map((v) => ({ ...v, definition: mapCondition(v.definition, f, `boards.${b.key}.views.${v.key}`) as typeof v.definition })),
    })),
    calendars: file.calendars?.map((c) => ({ ...c, key: own("calendar", c.key, `calendars.${c.key}`) })),
    approvalPolicies: file.approvalPolicies?.map((p) => ({
      ...p, key: own("approvalPolicy", p.key, `approvalPolicies.${p.key}`), objectType: f("type", p.objectType, `approvalPolicies.${p.key}.objectType`),
      definition: mapCondition(p.definition, f, `approvalPolicies.${p.key}`),
    })),
    slaPolicies: file.slaPolicies?.map((p) => {
      const d = isObj(p.definition) ? { ...p.definition } : p.definition;
      if (isObj(d)) {
        if (isObj(d.match)) d.match = { ...d.match, ...(d.match.boards ? { boards: keys(d.match.boards, "board", f, `slaPolicies.${p.key}.match.boards`) } : {}) };
        if (typeof d.calendar === "string" && !isUuid(d.calendar)) d.calendar = f("calendar", d.calendar, `slaPolicies.${p.key}.calendar`);
      }
      return { ...p, key: own("slaPolicy", p.key, `slaPolicies.${p.key}`), objectType: f("type", p.objectType, `slaPolicies.${p.key}.objectType`), definition: d };
    }),
    documentTemplates: file.documentTemplates?.map((t) => ({ ...t, key: own("documentTemplate", t.key, `documentTemplates.${t.key}`), objectType: f("type", t.objectType, `documentTemplates.${t.key}.objectType`) })),
    emailTemplates: file.emailTemplates?.map((t) => ({ ...t, key: own("emailTemplate", t.key, `emailTemplates.${t.key}`) })),
    recurrenceRules: file.recurrenceRules?.map((r) => {
      const d = isObj(r.definition) ? { ...r.definition } : r.definition;
      if (isObj(d)) {
        if (typeof d.board === "string" && !isUuid(d.board)) d.board = f("board", d.board, `recurrenceRules.${r.key}.board`);
        if (isObj(d.create) && typeof d.create.board === "string" && !isUuid(d.create.board)) d.create = { ...d.create, board: f("board", d.create.board, `recurrenceRules.${r.key}.create.board`) };
        if (typeof d.calendar === "string" && !isUuid(d.calendar)) d.calendar = f("calendar", d.calendar, `recurrenceRules.${r.key}.calendar`);
      }
      return { ...r, key: own("recurrenceRule", r.key, `recurrenceRules.${r.key}`), definition: d };
    }),
    automations: file.automations?.map((a) => ({
      ...a, key: own("automation", a.key, `automations.${a.key}`), objectType: f("type", a.objectType, `automations.${a.key}.objectType`),
      ...(a.boards ? { boards: keys(a.boards, "board", f, `automations.${a.key}.boards`) as string[] } : {}),
      definition: mapAutomationDefinition(a.definition, f, `automations.${a.key}`),
    })),
    dashboards: file.dashboards?.map((d) => ({
      ...d, key: own("dashboard", d.key, `dashboards.${d.key}`),
      widgets: d.widgets.map((w, i) => {
        const def = isObj(w.definition) ? { ...w.definition } : w.definition;
        if (isObj(def) && isObj(def.source)) {
          def.source = { ...def.source, ...(def.source.boards ? { boards: keys(def.source.boards, "board", f, `dashboards.${d.key}.widgets[${i}].boards`) } : {}),
            ...(def.source.filter !== undefined ? { filter: mapCondition(def.source.filter, f, `dashboards.${d.key}.widgets[${i}].filter`) } : {}) };
        }
        return { ...w, definition: def };
      }),
    })),
  };
}

/** A self-contained file's references must stay within these. */
export function definedKeys(file: CoreFile): Record<EntityRefKind, Set<string>> {
  const s = (xs: Array<{ key: string }> | undefined) => new Set((xs ?? []).map((x) => x.key));
  const out: Record<EntityRefKind, Set<string>> = {
    type: s(file.types), board: s(file.boards), automation: s(file.automations), approvalPolicy: s(file.approvalPolicies),
    slaPolicy: s(file.slaPolicies), calendar: s(file.calendars), recurrenceRule: s(file.recurrenceRules),
    documentTemplate: s(file.documentTemplates), emailTemplate: s(file.emailTemplates), dashboard: s(file.dashboards),
    roleBundle: new Set(), accessRule: new Set(),
  };
  for (const sec of WORKSPACE_SECTIONS) {
    const v = (file as Record<string, unknown>)[sec.key];
    if (sec.io?.keyKind && Array.isArray(v)) for (const k of s(v as Array<{ key: string }>)) out[sec.io.keyKind].add(k);
  }
  return out;
}
