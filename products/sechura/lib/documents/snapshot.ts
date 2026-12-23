import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { readFile } from "@/lib/core/card/files";
import { hiddenSets } from "@/lib/core/computed/sources";
import { loadTypeDefs } from "@/lib/core/defs";
import { isDomainError } from "@/lib/core/errors";
import { isComputed } from "@/lib/core/fields/registry";
import { getRecord, type RecordView } from "@/lib/core/records/read";
import { loadRecords } from "@/lib/core/records/rows";
import { listBookings } from "@/lib/core/time/bookings";
import { listTimeEntries } from "@/lib/core/time/entries";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { one, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { workspaceName } from "@/lib/in-admin";
import { aiTextOfValues } from "@/lib/ai/step/marks";
import { PlainText, type TemplateValue } from "./template";
import { rolesOf } from "@/lib/core/roles";

/**
 * Gathered BY the triggering principal through `access`: unreadable linked records are absent, never
 * masked, and hidden computed values are null. Only what the template references is gathered, so the
 * reference list (what a later READER must be able to see) is no wider than needed. Values are formatted
 * to text here, in the workspace's locale and timezone.
 */

export const MAX_LINKED_PER_FIELD = 200;
export const MAX_LINKED_TOTAL = 500;
export const MAX_ROWS = 2000;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGES_TOTAL_BYTES = 12 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export interface SnapshotRefs {
  /** The references include the original field of every file, copied ids too. */
  fileFields?: true;
  /**
   * With the source set each computed value had AT RENDER TIME: a reader must be able to see those sources,
   * not whatever the field reads now.
   */
  records: Array<{
    id: Id; computed: string[]; sets?: string[];
    /**
     * Fields the template can show from this record that held a value at render time. A reader from whom a
     * field rule hides any of them doesn't see the document. Absent on older documents: then any hidden field
     * on the type hides it (fail closed).
     */
    fields?: Id[];
  }>;
  /** The AI text it prints, recorded at render: null when none. Absent on older documents. */
  ai?: { evaluated: boolean; fields: string[] } | null;
}

export interface Snapshot {
  data: Record<string, TemplateValue>;
  refs: SnapshotRefs;
  /** Of the canonical JSON of `data`. */
  sha256: string;
}

interface Ctx {
  tx: Tx;
  actor: Actor;
  scope: AccessScope;
  locale: string;
  timeZone: string;
  names: Map<Id, string>;
  refs: Map<Id, Set<string>>;
  /** Record id → source-set ids of the computed values shown from it. */
  sets: Map<Id, Set<string>>;
  /**
   * `all`: a section over a record's `fields` puts every field in scope by its bare key, so the template can
   * print any of them.
   */
  printable: { keys: Set<string>; stage: boolean; all: boolean };
  shown: Map<Id, Set<Id>>;
  /** AI text in them becomes PlainText. */
  contexts: Array<{ id: Id; fields: Record<string, TemplateValue> }>;
  imageBytes: number;
  linked: number;
}

/** Sorted keys, so equal snapshots hash equally. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v instanceof PlainText) return JSON.stringify(String(v)); // Hashed as the text it is
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

export const sha256 = (s: string | Buffer): string => createHash("sha256").update(s).digest("hex");

export async function gatherSnapshot(tx: Tx, actor: Actor, recordId: Id, referenced: Set<string>): Promise<Snapshot> {
  const scope = await loadAccessScope(tx, actor);
  const ws = await one<{ name: string; locale: string; timezone: string }>(tx, sql`
    SELECT name, locale, timezone FROM workspace WHERE id = ${actor.principal.workspaceId}`);
  const ctx: Ctx = {
    tx, actor, scope, locale: ws?.locale ?? "en-GB", timeZone: ws?.timezone ?? "UTC",
    names: new Map(), refs: new Map(), sets: new Map(), contexts: [], imageBytes: 0, linked: 0,
    printable: printableOf(referenced), shown: new Map(),
  };
  // Throws not_found when the principal can't read the record.
  const view = await getRecord(tx, actor, recordId, scope);
  const record = await recordContext(ctx, view, true);

  const links: Record<string, TemplateValue> = {};
  for (const [key, refs] of Object.entries(view.links)) {
    if (!referenced.has(`record.links.${key}`)) continue;
    links[key] = await linkedContexts(ctx, refs.slice(0, MAX_LINKED_PER_FIELD).map((r) => r.id));
  }
  record.links = links;
  record.children = referenced.has("record.children")
    ? await linkedContexts(ctx, view.children.slice(0, MAX_LINKED_PER_FIELD).map((c) => c.id))
    : [];

  // Admin's while it is connected; the stored one stays underneath (lib/in-admin.ts).
  const data: Record<string, TemplateValue> = { record, workspace: { name: ws?.name ? workspaceName(ws.name) : "" } };
  if (referenced.has("time_entries")) {
    const entries = (await listTimeEntries(tx, actor, recordId)).filter((e) => !e.running).slice(0, MAX_ROWS);
    data.time_entries = entries.reverse().map((e) => ({
      person: e.principalName,
      date: formatDate(ctx, e.startedAt.toISOString(), false),
      started_at: formatDate(ctx, e.startedAt.toISOString(), true),
      duration: formatDuration(e.durationS ?? 0),
      hours: ((e.durationS ?? 0) / 3600).toFixed(2),
      note: e.note,
      billable: e.billable ? "Yes" : "",
    }));
  }
  if (referenced.has("bookings")) {
    const bookings = (await listBookings(tx, actor, recordId)).slice(0, MAX_ROWS);
    // A resource record's name is its data: a reader must be able to read it.
    for (const b of bookings) if (b.resource.kind === "record") refRecord(ctx, b.resource.id);
    data.bookings = bookings.map((b) => ({
      resource: b.resource.kind === "person" ? b.resource.name : b.resource.kind === "record" ? `${b.resource.displayId} ${b.resource.title}` : "",
      starts: formatDate(ctx, b.startsAt.toISOString(), true),
      ends: formatDate(ctx, b.endsAt.toISOString(), true),
      note: b.note,
    }));
  }
  await plainAiText(ctx);
  const refs: SnapshotRefs = { fileFields: true, records: [...ctx.refs].map(([id, computed]) => ({
    id, computed: [...computed].sort(), sets: [...(ctx.sets.get(id) ?? [])].sort(), fields: [...(ctx.shown.get(id) ?? [])].sort(),
  })) };
  return { data, refs, sha256: sha256(canonicalJson(data)) };
}

async function linkedContexts(ctx: Ctx, ids: Id[]): Promise<TemplateValue[]> {
  const out: TemplateValue[] = [];
  for (const id of ids) {
    if (ctx.linked >= MAX_LINKED_TOTAL) break;
    let v: RecordView;
    try { v = await getRecord(ctx.tx, ctx.actor, id, ctx.scope); }
    catch (e) { if (isDomainError(e) && e.code === "not_found") continue; throw e; }
    ctx.linked++;
    out.push(await recordContext(ctx, v, false));
  }
  return out;
}

async function recordContext(ctx: Ctx, view: RecordView, main: boolean): Promise<Record<string, TemplateValue>> {
  const rec = view.record;
  const defs = await loadTypeDefs(ctx.tx, rec.objectTypeId);
  const computed = ctx.refs.get(rec.id) ?? new Set<string>();
  ctx.refs.set(rec.id, computed);
  const fields: Record<string, TemplateValue> = {};
  const shown = ctx.shown.get(rec.id) ?? new Set<Id>();
  ctx.shown.set(rec.id, shown);
  const status = rolesOf(defs).status;
  for (const f of defs.fields) {
    if (f.archivedAt) continue;
    // Formatting a link, file or rollup records its dependencies for later readers.
    if (!ctx.printable.all && !ctx.printable.keys.has(f.key) && !(ctx.printable.stage && status?.id === f.id)) continue;
    const raw = rec.values[f.key];
    if (isComputed(f) && raw !== null && raw !== undefined) computed.add(f.key);
    fields[f.key] = await formatField(ctx, defs, f, raw, view);
    if ((ctx.printable.all || ctx.printable.keys.has(f.key)) && fields[f.key] !== "" && fields[f.key] !== null && fields[f.key] !== undefined) shown.add(f.id);
  }
  if (computed.size) await recordSourceSets(ctx, defs, rec.id, rec.values, computed);
  ctx.contexts.push({ id: rec.id, fields });
  // The type's role, else its first status field.
  if (status && ctx.printable.stage && fields[status.key]) shown.add(status.id);
  return {
    id: rec.displayId,
    display_id: rec.displayId,
    title: rec.title,
    number: String(rec.number),
    board: main ? view.board.name : (ctx.scope.boards.get(rec.boardId)?.name ?? ""),
    stage: status ? (fields[status.key] as string) : "",
    created_at: formatDate(ctx, rec.createdAt.toISOString(), true),
    updated_at: formatDate(ctx, rec.updatedAt.toISOString(), true),
    fields,
  };
}

function printableOf(referenced: Set<string>): { keys: Set<string>; stage: boolean; all: boolean } {
  const keys = new Set<string>();
  let stage = false;
  let all = false;
  for (const p of referenced) {
    // A section over `…fields` pushes the fields object, so `{{rate}}` prints it under no `fields.` path.
    if (p.startsWith("#")) {
      if (p.slice(1).split(".").pop() === "fields") all = true;
      continue;
    }
    const parts = p.split(".");
    const i = parts.lastIndexOf("fields");
    if (i >= 0 && parts[i + 1]) keys.add(parts[i + 1]!);
    if (parts[parts.length - 1] === "stage") stage = true;
  }
  return { keys, stage, all };
}

/**
 * AI text prints as text, never as markup: every value that carries it becomes a PlainText, which every
 * tag escapes. Judged on every field of every record in the data, since a section over `fields` reaches
 * any of them.
 */
async function plainAiText(ctx: Ctx): Promise<void> {
  const shown = (v: TemplateValue) => (typeof v === "string" ? v !== "" : Array.isArray(v) && v.length > 0);
  const wanted = new Map<Id, Set<string>>();
  for (const c of ctx.contexts) {
    const keys = Object.keys(c.fields).filter((k) => shown(c.fields[k]));
    if (keys.length) wanted.set(c.id, new Set([...(wanted.get(c.id) ?? []), ...keys]));
  }
  if (!wanted.size) return;
  const ai = await aiTextOfValues(ctx.tx, ctx.actor.principal.workspaceId, wanted);
  if (!ai.size) return;
  const plain = (v: TemplateValue): TemplateValue =>
    typeof v === "string" ? new PlainText(v) : Array.isArray(v) ? v.map((x) => (typeof x === "string" ? new PlainText(x) : x)) : v;
  for (const c of ctx.contexts) for (const k of Object.keys(c.fields)) if (ai.has(`${c.id}:${k}`)) c.fields[k] = plain(c.fields[k]);
}

function refRecord(ctx: Ctx, id: Id): void {
  if (!ctx.refs.has(id)) ctx.refs.set(id, new Set());
}

/**
 * Read from the same row the values came from. If the value changed between the two reads, an id no set
 * can have ("-1") hides the document from everyone rather than vouching for sources it didn't use.
 */
async function recordSourceSets(ctx: Ctx, defs: ObjectTypeDef, id: Id, shown: Record<string, unknown>, keys: Set<string>): Promise<void> {
  const [loaded] = await loadRecords(ctx.tx, defs, [id]);
  const sets = ctx.sets.get(id) ?? new Set<string>();
  ctx.sets.set(id, sets);
  for (const f of defs.fields) {
    if (!keys.has(f.key)) continue;
    const same = loaded && JSON.stringify(loaded.row.values[f.key] ?? null) === JSON.stringify(shown[f.key] ?? null);
    const set = loaded?.sources.get(f.id);
    if (!same) sets.add("-1");
    else if (set) sets.add(set);
  }
}

async function principalName(ctx: Ctx, id: unknown): Promise<string> {
  if (!isUuid(id)) return "";
  if (!ctx.names.has(id)) {
    const p = await one<{ name: string }>(ctx.tx, sql`
      SELECT name FROM principal WHERE id = ${id} AND workspace_id = ${ctx.actor.principal.workspaceId}`);
    ctx.names.set(id, p?.name ?? "");
  }
  return ctx.names.get(id)!;
}

async function teamName(ctx: Ctx, id: unknown): Promise<string> {
  if (!isUuid(id)) return "";
  const t = await one<{ name: string }>(ctx.tx, sql`SELECT name FROM team WHERE id = ${id} AND workspace_id = ${ctx.actor.principal.workspaceId}`);
  return t?.name ?? "";
}

async function formatField(ctx: Ctx, defs: ObjectTypeDef, f: FieldDef, v: unknown, view: RecordView): Promise<TemplateValue> {
  const choice = (id: unknown) => f.options.choices?.find((c) => c.id === id)?.label ?? "";
  switch (f.type) {
    case "status": {
      const stage = defs.stages.get(f.id)?.find((s) => s.key === v || s.id === v);
      return stage?.label ?? "";
    }
    case "select": return choice(v);
    case "multi_select": case "tags": return Array.isArray(v) ? v.map(choice).filter(Boolean) : [];
    case "person": return principalName(ctx, v);
    case "people": return Array.isArray(v) ? (await Promise.all(v.map((x) => principalName(ctx, x)))).filter(Boolean) : [];
    case "team": return teamName(ctx, v);
    case "checkbox": return v === true ? "Yes" : "";
    case "date": return typeof v === "string" ? formatDate(ctx, v, false) : "";
    case "datetime": return typeof v === "string" ? formatDate(ctx, v, true) : "";
    case "date_range": {
      const r = v as { start?: string; end?: string } | null;
      return r?.start ? `${formatDate(ctx, r.start, false)} – ${r.end ? formatDate(ctx, r.end, false) : ""}` : "";
    }
    case "currency": return formatMoney(ctx, v, f.options.currency);
    case "percent": return typeof v === "number" || typeof v === "string" ? `${v}%` : "";
    case "duration": return typeof v === "number" ? formatDuration(v * 60) : "";
    case "link": case "dependency": {
      // The titles of linked records are their data too: a reader must be able to read each one.
      const linked = view.links[f.key] ?? [];
      for (const l of linked) if (!ctx.refs.has(l.id)) ctx.refs.set(l.id, new Set());
      return linked.map((l) => l.title);
    }
    case "file": return fileItems(ctx, v);
    case "location": {
      const loc = v as { address?: string; label?: string } | null;
      return loc?.address ?? loc?.label ?? "";
    }
    case "signature": case "button": case "time_tracking": return "";
    case "formula": case "lookup": case "rollup": case "ai": {
      const rt = f.options.resultType;
      if (v === null || v === undefined) return "";
      if (rt === "label") return choice(v);
      if (rt === "person") return principalName(ctx, v);
      if (rt === "currency") return formatMoney(ctx, v, f.options.currency);
      if (rt === "date") return typeof v === "string" ? formatDate(ctx, v, false) : "";
      if (rt === "datetime") return typeof v === "string" ? formatDate(ctx, v, true) : "";
      if (rt === "checkbox") return v === true ? "Yes" : "";
      return String(v);
    }
    default:
      return v === null || v === undefined ? "" : typeof v === "object" ? "" : String(v);
  }
}

/** Images become data: URIs: the renderer fetches nothing. */
async function fileItems(ctx: Ctx, v: unknown): Promise<TemplateValue[]> {
  if (!Array.isArray(v)) return [];
  const out: TemplateValue[] = [];
  for (const id of v) {
    if (!isUuid(id)) continue;
    let file;
    try { file = await readFile(ctx.tx, ctx.actor, id); }
    catch (e) { if (isDomainError(e) && e.code === "not_found") continue; throw e; }
    // A file field can hold any file id, so the file's OWN record and field are references too.
    refRecord(ctx, file.recordId);
    if (file.fieldId) {
      if (!ctx.shown.has(file.recordId)) ctx.shown.set(file.recordId, new Set());
      ctx.shown.get(file.recordId)!.add(file.fieldId);
    }
    const image = IMAGE_TYPES.has(file.contentType) && file.sizeBytes <= MAX_IMAGE_BYTES
      && ctx.imageBytes + file.sizeBytes <= MAX_IMAGES_TOTAL_BYTES;
    if (image) ctx.imageBytes += file.sizeBytes;
    out.push({
      name: file.name,
      content_type: file.contentType,
      image: image ? "Yes" : "",
      data_uri: image ? `data:${file.contentType};base64,${file.bytes.toString("base64")}` : "",
    });
  }
  return out;
}

function formatDate(ctx: Ctx, iso: string, withTime: boolean): string {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00Z`) : new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(ctx.locale, {
    day: "numeric", month: "short", year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit", timeZone: ctx.timeZone } : { timeZone: "UTC" }),
  }).format(d);
}

function formatMoney(ctx: Ctx, v: unknown, currency: string | undefined): string {
  const minor = typeof v === "number" ? v : typeof v === "string" && /^-?\d+$/.test(v) ? Number(v) : null;
  if (minor === null) return "";
  try {
    const fmt = new Intl.NumberFormat(ctx.locale, { style: "currency", currency: currency ?? "GBP" });
    const digits = fmt.resolvedOptions().maximumFractionDigits ?? 2;
    return fmt.format(minor / 10 ** digits);
  } catch {
    return String(minor);
  }
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
}

/**
 * Every referenced record readable, and every computed value's RENDER-TIME source set visible. Refs
 * without sets fail closed.
 */
export async function canSeeRefs(tx: Tx, actor: Actor, refs: SnapshotRefs, scope?: AccessScope): Promise<boolean> {
  const s = scope ?? (await loadAccessScope(tx, actor));
  const sets: string[] = [];
  const legacyFiles = new Map<Id, Id[]>();
  let showsFile = false, hiddenFile = false;
  for (const r of refs.records) {
    if (!isUuid(r.id)) return false;
    let v: RecordView;
    try { v = await getRecord(tx, actor, r.id, s); }
    catch (e) { if (isDomainError(e) && e.code === "not_found") return false; throw e; }
    // Hidden from the reader by a field rule.
    if (s.rules.hidden.size) {
      if (r.fields ? r.fields.some((f) => s.rules.hidden.has(f)) : [...s.rules.hidden.values()].includes(v.record.objectTypeId)) return false;
      // Older PDFs saved a copied file's source record without its field. If a shown file might come from a
      // hidden field, only a new render can prove it safe.
      if (!refs.fileFields) {
        const type = v.record.objectTypeId;
        if (!legacyFiles.has(type)) {
          const defs = await loadTypeDefs(tx, type);
          legacyFiles.set(type, defs.fields.filter((f) => f.type === "file").map((f) => f.id));
        }
        for (const id of legacyFiles.get(type)!) {
          if (!r.fields || r.fields.includes(id)) showsFile = true;
          if (s.rules.hidden.has(id)) hiddenFile = true;
        }
        if (showsFile && hiddenFile) return false;
      }
    }
    if (r.computed.length && !r.sets) return false;
    for (const id of r.sets ?? []) {
      if (!/^-?\d{1,19}$/.test(id)) return false;
      sets.push(id);
    }
  }
  return (await hiddenSets(tx, s, sets)).size === 0;
}
