import postgres from "postgres";
import { sql } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import { createRecord } from "@/lib/core/records/commands";
import { loadTypeDefs } from "@/lib/core/defs";
import { fieldType, isComputed } from "@/lib/core/fields/registry";
import { loadRecords, type LoadedRecord } from "@/lib/core/records/rows";
import type { Condition } from "@/lib/core/query/ast";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { rows, withCommandTx } from "@/lib/db/tx";
import { adminSql } from "@/lib/test/db";
import { drainJobs } from "@/lib/test/jobs";
import { defsOf, makeBoard, makeClient, makeType, run } from "@/lib/test/factories";
import type { PortalActor } from "../contract";
import type { ProjectedLayout } from "../layout";
import { PORTAL_TABLES, type PortalTable } from "../policy";
import { configure, forceAccount, world, type World } from "../test-support";

/**
 * Everything here reads as wl_portal by direct SQL and judges what it read against the base tables, never
 * against the projection's own code: import nothing from lib/portal/projection.ts.
 */

export const STRANGER = "00000000-0000-4000-8000-0000000000aa";

const g = globalThis as unknown as { __lkPortal?: ReturnType<typeof postgres> };

export function portalSql(): ReturnType<typeof postgres> {
  return (g.__lkPortal ??= postgres(process.env.PORTAL_DATABASE_URL!, { max: 2, prepare: false, onnotice: () => {} }));
}
export async function endPortalSql(): Promise<void> {
  const p = g.__lkPortal;
  g.__lkPortal = undefined;
  await p?.end({ timeout: 5 });
}

export interface Settings { account?: string | null; workspace?: string | null }

/**
 * Set the way withPortalRead sets them (this transaction only). `undefined`/`null` leaves a setting
 * missing. `readOnly` mirrors the portal's own transaction; off, it shows what the grants alone allow.
 */
export async function asPortal<T>(s: Settings, fn: (q: postgres.TransactionSql) => Promise<T>, opts: { readOnly?: boolean } = {}): Promise<T> {
  return portalSql().begin(opts.readOnly ? "ISOLATION LEVEL REPEATABLE READ READ ONLY" : "ISOLATION LEVEL REPEATABLE READ", async (q) => {
    if (s.account !== undefined && s.account !== null) await q`SELECT set_config('app.client_account_id', ${s.account}, true)`;
    if (s.workspace !== undefined && s.workspace !== null) await q`SELECT set_config('app.workspace_id', ${s.workspace}, true)`;
    return fn(q);
  }) as Promise<T>;
}

/** Or "ok". */
export async function sqlState(p: Promise<unknown>): Promise<string> {
  try { await p; return "ok"; } catch (e) { return (e as { code?: string }).code ?? `no code: ${String(e)}`; }
}

/** From the actual grants, table- and column-level. */
export async function readableColumns(): Promise<Record<string, string[]>> {
  const r = await adminSql()`
    SELECT table_name, array_agg(column_name::text ORDER BY column_name) AS cols FROM information_schema.column_privileges
    WHERE grantee = 'wl_portal' AND privilege_type = 'SELECT' AND table_schema = 'public' GROUP BY table_name`;
  return Object.fromEntries(r.map((x) => [x.table_name as string, x.cols as string[]]));
}

export type Seen = Record<PortalTable, Array<Record<string, unknown>>>;

export async function seenAs(s: Settings): Promise<Seen> {
  const cols = await readableColumns();
  return asPortal(s, async (q) => {
    const out = {} as Seen;
    for (const t of PORTAL_TABLES) {
      const c = (cols[t] ?? []).map((x) => `"${x}"`).join(", ");
      out[t] = c ? [...(await q.unsafe(`SELECT ${c} FROM ${t}`))].map((r) => ({ ...r })) : [];
    }
    return out;
  }, { readOnly: true });
}

/** Everything but the three workspace leaves. */
export const DATA_TABLES = ["portal_record", "portal_value", "portal_link", "portal_reference_grant", "portal_event_field", "portal_comment",
  "portal_approval"] as const;
export const dataRowCount = (s: Seen) => DATA_TABLES.reduce((n, t) => n + s[t].length, 0);

export interface Rich extends World {
  /** A second account's contact and a workspace with nothing shared. */
  cb2: PortalActor;
  order: ObjectTypeDef;
  boards: Record<string, Id>;
}

/**
 * lib/portal/test-support.ts's world plus what a leak suite needs:
 * - `orders`, a second board linking the catalogue, so a reference row can be held by two source boards at
 * once;
 * - `jobs2`, a second portal board of the job type that shows notes but NOT hours;
 * - `unit_price`, a lookup into the catalogue;
 * - `related`, a plain (not same-account) job-to-job link, exposed.
 */
export async function richWorld(): Promise<Rich> {
  const w = await world();
  const order = await makeType(w.seed, "order", "ORD", [{ key: "ref", name: "Ref", type: "text" }]);
  await makeBoard(w.seed, order.id, "orders");
  await makeBoard(w.seed, w.job.id, "jobs2");
  await configure(w.seed.admin,
    { op: "create_field", objectType: "order", key: "products", name: "Products", type: "link", options: { target: "product" } },
    { op: "create_field", objectType: "job", key: "unit_price", name: "Unit price", type: "lookup", options: { via: "products", sourceField: "price" } },
    { op: "create_field", objectType: "job", key: "related", name: "Related", type: "link", options: { target: "job" } },
    { op: "create_field", objectType: "product", key: "listed", name: "Listed", type: "checkbox" },
  );
  await configure(w.seed.admin,
    { op: "set_board_portal", board: "catalogue", set: { exposure: { op: "eq", left: { field: "listed" }, right: true } } },
    { op: "set_board_portal", board: "jobs", set: { fields: ["notes", "hours", "status", "owner", "site", "products", "unit_price", "related"] } },
    { op: "set_board_portal", board: "jobs2", set: { enabled: true, exposure: { op: "eq", left: { field: "client_visible" }, right: true }, fields: ["notes"] } },
    { op: "set_board_portal", board: "orders", set: { enabled: true, exposure: { all: [] }, fields: ["ref", "products"] } },
  );
  const cb2 = (await makeClient(w.seed, w.b, { name: "Bea at Bolt" })).portal;
  const boards = Object.fromEntries((await adminSql()`SELECT key, id FROM board WHERE workspace_id = ${w.seed.workspaceId}`).map((b) => [b.key as string, b.id as Id]));
  return { ...w, job: await defsOf(w.job.id), site: await defsOf(w.site.id), product: await defsOf(w.product.id), order: await defsOf(order.id), cb2, boards };
}

/**
 * `account` null: a reference row, an orphan. Created with its account, so its same-account links are
 * checked against it.
 */
export async function rec(w: World, board: string, title: string, values: Record<string, unknown>, account: { id: Id } | null): Promise<Id> {
  return (await run(w.seed.admin, (ctx) => createRecord(ctx, { board, title, values, ...(account ? { clientAccount: account.id } : {}) }))).id;
}

/**
 * A state the same-account rule forbids: made legally as `via`'s, then moved by `forceAccount` (no check).
 * The projection must hold whatever the rule.
 */
export async function recAcross(w: World, board: string, title: string, values: Record<string, unknown>, account: { id: Id }, via: { id: Id }): Promise<Id> {
  const id = await rec(w, board, title, values, via);
  await forceAccount(w.seed, id, account.id);
  return id;
}

export { drainJobs };

interface BoardTruth { id: Id; typeId: Id; reference: boolean; archived: boolean; enabled: boolean; exposure: Condition | null; exposed: Id[]; exposedSince: Record<Id, number>; live: number | null; client: Id | null }

/** Anything else fails loudly rather than pass silently. */
function exposes(c: Condition | null, r: LoadedRecord, defs: ObjectTypeDef): boolean {
  if (c === null) return false;
  if ("all" in c) return c.all.every((x) => exposes(x, r, defs));
  if ("any" in c) return c.any.some((x) => exposes(x, r, defs));
  if ("not" in c) return !exposes(c.not, r, defs);
  if ("op" in c && c.op === "eq" && "field" in c.left) {
    const f = defs.fields.find((x) => x.key === (c.left as { field: string }).field && !x.archivedAt);
    if (!f) return false; // A rule over an archived field exposes nothing (fail closed)
    return isDeepStrictEqual(r.stored.get(f.id) ?? null, c.right);
  }
  throw new Error(`leak suite: no reference evaluator for ${JSON.stringify(c)}`);
}

const valueFieldsOn = (b: BoardTruth, defs: ObjectTypeDef): FieldDef[] =>
  defs.fields.filter((f) => b.exposed.includes(f.id) && !f.archivedAt && fieldType(f.type).storage !== "none" && fieldType(f.type).storage !== "link");
const linkFieldsOn = (b: BoardTruth, defs: ObjectTypeDef): FieldDef[] =>
  defs.fields.filter((f) => b.exposed.includes(f.id) && !f.archivedAt && fieldType(f.type).storage === "link");

/**
 * What every account, a stranger and no setting at all read as wl_portal, judged against the base tables:
 * exposed records and fields only, every link and grant a real edge, history and comments from the account
 * boundary on, every computed value's sources in the account's sight, no computed history, and nothing
 * from a board that is updating. Returns the violations; a test asserts none.
 */
export async function leakViolations(workspaceId: Id): Promise<string[]> {
  const out: string[] = [];
  const admin = adminSql();
  const boards = new Map<Id, BoardTruth>((await admin`
    SELECT b.id, b.object_type_id, b.is_reference, b.archived_at IS NOT NULL AS archived, COALESCE(bp.enabled, false) AS enabled,
           bp.exposure, COALESCE(bp.exposed_field_ids, '{}') AS exposed, COALESCE(bp.exposed_since, '{}') AS exposed_since, gen.live,
           b.client_account_id AS client
    FROM board b LEFT JOIN board_portal bp ON bp.board_id = b.id LEFT JOIN portal_generation gen ON gen.board_id = b.id
    WHERE b.workspace_id = ${workspaceId}`).map((b) => [b.id as Id, {
      id: b.id as Id, typeId: b.object_type_id as Id, reference: b.is_reference as boolean, archived: b.archived as boolean,
      enabled: b.enabled as boolean, exposure: (b.exposure as Condition | null) ?? null, exposed: (b.exposed as Id[]) ?? [],
      exposedSince: (b.exposed_since as Record<Id, number>) ?? {},
      live: b.live === null ? null : Number(b.live),
      client: (b.client as Id | null) ?? null,
    }]));
  const accounts = (await admin`SELECT id FROM client_account WHERE workspace_id = ${workspaceId} ORDER BY id`).map((r) => r.id as Id);

  // Base records, as the app holds them.
  const typeIds = (await admin`SELECT id FROM object_type WHERE workspace_id = ${workspaceId}`).map((r) => r.id as Id);
  const defsOfType = new Map<Id, ObjectTypeDef>();
  const base = new Map<Id, LoadedRecord>();
  await withCommandTx(async (tx) => {
    for (const t of typeIds) {
      const defs = await loadTypeDefs(tx, t);
      defsOfType.set(t, defs);
      const ids = (await rows<{ id: Id }>(tx, sql`SELECT id FROM record_index WHERE object_type_id = ${t}`)).map((r) => r.id);
      for (const r of await loadRecords(tx, defs, ids)) base.set(r.row.id, r);
    }
  });
  const edges = await admin`SELECT field_id, from_record, to_record FROM record_link WHERE workspace_id = ${workspaceId}`;
  const hasEdge = (field: Id, from: Id, to: Id) => edges.some((e) => e.field_id === field && e.from_record === from && e.to_record === to);
  const accountSince = new Map((await admin`
    SELECT e.record_id, max(e.id)::text AS since FROM record_event e JOIN record_event_field ef ON ef.event_id = e.id
    WHERE e.workspace_id = ${workspaceId} AND ef.attr = 'client_account_id' GROUP BY e.record_id`).map((r) => [r.record_id as Id, Number(r.since)]));
  const comments = new Map((await admin`SELECT id, record_id, visibility, event_id::text AS event_id, deleted_at FROM comment WHERE workspace_id = ${workspaceId}`)
    .map((c) => [c.id as Id, c]));
  const setRecords = new Map<string, Array<{ record_id: Id; object_type_id: Id }>>();
  const setFields = new Map<string, Array<{ field_id: Id; object_type_id: Id }>>();
  for (const r of await admin`SELECT set_id::text AS s, record_id, object_type_id FROM computed_source_record m JOIN computed_source_set cs ON cs.id = m.set_id WHERE cs.workspace_id = ${workspaceId}`)
    setRecords.set(r.s as string, [...(setRecords.get(r.s as string) ?? []), { record_id: r.record_id as Id, object_type_id: r.object_type_id as Id }]);
  for (const r of await admin`SELECT sf.set_id::text AS s, sf.field_id, f.object_type_id FROM computed_source_field sf JOIN field f ON f.id = sf.field_id WHERE f.workspace_id = ${workspaceId}`)
    setFields.set(r.s as string, [...(setFields.get(r.s as string) ?? []), { field_id: r.field_id as Id, object_type_id: r.object_type_id as Id }]);
  const knownSets = new Set((await admin`SELECT id::text AS s FROM computed_source_set WHERE workspace_id = ${workspaceId}`).map((r) => r.s as string));
  // wl_portal can't read these columns; keyed by the row's readable identity.
  const valueSets = new Map((await admin`SELECT record_id, generation, field_id, source_set::text AS s FROM portal_value WHERE source_set IS NOT NULL`)
    .map((v) => [`${v.record_id}:${v.generation}:${v.field_id}`, v.s as string]));
  const approvalTruth = new Map((await admin`SELECT id, record_id FROM approval WHERE workspace_id = ${workspaceId}`).map((a) => [a.id as Id, a.record_id as Id]));
  const asked = new Set((await admin`
    SELECT DISTINCT s.approval_id, s.principal_id FROM approval_assignment s JOIN approval a ON a.id = s.approval_id
    WHERE a.workspace_id = ${workspaceId} AND s.requested_at IS NOT NULL AND s.principal_id IS NOT NULL`).map((x) => `${x.approval_id}:${x.principal_id}`));
  const contacts = new Map((await admin`SELECT id, client_account_id FROM principal WHERE workspace_id = ${workspaceId} AND kind = 'client'`)
    .map((p) => [p.id as Id, p.client_account_id as Id]));
  // And whether they've read it. A status change is keyed `<principal>:e<event>`.
  const notices = new Map((await admin`
    SELECT n.principal_id, n.comment_id, n.event_id::text AS event_id, n.read_at FROM portal_notice n WHERE n.workspace_id = ${workspaceId}`)
    .map((n) => [`${n.principal_id}:${n.comment_id ?? `e${n.event_id}`}`, { read: n.read_at !== null }]));
  const eventTruth = new Map((await admin`
    SELECT ef.id::text AS ef, ef.event_id::text AS e, e.record_id, ef.field_id, ef.attr FROM record_event_field ef JOIN record_event e ON e.id = ef.event_id
    WHERE e.workspace_id = ${workspaceId}`).map((x) => [x.ef as string, x]));

  const updating = [...boards.values()].filter((b) => b.enabled && b.live === null).map((b) => b.id);
  // A record on a board that is itself mid-rebuild can't be judged until that board publishes. The tests
  // judge again once everything published.
  const pending = (id: Id) => { const r = base.get(id); return !!r && updating.includes(r.row.boardId); };

  for (const account of [...accounts, STRANGER, null]) {
    const who = account === null ? "no setting" : account === STRANGER ? "a stranger" : `account ${account}`;
    const seen = await seenAs({ account, workspace: workspaceId });
    // In any of the three workspace tables.
    for (const t of ["portal_generation", "portal_board", "portal_field"] as const) for (const x of seen[t]) {
      const client = boards.get(x.board_id as Id)?.client;
      if (client && client !== account) out.push(`${who} reads ${t} of board ${x.board_id as string}, which is ${client}'s`);
    }
    if (account === null || account === STRANGER) {
      for (const t of DATA_TABLES) if (seen[t].length) out.push(`${who} reads ${seen[t].length} row(s) of ${t}`);
      continue;
    }
    const records = new Map(seen.portal_record.map((r) => [r.record_id as Id, r]));
    const bad = (what: string) => out.push(`${who}: ${what}`);

    /** For record `rid` (own board `boardId`, type `typeId`). */
    const sourcesOk = (set: string | null, rid: Id, boardId: Id, typeId: Id, isReference: boolean, what: string) => {
      if (!set) return;
      if (!knownSets.has(set)) return bad(`${what} is shown with an unknown source set`);
      const recs = setRecords.get(set) ?? [];
      if (isReference && recs.length) return bad(`${what} on a reference row is drawn from ${recs.length} other record(s)`);
      for (const m of recs) {
        const s = records.get(m.record_id);
        if (!s && !pending(m.record_id)) return bad(`${what} is shown, but its source ${m.record_id} isn't in the account's sight`);
      }
      for (const sf of setFields.get(set) ?? []) {
        if (sf.object_type_id === typeId && !boards.get(boardId)!.exposed.includes(sf.field_id)) return bad(`${what} reads field ${sf.field_id}, unexposed on its own board`);
        for (const m of recs.filter((x) => x.object_type_id === sf.object_type_id && records.has(x.record_id))) {
          const sb = records.get(m.record_id)!.board_id as Id;
          if (!boards.get(sb)!.exposed.includes(sf.field_id)) return bad(`${what} reads field ${sf.field_id} of ${m.record_id}, unexposed on that source's board`);
        }
      }
      void rid;
    };

    for (const t of DATA_TABLES) for (const r of seen[t]) {
      const b = boards.get((t === "portal_reference_grant" ? r.source_board_id : r.board_id) as Id);
      if (b && updating.includes(b.id)) bad(`${t} row of updating board ${b.id} is readable (ruling 78)`);
    }

    // A board's layout names only fields the board shows.
    for (const pb of seen.portal_board) {
      const b = boards.get(pb.board_id as Id);
      const l = pb.layout as ProjectedLayout | null;
      if (!b || !l) continue;
      const named = [...(l.list ?? []), ...(l.cards ?? []), ...(l.linked ?? []), ...(l.details ?? []), ...(l.status ? [l.status] : []), ...(l.kanban && l.kanban !== "off" ? [l.kanban] : [])];
      for (const id of named) if (!b.exposed.includes(id)) bad(`board ${b.id}'s layout names field ${id}, which it doesn't show`);
    }

    for (const r of seen.portal_record) {
      const rid = r.record_id as Id;
      const truth = base.get(rid);
      const b = boards.get(r.board_id as Id);
      if (!truth || !b) { bad(`record ${rid} has no base record or board`); continue; }
      const defs = defsOfType.get(b.typeId)!;
      const at = `record ${rid} (${truth.row.title})`;
      if (truth.row.boardId !== b.id) bad(`${at} is shown on board ${b.id} but sits on ${truth.row.boardId}`);
      if (truth.row.clientHidden) bad(`${at} is hidden from its client and still shown`);
      if (b.client && b.client !== account) bad(`${at} is shown on another client's board`);
      if (!b.enabled || b.archived) bad(`${at} is shown from a board without a live portal`);
      if (truth.row.archivedAt) bad(`${at} is archived and still shown`);
      if (r.reference) {
        if (!b.reference) bad(`${at} is read as a reference row on a board that isn't one`);
        if (!seen.portal_reference_grant.some((x) => x.record_id === rid)) bad(`${at}, a reference row, is readable without a grant`);
      } else {
        if (b.reference) bad(`${at} is an account row on a reference board`);
        if (truth.row.clientAccountId !== account || r.client_account_id !== account) bad(`${at} belongs to ${truth.row.clientAccountId}`);
      }
      if (!exposes(b.exposure, truth, defs)) bad(`${at} doesn't match its board's exposure rule`);
      if (r.title !== truth.row.title) bad(`${at} shows a stale title "${String(r.title)}"`);
      const allowed = new Set(valueFieldsOn(b, defs).map((f) => f.id));
      const values = r.values as Record<string, unknown>;
      for (const k of Object.keys(values)) if (!allowed.has(k)) bad(`${at} carries unexposed field ${k}`);
      for (const f of valueFieldsOn(b, defs)) {
        const v = values[f.id] ?? null;
        if (isComputed(f)) {
          if (v !== null) sourcesOk(r.reference ? (truth.sources.get(f.id) ?? null) : (valueSets.get(`${rid}:${r.generation}:${f.id}`) ?? "missing"), rid, b.id, b.typeId, !!r.reference, `${at}'s ${f.key}`);
        } else if (["text", "number", "checkbox"].includes(f.type) && !isDeepStrictEqual(v, truth.stored.get(f.id) ?? null)) {
          bad(`${at}'s ${f.key} reads ${JSON.stringify(v)}, the record holds ${JSON.stringify(truth.stored.get(f.id) ?? null)}`);
        }
      }
    }

    for (const v of seen.portal_value) {
      const r = records.get(v.record_id as Id);
      const at = `value ${v.record_id}/${v.field_id}`;
      if (!r || r.generation !== v.generation || r.board_id !== v.board_id || r.client_account_id !== v.client_account_id) { bad(`${at} has no matching record row`); continue; }
      const b = boards.get(v.board_id as Id)!;
      const defs = defsOfType.get(b.typeId)!;
      const f = valueFieldsOn(b, defs).find((x) => x.id === v.field_id);
      if (!f) { bad(`${at} is an unexposed field`); continue; }
      const inRow = (r.values as Record<string, unknown>)[f.id] ?? null;
      if (!isDeepStrictEqual(v.value ?? null, inRow)) bad(`${at} reads ${JSON.stringify(v.value)} while the record row reads ${JSON.stringify(inRow)}`);
      if (v.value === null && [v.v_text, v.v_number, v.v_time, v.v_bool, v.v_refs].some((x) => x !== null)) bad(`${at} is blank but a typed column still holds its value`);
      if (isComputed(f) && v.value !== null) sourcesOk(valueSets.get(`${v.record_id}:${v.generation}:${f.id}`) ?? "missing", v.record_id as Id, b.id, b.typeId, false, at);
    }

    for (const l of seen.portal_link) {
      const at = `link ${l.record_id} → ${l.target_id}`;
      const r = records.get(l.record_id as Id);
      if (!r || r.reference || r.generation !== l.generation || r.board_id !== l.board_id) { bad(`${at} hangs from no record row of the account`); continue; }
      const b = boards.get(l.board_id as Id)!;
      const f = linkFieldsOn(b, defsOfType.get(b.typeId)!).find((x) => x.id === l.field_id);
      if (!f) { bad(`${at} is in an unexposed field`); continue; }
      const real = f.options.inverseOf ? hasEdge(f.options.inverseOf, l.target_id as Id, l.record_id as Id) : hasEdge(f.id, l.record_id as Id, l.target_id as Id);
      if (!real) bad(`${at} lists an edge that doesn't exist (stale)`);
      const target = records.get(l.target_id as Id);
      if (!target && !pending(l.target_id as Id)) bad(`${at} lists a record the account can't read`);
      else if (target && !!target.reference !== !!l.target_reference) bad(`${at} misstates whether its target is a reference row`);
    }
    for (const l of seen.portal_link) {
      const peers = seen.portal_link.filter((x) => x.record_id === l.record_id && x.field_id === l.field_id).map((x) => Number(x.position)).sort((a, b) => a - b);
      if (peers.some((p, i) => p !== i)) { bad(`link positions of ${l.record_id}/${l.field_id} have gaps: ${peers.join(",")} (a hidden entry's place shows)`); break; }
    }

    for (const gr of seen.portal_reference_grant) {
      const at = `grant ${gr.source_record_id} → ${gr.record_id}`;
      const src = records.get(gr.source_record_id as Id);
      if (!src || src.reference || src.board_id !== gr.source_board_id) { bad(`${at} hangs from no record row of the account`); continue; }
      const target = base.get(gr.record_id as Id);
      const tb = target && boards.get(target.row.boardId);
      if (!tb?.reference || !tb.enabled) bad(`${at} grants a record that isn't on a live reference board`);
      const b = boards.get(gr.source_board_id as Id)!;
      const via = linkFieldsOn(b, defsOfType.get(b.typeId)!).some((f) => f.options.inverseOf
        ? hasEdge(f.options.inverseOf, gr.record_id as Id, gr.source_record_id as Id) : hasEdge(f.id, gr.source_record_id as Id, gr.record_id as Id));
      if (!via) bad(`${at} has no edge through an exposed link field`);
    }

    for (const e of seen.portal_event_field) {
      const at = `history ${e.record_id}/${e.event_field_id}`;
      const r = records.get(e.record_id as Id);
      if (!r || r.reference || r.generation !== e.generation || r.board_id !== e.board_id) { bad(`${at} hangs from no record row of the account`); continue; }
      const b = boards.get(e.board_id as Id)!;
      const f = e.field_id ? valueFieldsOn(b, defsOfType.get(b.typeId)!).find((x) => x.id === e.field_id) : null;
      if (e.attr !== "title" && !f) bad(`${at} is the history of an unexposed field or attribute`);
      const truth = eventTruth.get(String(e.event_field_id));
      if (!truth || truth.record_id !== e.record_id || String(truth.e) !== String(e.event_id) || (truth.field_id ?? null) !== (e.field_id ?? null) || (truth.attr ?? null) !== (e.attr ?? null))
        bad(`${at} doesn't match the record's own event`);
      if (Number(e.event_id) <= (accountSince.get(e.record_id as Id) ?? 0)) bad(`${at} predates the record's last account change`);
      if (f && Number(e.event_id) <= (b.exposedSince[f.id] ?? 0)) bad(`${at} predates the field's exposure on its board (O-99)`);
      if (f && isComputed(f)) bad(`${at} is the history of a calculated field (O-100: its current value only)`);
      // Only on an exposed status field's row, only to the account's own contacts, each by a real notice; unread
      // is the unread part of told.
      const toldOf = (e.told ?? []) as Id[];
      if (toldOf.length && f?.type !== "status") bad(`${at} carries a notice on a row that isn't an exposed status field's`);
      for (const id of toldOf) {
        if (contacts.get(id) !== account) bad(`${at} was told to someone who isn't a contact of the account`);
        if (!notices.has(`${id}:e${e.event_id}`)) bad(`${at} names ${id} as told without a notice`);
      }
      for (const id of (e.unread ?? []) as Id[])
        if (!toldOf.includes(id) || notices.get(`${id}:e${e.event_id}`)?.read !== false) bad(`${at} is unread by ${id}, who wasn't told or has read it`);
    }

    for (const c of seen.portal_comment) {
      const at = `comment ${c.comment_id}`;
      const r = records.get(c.record_id as Id);
      if (!r || r.reference || r.generation !== c.generation) { bad(`${at} hangs from no record row of the account`); continue; }
      const truth = comments.get(c.comment_id as Id);
      if (!truth || truth.record_id !== c.record_id || truth.visibility !== "client") bad(`${at} isn't a client-visible comment of that record`);
      else if (Number(truth.event_id) <= (accountSince.get(c.record_id as Id) ?? 0)) bad(`${at} predates the record's last account change`);
      if (truth?.deleted_at && c.body !== "") bad(`${at} is deleted and still has its text`);
      if (truth?.deleted_at && JSON.stringify(c.files ?? []) !== "[]") bad(`${at} is deleted and still lists files`);
      // One whose thread the account doesn't read (a previous customer's) isn't the account's either.
      if (c.parent_id && !seen.portal_comment.some((p) => p.comment_id === c.parent_id && p.record_id === c.record_id))
        bad(`${at} replies in a thread the account doesn't read (a previous customer's: O-60)`);
      // Only the account's own contacts were told, each by a real notice; unread is the unread part of told.
      for (const id of (c.told ?? []) as Id[]) {
        if (contacts.get(id) !== account) bad(`${at} was told to someone who isn't a contact of the account`);
        if (!notices.has(`${id}:${c.comment_id}`)) bad(`${at} names ${id} as told without a notice`);
      }
      for (const id of (c.unread ?? []) as Id[])
        if (!((c.told ?? []) as Id[]).includes(id) || notices.get(`${id}:${c.comment_id}`)?.read !== false) bad(`${at} is unread by ${id}, who wasn't told or has read it`);
    }

    // An approval row hangs from a record row of the account, asks one of its contacts, and is real.
    for (const a of seen.portal_approval ?? []) {
      const at = `approval ${a.approval_id} for ${a.principal_id}`;
      const r = records.get(a.record_id as Id);
      if (!r || r.reference || r.generation !== a.generation || r.board_id !== a.board_id) { bad(`${at} hangs from no record row of the account`); continue; }
      if (approvalTruth.get(a.approval_id as Id) !== a.record_id) bad(`${at} isn't an approval of that record`);
      if (contacts.get(a.principal_id as Id) !== account) bad(`${at} names someone who isn't a contact of the account`);
      if (!asked.has(`${a.approval_id}:${a.principal_id}`)) bad(`${at} names a contact the approval never asked`);
    }
  }
  return out;
}

export { PORTAL_TABLES };
