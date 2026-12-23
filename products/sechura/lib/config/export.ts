import { sql } from "drizzle-orm";
import { loadSystemPrincipal, systemActor, type Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { listCalendars, slaInputOf } from "@/lib/cfg/read";
import { loadModel, type ModelField } from "@/lib/changesets/model";
import { redactLayout, type CardLayout } from "@/lib/core/card/layout";
import { loadTypeDefs } from "@/lib/core/defs";
import { notifiesOnAssign } from "@/lib/core/roles";
import { StoredDefinition } from "@/lib/core/sla/policy";
import type { Id } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import { loadIdIndex, toFileRefs, type IdIndex } from "./refs";
import { WORKSPACE_SECTIONS } from "./sections";
import type {
  ApprovalPolicyEntryT, AutomationEntryT, BoardEntryT, CalendarEntryT, CoreFile, DashboardEntryT, DocumentTemplateEntryT,
  EmailTemplateEntryT, FieldEntryT, RecurrenceRuleEntryT, SlaPolicyEntryT, TypeEntryT,
} from "./sections/core";
import { WORKSPACE_FILE_FORMAT, type WorkspaceFileV1 } from "./workspace-file";

/**
 * Never a secret: what holds secrets (endpoints, identity providers, signing keys, API keys) is not in the
 * file; an automation names an endpoint by key.
 * Read as a person (`as`), what they can't read is left out as if it didn't exist, with anything that
 * names it. Read with no `as`, everything.
 */

export interface ReadOptions { includeArchived?: boolean; as?: Actor | null }
export interface FileExport { file: WorkspaceFileV1 & CoreFile; warnings: string[] }

const sortByKey = <T extends { key: string }>(xs: T[]) => xs.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
/** Keeps `archived: true` only when set, so an active entry is plain. */
const life = (archived: boolean) => (archived ? { archived: true as const } : {});

/** `YYYY-MM-DDTHH:MM`, as RuleInput takes it. */
function wallClock(at: Date, timeZone: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(at).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

export async function readWorkspaceFile(tx: Tx, ws: Id, opts: ReadOptions = {}): Promise<FileExport> {
  const warnings: string[] = [];
  const keepArchived = opts.includeArchived === true;
  const scope: AccessScope | null = opts.as ? await loadAccessScope(tx, opts.as) : null;
  const model = await loadModel(tx, ws);
  const hiddenBoards = new Set(scope ? model.boards.filter((b) => !scope.grants.has(b.id)).map((b) => b.id) : []);
  // A type kept only on private boards the reader can't see is that owner's.
  const hiddenTypes = new Set(model.types.filter((t) => {
    const bs = model.boards.filter((b) => b.objectType === t.key);
    return bs.some((b) => b.visibility === "private") && bs.every((b) => hiddenBoards.has(b.id));
  }).map((t) => t.key));
  const index = await loadIdIndex(tx, ws, { hiddenBoards });
  const refs = (v: unknown, where: string) => toFileRefs(v, index, (w) => warnings.push(`${w} names something that isn't configuration here (an id kept as it is; it won't mean anything elsewhere).`), where);
  const typeKey = new Map(model.types.map((t) => [t.id, t.key]));
  const fieldById = new Map(model.types.flatMap((t) => t.fields.map((f) => [f.id, { type: t.key, key: f.key }] as const)));
  const shown = (archived: boolean) => keepArchived || !archived;
  const namesHidden = (boardIds: Id[]) => boardIds.some((b) => hiddenBoards.has(b));

  const targets = new Map(model.boards.filter((b) => !hiddenBoards.has(b.id) && shown(b.archived)).map((b) => [b.id, b]));
  const included = (f: ModelField, fields: ModelField[]) => {
    if (!shown(f.archived) || scope?.rules.hidden.has(f.id)) return false;
    if (f.options.targetBoardIds) return f.options.targetBoardIds.some((id) => targets.has(id));
    // A calculation cannot name a source that is absent from this reader's selected boards.
    if (f.options.sourceType) {
      const via = fields.find((field) => field.id === f.options.via);
      return !!via && shown(via.archived) && !scope?.rules.hidden.has(via.id)
        && via.options.targetBoardIds?.some((id) => targets.get(id)?.objectType === typeKey.get(f.options.sourceType!));
    }
    return true;
  };
  const fieldEntry = (t: string, f: ModelField): FieldEntryT => {
    const { targetObjectTypeId, targetBoardIds, sourceType, inverseOf, via, childType, sourceField, choices, participant, formula, notifyOnAssign: _notify,
      expr: _expr, resultType: _resultType, priorSourceTypes: _prior, ...rest } = f.options;
    const fieldKey = (id: unknown) => (typeof id === "string" ? fieldById.get(id)?.key ?? id : id);
    const options: Record<string, unknown> = {
      ...rest,
      ...(targetBoardIds ? { targetBoards: targetBoardIds.flatMap((id) => {
        const board = targets.get(id);
        return board ? [board.key] : [];
      }) } : {}),
      ...(sourceType ? { sourceType: typeKey.get(sourceType) } : {}),
      ...(targetObjectTypeId ? { target: typeKey.get(targetObjectTypeId) ?? targetObjectTypeId } : {}),
      ...(inverseOf ? { inverseOf: fieldKey(inverseOf) } : {}),
      ...(via ? { via: via === "children" || via === "self" ? via : fieldKey(via) } : {}),
      ...(childType ? { childType: typeKey.get(childType) ?? childType } : {}),
      ...(sourceField !== undefined ? { sourceField: sourceField === null || sourceField === "title" || sourceField === "$time" ? sourceField : fieldKey(sourceField) } : {}),
      ...(choices ? { choices: choices.map((c) => ({ label: c.label, colour: c.colour, ...(c.archived ? { archived: true as const } : {}) })) } : {}),
      ...(participant ? { participant: true } : {}),
      // Always said: a new field made without it would tell people.
      ...(f.type === "person" || f.type === "people" ? { notifyOnAssign: notifiesOnAssign(f) } : {}),
      ...(formula ? { formula } : {}),
    };
    const where = `types.${t}.${f.key}`;
    return {
      key: f.key, name: f.name, type: f.type as FieldEntryT["type"],
      ...(f.description ? { description: f.description } : {}),
      ...(f.required ? { required: true } : {}), ...(f.unique ? { unique: true } : {}), ...(f.locked ? { locked: true } : {}),
      position: f.position,
      ...(f.default !== null && f.default !== undefined ? { default: refs(f.default, `${where}.default`) } : {}),
      ...(f.validation ? { validation: f.validation as FieldEntryT["validation"] } : {}),
      ...(Object.keys(options).length ? { options: options as FieldEntryT["options"] } : {}),
      ...(f.stages ? {
        stages: f.stages.filter((s) => shown(s.archived)).map((s) => ({
          key: s.key, label: s.label, colour: s.colour, category: s.category as "open", position: s.position,
          ...(s.entryRule ? { entryRule: refs(s.entryRule, `${where}.${s.key}.entryRule`) } : {}), ...life(s.archived),
        })),
      } : {}),
      ...life(f.archived),
    };
  };
  const types: TypeEntryT[] = model.types.filter((t) => shown(t.archived) && !hiddenTypes.has(t.key)).map((t) => ({
    key: t.key, name: t.name, numberPrefix: t.numberPrefix,
    ...(t.allowedParents.length ? { allowedParents: t.allowedParents } : {}),
    ...(t.settings ? { settings: t.settings } : {}),
    // A field hidden from the reader isn't in their file at all.
    fields: t.fields.filter((f) => included(f, t.fields)).map((f) => fieldEntry(t.key, f)),
    ...life(t.archived),
  }));

  const portable = (ref: string) => !/^[0-9a-f]{8}-/.test(ref);
  // A card names only fields the file carries, so the file imports anywhere.
  const cardForFile = (card: CardLayout, type: string): CardLayout => {
    const inFile = new Set(types.find((t) => t.key === type)?.fields?.map((f) => f.key) ?? []);
    return redactLayout(card, inFile)!;
  };
  const boards: BoardEntryT[] = model.boards.filter((b) => shown(b.archived) && !hiddenBoards.has(b.id) && !hiddenTypes.has(b.objectType)).map((b) => {
    if (!portable(b.owner)) warnings.push(`boards.${b.key}.owner has no email or key, so the file leaves it out.`);
    return {
      key: b.key, name: b.name, objectType: b.objectType, visibility: b.visibility as BoardEntryT["visibility"], editPreset: b.editPreset as BoardEntryT["editPreset"],
      ...(portable(b.owner) ? { owner: b.owner.toLowerCase() } : {}),
      ...(b.description ? { description: b.description } : {}),
      ...(b.card ? { card: cardForFile(b.card, b.objectType) } : {}),
      ...(b.look ? { look: b.look as BoardEntryT["look"] } : {}),
      ...(b.folder ? { folder: b.folder } : {}),
      ...(b.position !== null && b.position !== undefined ? { position: b.position } : {}),
      ...(b.schedule ? { schedule: b.schedule } : {}),
      members: b.members.filter((m) => portable(m.ref)).map((m) => ({ principal: m.ref.toLowerCase(), preset: m.preset as BoardEntryT["editPreset"] })),
      views: model.views.filter((v) => v.board === b.key && shown(v.archived)).map((v) => ({
        key: v.key, name: v.name, kind: v.kind as "table", definition: refs(v.definition, `boards.${b.key}.views.${v.key}`) as never, position: v.position, ...life(v.archived),
      })),
      ...life(b.archived),
    };
  });

  const autoRows = await rows<{ id: Id; key: string; name: string; object_type_id: Id; definition: unknown; archived: boolean; grants: Array<{ board: Id; scope: boolean; preset: string }> | null }>(tx, sql`
    SELECT a.id, a.key, a.name, a.object_type_id, v.definition, a.archived_at IS NOT NULL AS archived,
      (SELECT jsonb_agg(jsonb_build_object('board', g.board_id, 'scope', g.scope, 'preset', g.preset)) FROM automation_grant g WHERE g.automation_id = a.id) AS grants
    FROM automation a JOIN automation_version v ON v.automation_id = a.id AND v.version = a.current_version
    WHERE a.workspace_id = ${ws} ORDER BY a.key`);
  const automations: AutomationEntryT[] = [];
  for (const a of autoRows) {
    const grants = a.grants ?? [];
    if (!shown(a.archived) || namesHidden(grants.map((g) => g.board)) || hiddenTypes.has(typeKey.get(a.object_type_id) ?? "")) continue;
    const scopeBoards = grants.filter((g) => g.scope).map((g) => index.get(g.board) as string).filter(Boolean).sort();
    automations.push({
      key: a.key, name: a.name, objectType: typeKey.get(a.object_type_id)!,
      ...(scopeBoards.length ? { boards: scopeBoards } : {}),
      ...(grants[0] ? { preset: grants[0].preset as AutomationEntryT["preset"] } : {}),
      definition: refs(withoutPolicyVersions(a.definition), `automations.${a.key}`), ...life(a.archived),
    });
  }

  const approvalRows = await rows<{ key: string; name: string; object_type_id: Id; definition: unknown; archived: boolean }>(tx, sql`
    SELECT p.key, p.name, p.object_type_id, v.definition, p.archived_at IS NOT NULL AS archived
    FROM approval_policy p JOIN approval_policy_version v ON v.policy_id = p.id AND v.version = p.current_version
    WHERE p.workspace_id = ${ws} ORDER BY p.key`);
  const approvalPolicies: ApprovalPolicyEntryT[] = approvalRows
    .filter((p) => shown(p.archived) && !hiddenTypes.has(typeKey.get(p.object_type_id) ?? ""))
    .map((p) => ({ key: p.key, name: p.name, objectType: typeKey.get(p.object_type_id)!, definition: refs(p.definition, `approvalPolicies.${p.key}`), ...life(p.archived) }));

  const system = systemActor(await loadSystemPrincipal(tx, ws));
  const calendars: CalendarEntryT[] = (await listCalendars(tx, system, { includeArchived: true }))
    .filter((c) => shown(c.archived))
    .map((c) => ({ key: c.key, name: c.name, ...(c.isDefault ? { isDefault: true } : {}), definition: c.definition, ...life(c.archived) }));
  sortByKey(calendars);

  const slaRows = await rows<{ key: string; name: string; object_type_id: Id; rank: number; definition: unknown; calendar_key: string | null; archived: boolean }>(tx, sql`
    SELECT p.key, p.name, p.object_type_id, p.rank, v.definition, c.key AS calendar_key, p.archived_at IS NOT NULL AS archived
    FROM sla_policy p JOIN sla_policy_version v ON v.policy_id = p.id AND v.version = p.current_version
    LEFT JOIN business_calendar c ON c.id = v.calendar_id
    WHERE p.workspace_id = ${ws} ORDER BY p.key`);
  const allBoards = scope ?? await loadAccessScope(tx, system);
  const slaPolicies: SlaPolicyEntryT[] = [];
  for (const p of slaRows) {
    const def = StoredDefinition.parse(p.definition);
    if (!shown(p.archived) || namesHidden(def.match.boardIds ?? []) || hiddenTypes.has(typeKey.get(p.object_type_id) ?? "")) continue;
    const defs = await loadTypeDefs(tx, p.object_type_id);
    slaPolicies.push({ key: p.key, name: p.name, objectType: defs.key, rank: p.rank, definition: slaInputOf(def, defs, allBoards, p.calendar_key), ...life(p.archived) });
  }

  // A rule about one record is that record's data, not configuration.
  const ruleRows = await rows<{ key: string | null; board_id: Id; source_record_id: Id | null; name: string; rrule: string; dtstart: Date; timezone: string; lead_amount: number; lead_unit: string; calendar_key: string | null; create_spec: Record<string, unknown> | null; active: boolean }>(tx, sql`
    SELECT r.key, r.board_id, r.source_record_id, r.name, r.rrule, r.dtstart, r.timezone, r.lead_amount, r.lead_unit, c.key AS calendar_key, r.create_spec, r.active
    FROM recurrence_rule r LEFT JOIN business_calendar c ON c.id = r.calendar_id WHERE r.workspace_id = ${ws} ORDER BY r.key NULLS LAST, r.name`);
  const recurrenceRules: RecurrenceRuleEntryT[] = [];
  for (const r of ruleRows) {
    const createBoard = typeof r.create_spec?.board === "string" ? r.create_spec.board : null;
    if (!shown(!r.active) || namesHidden([r.board_id, ...(createBoard ? [createBoard] : [])])) continue;
    if (r.source_record_id) continue;
    if (!r.key) { warnings.push(`The recurrence rule "${r.name}" has no key (made before rules had one), so the file leaves it out.`); continue; }
    recurrenceRules.push({
      key: r.key,
      definition: refs({
        board: r.board_id, name: r.name, rrule: r.rrule, dtstart: wallClock(new Date(r.dtstart), r.timezone), timezone: r.timezone,
        lead: { amount: r.lead_amount, unit: r.lead_unit }, ...(r.calendar_key ? { calendar: r.calendar_key } : {}),
        ...(r.create_spec ? { create: r.create_spec } : {}),
      }, `recurrenceRules.${r.key}`),
      ...life(!r.active),
    });
  }

  const docRows = await rows<{ key: string; name: string; object_type_id: Id; body: string | null; css: string | null; page: Record<string, unknown> | null; archived: boolean }>(tx, sql`
    SELECT t.key, t.name, t.object_type_id, v.body, v.css, v.page, t.archived_at IS NOT NULL AS archived
    FROM document_template t LEFT JOIN document_template_version v ON v.template_id = t.id AND v.version = t.current_version
    WHERE t.workspace_id = ${ws} ORDER BY t.key`);
  const documentTemplates: DocumentTemplateEntryT[] = [];
  for (const d of docRows) {
    if (!shown(d.archived) || hiddenTypes.has(typeKey.get(d.object_type_id) ?? "")) continue;
    if (d.body === null) { warnings.push(`The document template "${d.key}" has never been published, so the file leaves it out.`); continue; }
    documentTemplates.push({
      key: d.key, name: d.name, objectType: typeKey.get(d.object_type_id)!, body: d.body,
      ...(d.css ? { css: d.css } : {}), ...(d.page && Object.keys(d.page).length ? { page: d.page } : {}), ...life(d.archived),
    });
  }
  const emailTemplates: EmailTemplateEntryT[] = (await rows<{ key: string; name: string; subject: string; body: string; archived: boolean }>(tx, sql`
    SELECT key, name, subject, body, archived_at IS NOT NULL AS archived FROM email_template WHERE workspace_id = ${ws} ORDER BY key`))
    .filter((t) => shown(t.archived)).map((t) => ({ key: t.key, name: t.name, subject: t.subject, body: t.body, ...life(t.archived) }));

  const dashRows = await rows<{ id: Id; key: string; name: string; owner: string | null; archived: boolean }>(tx, sql`
    SELECT d.id, d.key, d.name, COALESCE(p.email, p.key) AS owner, d.archived_at IS NOT NULL AS archived
    FROM dashboard d JOIN principal p ON p.id = d.owner_id WHERE d.workspace_id = ${ws} AND d.key IS NOT NULL ORDER BY d.key`);
  const dashboards: DashboardEntryT[] = [];
  for (const d of dashRows) {
    if (!shown(d.archived)) continue;
    const ws2 = await rows<{ kind: string; title: string; definition: { source: { boardIds: Id[]; filter: unknown }; stale?: true } & Record<string, unknown> }>(tx, sql`
      SELECT kind, title, definition FROM dashboard_widget WHERE dashboard_id = ${d.id} ORDER BY position, id`);
    if (namesHidden(ws2.flatMap((w) => w.definition.source.boardIds))) continue;
    dashboards.push({
      key: d.key, name: d.name, ...(d.owner ? { owner: d.owner.toLowerCase() } : {}),
      widgets: ws2.map((w) => widgetEntry(w, index, refs, `dashboards.${d.key}`)), ...life(d.archived),
    });
  }

  const more: Record<string, unknown> = {};
  for (const s of WORKSPACE_SECTIONS) {
    if (!s.io) continue;
    const v = await s.io.read(tx, ws, {
      hiddenBoards, includeArchived: keepArchived, refs,
      hiddenTypes: new Set(model.types.filter((t) => hiddenTypes.has(t.key)).map((t) => t.id)),
      hiddenFields: new Set(scope ? scope.rules.hidden.keys() : []),
    });
    if (v !== undefined) more[s.key] = v;
  }
  const file: WorkspaceFileV1 & CoreFile = {
    format: WORKSPACE_FILE_FORMAT, types, boards, calendars, approvalPolicies, slaPolicies, documentTemplates, emailTemplates,
    recurrenceRules, automations, dashboards, ...more,
  };
  return { file, warnings };
}

/** Boards by key (`source.boards`), no per-type compiled filter, no stale mark. */
function widgetEntry(
  w: { kind: string; title: string; definition: { source: { boardIds: Id[]; filter: unknown } } & Record<string, unknown> },
  index: IdIndex, refs: (v: unknown, where: string) => unknown, where: string,
): DashboardEntryT["widgets"][number] {
  const { source, stale: _stale, ...rest } = w.definition;
  const boards = source.boardIds.map((b) => index.get(b)).filter((b): b is string => typeof b === "string");
  return {
    kind: w.kind as DashboardEntryT["widgets"][number]["kind"], title: w.title,
    definition: refs({ ...rest, source: { boards, filter: source.filter ?? null } }, `${where}.${w.title}`),
  };
}

/** The pinned version is this workspace's, not the file's. */
function withoutPolicyVersions(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutPolicyVersions);
  if (!v || typeof v !== "object") return v;
  const o = v as Record<string, unknown>;
  const out = Object.fromEntries(Object.entries(o).map(([k, x]) => [k, withoutPolicyVersions(x)]));
  if (o.kind === "request_approval") delete out.policyVersion;
  return out;
}
