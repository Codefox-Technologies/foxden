import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { requireCapability } from "@/lib/access/capabilities";
import { mapEntityRefs, type EntityRefKind } from "@/lib/config/entity-refs";
import { readWorkspaceFile } from "@/lib/config/export";
import { localKey } from "@/lib/config/keys";
import type { AutomationEntryT, CoreFile, DashboardEntryT, FieldEntryT, ViewEntryT } from "@/lib/config/sections/core";
import { diffDays, zonedParts } from "@/lib/core/capacity/time";
import { listComments, MENTION_RE } from "@/lib/core/card/comments";
import { loadTypeDefs } from "@/lib/core/defs";
import { DomainError } from "@/lib/core/errors";
import { listRecords } from "@/lib/core/query/list";
import type { Id } from "@/lib/core/types";
import { one, rows, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { inPlaceAuthority } from "@/lib/ui/configure";
import { defaultViews, resolveBoard } from "@/lib/ui/board-data";
import { faceOf } from "@/lib/ui/board-look";
import type { Fixtures, SampleComment, SampleRecord } from "@/templates/sample";
import type { TemplateCategory } from "./look";
import { parseTemplateFile } from "./package";
import { saveWorkspaceTemplate, type WorkspaceTemplate } from "./workspace-templates";

/**
 * The board's structure as the person saving it can see it. What would point outside the template (another
 * board, a specific person) is left out and named. Sample records, people and updates go only when asked
 * for; files, the owner and the members never go.
 * Only its owner, or an admin on a board they can open (inPlaceAuthority), may save it.
 */

export interface SaveBoardInput {
  board: string;
  name: string;
  description?: string;
  category: TemplateCategory;
  automations: boolean;
  dashboards: boolean;
  /** Up to 30, or none. */
  samples: false | { people: boolean; updates: boolean };
}

export interface SaveBoardResult { template: WorkspaceTemplate; left: string[] }

const SAMPLE_LIMIT = 30;
const NO_VALUE = new Set(["link", "dependency", "file", "signature", "button", "time_tracking", "formula", "lookup", "rollup", "ai"]);
const DAY = 86_400_000;
const todayUtc = () => Math.floor(Date.now() / DAY);
const daysFrom = (iso: string) => Math.round(Date.parse(iso.length === 10 ? `${iso}T00:00:00Z` : iso) / DAY - todayUtc());

/** Filters, sorts, groupings, settings. */
const namesField = (v: unknown, keys: Set<string>) => [...JSON.stringify(v ?? null).matchAll(/"(?:field|statusField|startField|endField|dependencyField|coverField|personField|dateField|effortField|locationField|rowField|durationField)":"([a-z][a-z0-9_]*)"/g)].some((m) => keys.has(m[1]!));
const namesPerson = (v: unknown) => /"\$(person|agent)"/.test(JSON.stringify(v ?? null));

export async function saveBoardAsTemplate(actor: Actor, input: SaveBoardInput): Promise<SaveBoardResult> {
  requireCapability(actor, "config.propose");
  const name = input.name.trim();
  if (!name) throw new DomainError("validation", "Give the template a name.", { field: "name" });
  const built = await withReadSnapshot((tx) => capture(tx, actor, { ...input, name }));
  const template = await saveWorkspaceTemplate(actor, { file: built.file, fixtures: built.fixtures, source: "board" });
  return { template, left: built.left };
}

async function capture(tx: Tx, actor: Actor, input: SaveBoardInput): Promise<{ file: Record<string, unknown>; fixtures: Fixtures | null; left: string[] }> {
  const { board } = await resolveBoard(tx, actor, input.board);
  if (!(await inPlaceAuthority(tx, actor, board)).board) {
    throw new DomainError("forbidden", "Only the board's owner, or a manager, can save it as a template.");
  }
  const defs = await loadTypeDefs(tx, board.objectTypeId);
  const scope = await loadAccessScope(tx, actor);
  const exp = (await readWorkspaceFile(tx, actor.principal.workspaceId, { as: actor })).file;
  const type = exp.types?.find((t) => t.key === defs.key);
  const source = exp.boards?.find((b) => b.key === board.key);
  if (!type || !source) throw new DomainError("not_found", "That board isn't there any more.");
  const left: string[] = [];

  // What the saver can see, and nothing that reads across to another board.
  const hidden = new Set(defs.fields.filter((f) => scope.rules.hidden.has(f.id)).map((f) => f.key));
  if (hidden.size) left.push(`${hidden.size === 1 ? "A column" : `${hidden.size} columns`} hidden from you`);
  let fields: FieldEntryT[] = (type.fields ?? []).filter((f) => !hidden.has(f.key));
  const drop = (f: FieldEntryT, why: string) => { left.push(`${f.name} (${why})`); fields = fields.filter((x) => x !== f); };
  for (const f of [...fields]) {
    if ((f.type === "link" || f.type === "dependency") && f.options?.target !== type.key) drop(f, "links to another board");
    else if (f.type === "ai") drop(f, "an AI column");
    else if (f.type === "button") drop(f, "a button");
  }
  for (let changed = true; changed;) {
    changed = false;
    const keys = new Set(fields.map((f) => f.key));
    for (const f of [...fields]) {
      const via = f.options?.via as string | undefined;
      const reads = f.type === "formula" ? [...String(f.options?.formula ?? "").matchAll(/\{([a-z][a-z0-9_]*)\}/g)].map((m) => m[1]!).filter((k) => k !== "title" && k !== "number") : [];
      if (((f.type === "lookup" || f.type === "rollup") && via && via !== "self" && (via === "children" || !keys.has(via))) || reads.some((k) => !keys.has(k))) {
        drop(f, "reads a column that isn't in the template");
        changed = true;
      }
    }
  }
  const gone = new Set((type.fields ?? []).map((f) => f.key).filter((k) => !fields.some((f) => f.key === k)));

  // Shared views that still make sense without what went, and name nobody. A board with no saved view takes
  // its synthesised defaults.
  const views: ViewEntryT[] = [];
  const saved = source.views?.length ? source.views
    : defaultViews(board, defs).filter((v) => v.kind === "table" || v.kind === "kanban").map((v) => ({ key: v.key, name: v.name, kind: v.kind, definition: v.definition as ViewEntryT["definition"], position: v.position }));
  for (const v of saved) {
    if (namesField(v.definition, gone) || namesPerson(v.definition)) { left.push(`The ${v.name} view (it uses what was left out)`); continue; }
    const d = v.definition as ViewEntryT["definition"] & { columns?: string[]; form?: { fields: string[] } };
    views.push({ ...v, definition: { ...d, ...(d.columns ? { columns: d.columns.filter((c) => !gone.has(c)) } : {}), ...(d.form ? { form: { ...d.form, fields: d.form.fields.filter((k) => !gone.has(k)) } } : {}) } as never });
  }

  // Belonging to this board alone, when asked for.
  let automations: AutomationEntryT[] = input.automations
    ? (exp.automations ?? []).filter((a) => a.objectType === type.key && (a.boards ?? []).length > 0 && (a.boards ?? []).every((b) => b === board.key)) : [];
  let dashboards: DashboardEntryT[] = input.dashboards
    ? (exp.dashboards ?? []).filter((d) => d.widgets.length > 0 && d.widgets.every((w) => {
      const boards = ((w.definition as { source?: { boards?: string[] } }).source?.boards ?? []);
      return boards.length > 0 && boards.every((b) => b === board.key);
    })) : [];
  for (const a of [...automations]) if (namesPerson(a.definition) || namesField(a.definition, gone)) { left.push(`The automation "${a.name}" (it names a person or a column left out)`); automations = automations.filter((x) => x !== a); }
  for (const d of [...dashboards]) if (namesPerson(d.widgets) || namesField(d.widgets, gone)) { left.push(`The dashboard "${d.name}" (it uses what was left out)`); dashboards = dashboards.filter((x) => x !== d); }

  // A template names its own keys without "tpl.".
  const taken = new Set<string>();
  const plain = (key: string) => { let k = localKey(key); for (let n = 2; taken.has(k); n++) k = `${localKey(key).slice(0, 58)}_${n}`; taken.add(k); return k; };
  for (;;) {
    taken.clear();
    const rename = new Map<string, string>([
      [`type:${type.key}`, plain(type.key)], [`board:${board.key}`, plain(board.key)],
      ...automations.map((a) => [`automation:${a.key}`, plain(a.key)] as [string, string]),
      ...dashboards.map((d) => [`dashboard:${d.key}`, plain(d.key)] as [string, string]),
    ]);
    const outside: string[] = [];
    const core: CoreFile = {
      types: [{ key: type.key, name: type.name, numberPrefix: type.numberPrefix, fields: fields.map((f, i) => ({ ...f, position: i })) }],
      boards: [{
        key: board.key, name: input.name, objectType: type.key, visibility: source.visibility, editPreset: source.editPreset,
        ...(source.description ? { description: source.description } : {}), views: views.map((v, i) => ({ ...v, position: i })),
        // Its folder and place don't go.
        ...(source.look ? { look: source.look } : {}),
      }],
      ...(automations.length ? { automations: automations.map((a) => ({ key: a.key, name: a.name, objectType: a.objectType, boards: a.boards, definition: a.definition })) } : {}),
      ...(dashboards.length ? { dashboards: dashboards.map((d) => ({ key: d.key, name: d.name, widgets: d.widgets })) } : {}),
    };
    const mapped = mapEntityRefs(core, (kind: EntityRefKind, key: string, where: string) => {
      const to = rename.get(`${kind}:${key}`);
      if (to === undefined) outside.push(where);
      return to ?? key;
    });
    if (outside.length) {
      // Keys may hold dots (`tpl.<namespace>.<key>`), so a path is matched by its whole prefix.
      const under = (prefix: string) => outside.some((w) => w === prefix || w.startsWith(`${prefix}.`) || w.startsWith(`${prefix}[`));
      const before = automations.length + dashboards.length + views.length;
      automations = automations.filter((a) => { const hit = under(`automations.${a.key}`); if (hit) left.push(`The automation "${a.name}" (it names another board)`); return !hit; });
      dashboards = dashboards.filter((d) => { const hit = under(`dashboards.${d.key}`); if (hit) left.push(`The dashboard "${d.name}" (it names another board)`); return !hit; });
      for (const v of [...views]) if (under(`boards.${board.key}.views.${v.key}`)) { left.push(`The ${v.name} view (it names another board)`); views.splice(views.indexOf(v), 1); }
      if (automations.length + dashboards.length + views.length < before) continue;
      throw new DomainError("validation", "That board names something outside it that a template can't carry.", { where: outside.slice(0, 5) });
    }
    const description = input.description?.trim() || source.description || `Made from the ${board.name} board.`;
    const file = {
      $schema: "/api/schemas/workspace.config.v1.json", format: "workspace.config.v1",
      template: {
        key: "board_template", name: input.name, version: "1.0.0", description,
        summary: (/^.*?[.!?](\s|$)/.exec(description)?.[0] ?? description).trim().slice(0, 160),
        category: input.category, icon: faceOf(board, defs.name).icon, colour: faceOf(board, defs.name).colour,
      },
      ...mapped,
    };
    parseTemplateFile(file);
    const fixtures = input.samples ? await samplesOf(tx, actor, board.id, defs, new Set(fields.map((f) => f.key)), rename.get(`board:${board.key}`)!, input.samples) : null;
    return { file, fixtures, left };
  }
}

/** Plain values only, people and updates only when asked. */
async function samplesOf(
  tx: Tx, actor: Actor, boardId: Id, defs: Awaited<ReturnType<typeof loadTypeDefs>>, kept: Set<string>, boardKey: string,
  opts: { people: boolean; updates: boolean },
): Promise<Fixtures | null> {
  const list = (await listRecords(tx, actor, { boardIds: [boardId], limit: SAMPLE_LIMIT })).rows;
  if (!list.length) return null;
  const tz = (await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${actor.principal.workspaceId}`))!.timezone;
  const today = zonedParts(Date.now(), tz).day;
  const ids = new Set<Id>();
  if (opts.people) for (const r of list) for (const f of defs.fields) {
    const v = r.values[f.key];
    if (f.type === "person" && typeof v === "string") ids.add(v);
    if (f.type === "people" && Array.isArray(v)) for (const x of v) ids.add(String(x));
  }
  const names = ids.size ? new Map((await rows<{ id: Id; name: string }>(tx, sql`
    SELECT id, COALESCE(name, email, key) AS name FROM principal WHERE workspace_id = ${actor.principal.workspaceId}
      AND id = ANY(ARRAY[${sql.join([...ids].map((i) => sql`${i}`), sql`, `)}]::uuid[])`)).map((p) => [p.id, p.name])) : new Map<Id, string>();
  const cast: Record<string, { name: string }> = {};
  const castKey = new Map<Id, string>();
  const who = (id: string) => {
    const name = names.get(id);
    if (!name) return null;
    if (!castKey.has(id)) { const k = `p${castKey.size + 1}`; castKey.set(id, k); cast[k] = { name }; }
    return { $who: castKey.get(id)! };
  };
  const label = (f: (typeof defs.fields)[number], id: unknown) => f.options.choices?.find((c) => c.id === id)?.label ?? null;

  const records: SampleRecord[] = [];
  const comments: SampleComment[] = [];
  for (const [i, r] of list.entries()) {
    const values: Record<string, unknown> = {};
    for (const f of defs.fields) {
      const v = r.values[f.key];
      if (!kept.has(f.key) || f.archivedAt || NO_VALUE.has(f.type) || v === null || v === undefined || (Array.isArray(v) && !v.length)) continue;
      switch (f.type) {
        case "person": { if (opts.people) { const w = who(String(v)); if (w) values[f.key] = w; } break; }
        case "people": { if (opts.people) { const ws = (v as string[]).map(who).filter(Boolean); if (ws.length) values[f.key] = ws; } break; }
        case "select": { const l = label(f, v); if (l) values[f.key] = l; break; }
        case "multi_select": case "tags": { const ls = (v as string[]).map((x) => label(f, x)).filter(Boolean); if (ls.length) values[f.key] = ls; break; }
        case "date": values[f.key] = { $date: daysFrom(String(v)) }; break;
        case "datetime": {
          // Sample loading applies the day and wall clock separately in the workspace zone.
          const { day, hour, minute } = zonedParts(Date.parse(String(v)), tz);
          const time = [hour, minute].map((n) => String(n).padStart(2, "0")).join(":");
          values[f.key] = { $at: [diffDays(today, day), time] };
          break;
        }
        case "date_range": { const o = v as { start: string; end: string }; values[f.key] = { $range: [daysFrom(o.start), daysFrom(o.end)] }; break; }
        case "location": break; // An address is someone's: never copied into a template
        default: values[f.key] = v;
      }
    }
    const ref = `r${i + 1}`;
    records.push({ ref, board: boardKey, title: r.title, values });
    if (opts.updates) {
      for (const c of (await listComments(tx, actor, r.id)).filter((x) => !x.deletedAt).slice(0, 3)) {
        const body = c.body.replace(MENTION_RE, (_m, id: string) => (opts.people && names.get(id.toLowerCase()) ? `@${names.get(id.toLowerCase())}` : "@someone")).trim();
        if (body) comments.push({ record: ref, body: body.slice(0, 5000) });
      }
    }
  }
  return { people: cast, records, ...(comments.length ? { comments } : {}) };
}
