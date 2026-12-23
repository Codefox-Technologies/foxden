import { nameFromEmail } from "@/lib/principals/by-email";
import { sql, type SQL } from "drizzle-orm";
import type { AccessScope } from "@/lib/access/boards";
import { NO_RULES } from "@/lib/access/rules/load";
import type { Actor } from "@/lib/access/actor";
import { ident } from "@/lib/core/ddl/manager";
import { loadGraph } from "@/lib/core/computed/graph";
import { loadTypeDefs } from "@/lib/core/defs";
import { fieldType, isComputed, specFor } from "@/lib/core/fields/registry";
import { normaliseForIndex } from "@/lib/core/normalise";
import type { Condition } from "@/lib/core/query/ast";
import { compileCondition, type CompileContext } from "@/lib/core/query/compile";
import type { RecordChange } from "@/lib/core/records/hooks";
import { loadRecords, type LoadedRecord } from "@/lib/core/records/rows";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { one, rows, toDate, writeTogether, type Tx } from "@/lib/db/tx";
import { enqueueJob } from "@/lib/jobs/service";
import { aiBlankOnClientSurfaces } from "@/lib/ai/client-surfaces";
import type { ProjectionCause, ProjectionEvent } from "./contract";
import { projectApprovalsOf } from "./approvals";
import { boardOpenTo } from "./board-scope";
import { exposureProblem } from "./exposure";
import { lockProjections } from "./lock";
import { projectionWriters } from "./writers";

/**
 * The portal projection: what each client account may see, copied. Every write path calls `emitProjection` in
 * its own transaction, never through a registered hook, so no process can write a record and skip it; the
 * projection commits with the write or not at all.
 * A record projects only if its board has the portal enabled and is live, it is not archived, it has an
 * account (or sits on a reference board), and it matches the board's exposure predicate. History starts when
 * the record, and each field, was last exposed; comments start at the last account change. A calculated field
 * has no client history. A reference row projects its row only: clients reach it by one hop, never through it.
 * Rows are written at the board's `target` generation; clients read the `live` one. A change that can't be
 * followed row by row bumps the target, hides the board and enqueues a rebuild (lib/portal/rebuild.ts).
 * What a model wrote reaches a client only from an evaluated model, and a field an AI wrote has no client
 * history (lib/ai/client-surfaces.ts decides).
 * A computed value is projected only if the account could see every record it was computed from and every
 * field it read is exposed where it was read. When a record's visibility changes for an account, every value
 * built from it is re-projected in the same transaction: blank while any source is hidden, never a partial
 * total.
 * Lock order: advisory locks (a record's own, and those of the records a cascade re-projects, before the first
 * row write), then record rows FOR NO KEY UPDATE. A projection that relies on another record's visibility
 * locks its projected row FOR KEY SHARE, which waits only for the row's removal. A source turning visible
 * takes no lock, so a race can only leave a value blank for longer, never shown early.
 */

export async function emitProjection(tx: Tx, event: ProjectionEvent): Promise<void> {
  switch (event.kind) {
    case "record": await writeTogether(tx, projectRecordChanges, [event.change]); break;
    case "records": await projectRecords(tx, event.workspaceId, event.recordIds, event.cause); break;
    case "board": await bumpBoards(tx, event.workspaceId, [event.boardId], event.cause); break;
  }
  for (const w of projectionWriters()) await w(tx, event);
}

/**
 * A link the command added or removed also changes what the record at its other end lists, and that record
 * writes no event of its own: its exposed links are re-projected here.
 */
async function projectRecordChanges(tx: Tx, changes: RecordChange[]): Promise<void> {
  const own = [...new Set(changes.map((c) => c.record.id))];
  const boards = [...new Set(changes.flatMap((c) => [c.record.boardId, c.before?.boardId]).filter((b): b is Id => !!b))];
  const on = new Set((await rows<{ id: Id }>(tx, sql`
    SELECT board_id AS id FROM board_portal WHERE board_id = ANY(${uuids(boards)}) AND enabled
    UNION SELECT record_id FROM portal_record WHERE record_id = ANY(${uuids(own)})`)).map((r) => r.id));
  const mine = [...new Set(changes.filter((c) => on.has(c.record.id) || on.has(c.record.boardId) || (c.before && on.has(c.before.boardId))).map((c) => c.record.id))];
  const done = mine.length ? await reproject(tx, mine, { history: "incremental" }) : new Set<Id>();
  const edges = changes.flatMap((c) => [...c.linkDelta.added, ...c.linkDelta.removed]);
  // An end the cascade above already re-projected (a new or newly visible record's linkers) was read after every
  // write of this command, so a second pass would write the same rows again.
  const ends = [...new Set(edges.flatMap((e) => [e.from, e.to]))].filter((id) => !own.includes(id) && !done.has(id));
  if (!ends.length) return;
  const listed = (await rows<{ id: Id }>(tx, sql`
    SELECT DISTINCT record_id AS id FROM portal_record WHERE record_id = ANY(${uuids(ends)})`)).map((x) => x.id);
  if (listed.length) await reproject(tx, listed, { history: "links" });
}

/**
 * A derived recalculation folds its new event in; every other cause rewrites the records' history. In a
 * workspace with no portal board, only stale rows need clearing.
 */
async function projectRecords(tx: Tx, workspaceId: Id, recordIds: Id[], cause: ProjectionCause): Promise<void> {
  if (!recordIds.length) return;
  const any = await one<{ on: boolean }>(tx, sql`SELECT EXISTS (SELECT 1 FROM board_portal WHERE workspace_id = ${workspaceId} AND enabled) AS on`);
  const ids = any?.on ? recordIds : (await rows<{ id: Id }>(tx, sql`
    SELECT DISTINCT record_id AS id FROM portal_record WHERE record_id = ANY(${uuids(recordIds)})`)).map((r) => r.id);
  if (ids.length) await reproject(tx, ids, { history: cause === "derived" ? "incremental" : "full" });
}

export interface ReprojectOptions {
  /**
   * `incremental` folds only events after the last one projected; `full` rewrites the record's
   * history; `links` rewrites only the exposed link fields of a record whose own row stands (what
   * a record that merely lists a changed one needs), and is `full` for any other.
   */
  history: "incremental" | "full" | "links";
  /** Re-project what relied on a record whose visibility changed (default true). */
  cascade?: boolean;
  /**
   * A contact was told of a status change, or read one, so the history rows this pass keeps re-read who was told
   * about them.
   */
  notices?: boolean;
}

/** From the database as it stands in `tx`. Answers every record it re-projected, cascade included. */
export async function reproject(tx: Tx, recordIds: Id[], opts: ReprojectOptions): Promise<Set<Id>> {
  const pass = new Pass(opts.cascade !== false, opts.notices === true);
  await projectMany(tx, pass, recordIds, opts.history);
  if (opts.cascade === false || !pass.changed.size) return pass.done;
  // The reliers of visibility changes were found (and their advisory locks taken) before the pass
  // wrote; a catalogue grant's change is known only after its links are read, so it is looked up now.
  const ahead = pass.ahead;
  const late = changedPairs(pass).filter((p) => !ahead?.pairs.has(pairKey(p)));
  const found = late.length ? await reliersOfChanged(tx, late) : { dependents: [], linkers: [] };
  const deps = new Set([...(ahead?.dependents ?? []), ...found.dependents].filter((id) => !pass.done.has(id)));
  const links = [...new Set([...(ahead?.linkers ?? []), ...found.linkers])].filter((id) => !pass.done.has(id) && !deps.has(id));
  // What they rely on changed; their own visibility didn't, so nothing cascades further.
  const sub = new Pass();
  await projectMany(tx, sub, [...deps], "full");
  await projectMany(tx, sub, links, "links");
  return new Set([...pass.done, ...sub.done]);
}

/** (record, account) pairs whose visibility changed; a NULL account means every account (a reference row's own visibility). */
type Pair = readonly [Id, Id | null];
const changedPairs = (pass: Pass): Pair[] => [...pass.changed].flatMap(([record, accounts]) => [...accounts].map((a) => [record, a] as const));
const pairKey = (p: Pair) => `${p[0]}:${p[1] ?? ""}`;

/** What relies on these changes. Only the affected accounts' copies are revisited. */
async function reliersOfChanged(tx: Tx, pairs: Pair[]): Promise<{ dependents: Id[]; linkers: Id[] }> {
  const changed = sql`(SELECT * FROM unnest(${uuids(pairs.map((p) => p[0]))}, ${uuids(pairs.map((p) => p[1]))}) AS c(record_id, account))`;
  // Every projected value whose source set holds a changed record (a calculated field has no history in the
  // copy).
  const dependents = await rows<{ id: Id }>(tx, sql`
    WITH c AS ${changed},
    s AS (SELECT DISTINCT m.set_id, c.account FROM computed_source_record m JOIN c ON c.record_id = m.record_id)
    SELECT DISTINCT v.record_id AS id FROM portal_value v JOIN s ON s.set_id = v.source_set
      AND (s.account IS NULL OR s.account = v.client_account_id)`);
  // Projected records of those accounts whose exposed link fields may list a changed record.
  const linkers = await rows<{ id: Id }>(tx, sql`
    WITH c AS ${changed}
    SELECT DISTINCT x.id FROM (
      SELECT l.from_record AS id, c.account FROM record_link l JOIN c ON c.record_id = l.to_record
      UNION SELECT l.to_record, c.account FROM record_link l JOIN c ON c.record_id = l.from_record) x
    WHERE EXISTS (SELECT 1 FROM portal_record p WHERE p.record_id = x.id AND (x.account IS NULL OR p.client_account_id = x.account))`);
  return { dependents: dependents.map((d) => d.id), linkers: linkers.map((l) => l.id) };
}

/**
 * For any account. `dependents` hold a value whose source set holds one of these records; `linkers` have an
 * exposed link field that may list one. A rebuild re-projects them once after writing its board: dependents
 * whole, linkers with their history kept.
 */
export async function reliersOn(tx: Tx, recordIds: Id[]): Promise<{ dependents: Id[]; linkers: Id[] }> {
  if (!recordIds.length) return { dependents: [], linkers: [] };
  const ids = uuids(recordIds);
  const dependents = await rows<{ id: Id }>(tx, sql`
    WITH s AS (SELECT DISTINCT set_id FROM computed_source_record WHERE record_id = ANY(${ids}))
    SELECT DISTINCT record_id AS id FROM portal_value WHERE source_set IN (SELECT set_id FROM s)`);
  const linkers = await rows<{ id: Id }>(tx, sql`
    SELECT x.id FROM (
      SELECT from_record AS id FROM record_link WHERE to_record = ANY(${ids})
      UNION SELECT to_record FROM record_link WHERE from_record = ANY(${ids})) x
    WHERE EXISTS (SELECT 1 FROM portal_record p WHERE p.record_id = x.id)`);
  return { dependents: dependents.map((x) => x.id), linkers: linkers.map((x) => x.id) };
}

/** Per-pass caches (never across transactions: a configuration change in `tx` must be seen). */
class Pass {
  /** `cascades`: a pass whose visibility changes are followed by `reproject`'s cascade; `notices`: see ReprojectOptions. */
  constructor(readonly cascades = false, readonly notices = false) {}
  /** Reliers of this pass's visibility changes, found and advisory-locked before it wrote. */
  ahead: { pairs: Set<string>; dependents: Id[]; linkers: Id[] } | null = null;
  done = new Set<Id>();
  /** Records whose visibility changed, and for which accounts (null: every account). */
  changed = new Map<Id, Set<Id | null>>();
  mark(record: Id, ...accounts: Array<Id | null>): void {
    let s = this.changed.get(record);
    if (!s) this.changed.set(record, (s = new Set()));
    for (const a of accounts) s.add(a);
  }
  private boards = new Map<Id, BoardPortal | null>();
  private defs = new Map<Id, ObjectTypeDef>();

  async board(tx: Tx, id: Id): Promise<BoardPortal | null> {
    if (!this.boards.has(id)) this.boards.set(id, await loadBoardPortal(tx, id));
    return this.boards.get(id)!;
  }
  async typeDefs(tx: Tx, id: Id): Promise<ObjectTypeDef> {
    let d = this.defs.get(id);
    if (!d) this.defs.set(id, (d = await loadTypeDefs(tx, id)));
    return d;
  }
}

export interface BoardPortal {
  id: Id; workspaceId: Id; objectTypeId: Id; reference: boolean; archived: boolean;
  enabled: boolean; exposure: Condition | null; exposed: Id[]; target: number | null;
  /**
   * Per exposed field, the newest record event id allocated when it was last exposed here: its history starts
   * after it.
   */
  since: Record<Id, number>;
  /** The only account the board projects to; null: every account. */
  client: Id | null;
}

export async function loadBoardPortal(tx: Tx, boardId: Id): Promise<BoardPortal | null> {
  const r = await one<{
    id: Id; workspace_id: Id; object_type_id: Id; is_reference: boolean; archived: boolean;
    enabled: boolean; exposure: Condition | null; exposed: Id[]; target: number | null; since: Record<Id, number> | null; client: Id | null;
  }>(tx, sql`
    SELECT b.id, b.workspace_id, b.object_type_id, b.is_reference, b.archived_at IS NOT NULL AS archived,
           COALESCE(bp.enabled, false) AS enabled, bp.exposure, COALESCE(bp.exposed_field_ids, '{}') AS exposed, g.target,
           bp.exposed_since AS since, b.client_account_id AS client
    FROM board b LEFT JOIN board_portal bp ON bp.board_id = b.id LEFT JOIN portal_generation g ON g.board_id = b.id
    WHERE b.id = ${boardId}`);
  if (!r) return null;
  return {
    id: r.id, workspaceId: r.workspace_id, objectTypeId: r.object_type_id, reference: r.is_reference, archived: r.archived,
    enabled: r.enabled, exposure: r.exposure, exposed: r.exposed ?? [], target: r.target === null ? null : Number(r.target),
    since: r.since ?? {}, client: r.client,
  };
}

/** Whether a board projects at all: enabled, live, and with a generation to write. */
export const boardProjects = (bp: BoardPortal | null): bp is BoardPortal & { target: number } =>
  !!bp && bp.enabled && !bp.archived && bp.target !== null;

/** Who sees a record, and from which board (a source's fields are judged by its board's exposure). */
interface Visibility { account: Id | null; reference: boolean; board: Id }

interface OldRow { record_id: Id; client_account_id: Id | null; reference: boolean; board_id: Id; generation: number; current: boolean; through: string; since: string; shown: string }
interface Grant { record_id: Id; client_account_id: Id }
interface Decided { defs: ObjectTypeDef | null; rec: LoadedRecord | null; bp: BoardPortal | null; now: Visibility | null }
interface Item extends Decided {
  id: Id;
  was: OldRow | null;
  /** Its row, at any generation, already shown to the same account on the same board (history's boundary carries over). */
  prior: OldRow | null;
  oldGrants: Array<Grant & { current: boolean }>;
  same: boolean;
  keepHistory: boolean;
  /** Only its exposed links are rewritten (`links` mode, its row standing). */
  linksOnly: boolean;
  newGrants: Grant[];
}

// Arrays and row sets travel as ONE parameter each (a batch of a hundred records stays a handful
// of statements, never thousands of parameters).
const uuids = (ids: Array<Id | null>) => sql`${`{${ids.map((i) => (i === null ? "NULL" : i)).join(",")}}`}::uuid[]`;
const bigints = (ids: Array<string | number | null>) => sql`${`{${ids.map((i) => (i === null ? "NULL" : String(i))).join(",")}}`}::bigint[]`;
const recordset = (rows: unknown[]) => sql`${JSON.stringify(rows)}::jsonb`;
const CHUNK = 2_000;
async function inChunks<T>(xs: T[], fn: (chunk: T[]) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < xs.length; i += CHUNK) await fn(xs.slice(i, i + CHUNK));
}

/**
 * The active contacts of `account` told in the portal of status change `event` (or only those who haven't read
 * it).
 */
const statusNotices = (event: SQL, account: SQL, unreadOnly: boolean) => sql`ARRAY(
  SELECT n.principal_id FROM portal_notice n JOIN principal p ON p.id = n.principal_id
  WHERE n.event_id = ${event} ${unreadOnly ? sql`AND n.read_at IS NULL` : sql``}
    AND p.kind = 'client' AND p.client_account_id = ${account} AND p.deactivated_at IS NULL
  ORDER BY n.principal_id)`;

/**
 * Set-based statements, about thirty in all whatever the batch size. Each record is under its own advisory
 * lock, taken in id order.
 */
async function projectMany(tx: Tx, pass: Pass, ids: Id[], history: "incremental" | "full" | "links"): Promise<void> {
  const todo = [...new Set(ids)].filter((id) => !pass.done.has(id)).sort();
  if (!todo.length) return;
  for (const id of todo) pass.done.add(id);
  await lockProjections(tx, todo);

  // Locked FOR NO KEY UPDATE, never FOR UPDATE, which a relier's KEY SHARE would wait on. A projection relying
  // on one of these records waits only if this pass deletes its row below.
  const old = await rows<OldRow>(tx, sql`
    SELECT p.record_id, p.client_account_id, p.reference, p.board_id, p.generation, COALESCE(p.generation = g.target, false) AS current,
           p.history_through::text AS through, p.account_since::text AS since, p.shown_since::text AS shown
    FROM portal_record p LEFT JOIN portal_generation g ON g.board_id = p.board_id
    WHERE p.record_id = ANY(${uuids(todo)}) ORDER BY p.record_id FOR NO KEY UPDATE OF p`);
  const oldGrants = await rows<Grant & { source_record_id: Id; current: boolean }>(tx, sql`
    SELECT r.source_record_id, r.record_id, r.client_account_id, COALESCE(r.generation = g.target, false) AS current FROM portal_reference_grant r
    LEFT JOIN portal_generation g ON g.board_id = r.source_board_id
    WHERE r.source_record_id = ANY(${uuids(todo)})`);
  const decided = await decideMany(tx, pass, todo);

  const items: Item[] = [];
  for (const id of todo) {
    const mine = old.filter((o) => o.record_id === id);
    const grants = oldGrants.filter((g) => g.source_record_id === id);
    const d = decided.get(id)!;
    if (!d.now && !mine.length && !grants.length) continue; // never projected, still not: nothing to do
    const was = mine.find((o) => o.current) ?? null;
    const same = !!was && !!d.now && was.board_id === d.bp!.id && was.client_account_id === d.now.account && was.reference === d.now.reference;
    const prior = same ? was : (d.now && mine.find((o) => o.board_id === d.bp!.id && o.client_account_id === d.now!.account && o.reference === d.now!.reference)) || null;
    items.push({ id, ...d, was, prior, oldGrants: grants, same, keepHistory: same && history !== "full", linksOnly: same && history === "links", newGrants: [] });
  }
  if (!items.length) return;

  for (const i of items) {
    const wasVis: Visibility | null = i.was ? { account: i.was.client_account_id, reference: i.was.reference, board: i.was.board_id } : null;
    if (!sameVisibility(wasVis, i.now)) {
      // A reference row is seen through grants, by any account: all of them.
      if (wasVis?.reference || i.now?.reference) pass.mark(i.id, null);
      else pass.mark(i.id, ...[wasVis?.account, i.now?.account].filter((a): a is Id => !!a));
    }
  }
  // The records the cascade will re-project are advisory-locked now, before the first row write a relier waits
  // on (the DELETE below), never after it.
  if (pass.cascades && pass.changed.size) {
    const pairs = changedPairs(pass);
    const found = await reliersOfChanged(tx, pairs);
    pass.ahead = { pairs: new Set(pairs.map(pairKey)), ...found };
    await lockProjections(tx, [...found.dependents, ...found.linkers].filter((id) => !pass.done.has(id)));
  }

  // The same row at the same place is updated in place (a concurrent share lock on it follows the
  // update instead of losing the row); everything else of these records goes, in one statement.
  // Every filter names the ids as an array, so each table is reached through its record index
  // (a join on an unnest alone let the planner scan whole tables on every write).
  const all = uuids(items.filter((i) => !i.linksOnly).map((i) => i.id));
  const linkedOnly = items.filter((i) => i.linksOnly);
  if (linkedOnly.length) await tx.execute(sql`DELETE FROM portal_link WHERE record_id = ANY(${uuids(linkedOnly.map((i) => i.id))})`);
  const keep = sql`${`{${items.filter((i) => i.same).map((i) => `"${i.id}:${i.bp!.target}"`).join(",")}}`}::text[]`;
  const keepHistory = sql`${`{${items.filter((i) => i.keepHistory).map((i) => `"${i.id}:${i.bp!.target}"`).join(",")}}`}::text[]`;
  await tx.execute(sql`
    WITH r AS (DELETE FROM portal_record p WHERE p.record_id = ANY(${all}) AND NOT ((p.record_id::text || ':' || p.generation) = ANY(${keep}))),
         v AS (DELETE FROM portal_value p WHERE p.record_id = ANY(${all})),
         l AS (DELETE FROM portal_link p WHERE p.record_id = ANY(${all})),
         c AS (DELETE FROM portal_comment p WHERE p.record_id = ANY(${all}))
    DELETE FROM portal_event_field p WHERE p.record_id = ANY(${all}) AND NOT ((p.record_id::text || ':' || p.generation) = ANY(${keepHistory}))`);

  // Links first, and the catalogue grants among them.
  const writing = items.filter((i) => i.now && !i.linksOnly);
  const fieldsOf = new Map([...writing, ...linkedOnly].map((i) => [i.id, exposedFields(i.defs!, i.bp!)]));
  await writeLinks(tx, [...writing, ...linkedOnly], fieldsOf);

  // Stale catalogue grants go BEFORE the values are judged: a record that unlinked the last catalogue row it
  // reached loses its own lookup over that row in this save. At target, only those that changed go (a concurrent
  // projection may hold one share-locked).
  const key = (src: Id, g: Grant) => `${src}:${g.record_id}:${g.client_account_id}`;
  const keepKeys = items.flatMap((i) => i.newGrants.map((g) => key(i.id, g)));
  const live = items.filter((i) => i.now);
  const gone = items.filter((i) => !i.now);
  if (gone.length) await tx.execute(sql`DELETE FROM portal_reference_grant WHERE source_record_id = ANY(${uuids(gone.map((i) => i.id))})`);
  if (live.length)
    await tx.execute(sql`
      DELETE FROM portal_reference_grant r
      USING unnest(${uuids(live.map((i) => i.id))}, ${uuids(live.map((i) => i.bp!.id))}, ${bigints(live.map((i) => i.bp!.target))}) AS k(src, board, gen)
      WHERE r.source_record_id = ANY(${uuids(live.map((i) => i.id))}) AND r.source_record_id = k.src AND (r.source_board_id <> k.board OR r.generation <> k.gen
        OR NOT ((r.source_record_id::text || ':' || r.record_id::text || ':' || r.client_account_id::text) = ANY(${`{${keepKeys.map((x) => `"${x}"`).join(",")}}`}::text[])))`);

  // Values, history and comments, judged against the grants as they now stand.
  await writeRest(tx, writing, fieldsOf);
  // The status notices on history rows this pass kept (rows it writes read them as they go in), when a contact
  // was told of a change or read one.
  if (pass.notices) {
    const kept = writing.filter((i) => i.keepHistory && i.now!.account);
    const status = [...new Set(kept.flatMap((i) => fieldsOf.get(i.id)!.filter((f) => f.type === "status").map((f) => f.id)))];
    if (kept.length && status.length)
      await tx.execute(sql`
        UPDATE portal_event_field e SET told = ${statusNotices(sql`e.event_id`, sql`e.client_account_id`, false)},
                                        unread = ${statusNotices(sql`e.event_id`, sql`e.client_account_id`, true)}
        WHERE e.record_id = ANY(${uuids(kept.map((i) => i.id))}) AND e.field_id = ANY(${uuids(status)})
          AND (e.record_id::text || ':' || e.generation) = ANY(${keepHistory})`);
  }
  // The approvals that ask the account's contacts, beside the record's own row.
  await projectApprovalsOf(tx, items.filter((i) => !i.linksOnly).map((i) => i.id));

  for (const i of items) {
    const had = i.oldGrants.filter((g) => g.current);
    const hadKeys = new Set(had.map((g) => key(i.id, g)));
    const keeps = new Set(i.newGrants.map((g) => key(i.id, g)));
    for (const g of i.newGrants) if (!hadKeys.has(key(i.id, g))) pass.mark(g.record_id, g.client_account_id);
    for (const g of had) if (!keeps.has(key(i.id, g))) pass.mark(g.record_id, g.client_account_id);
  }
}

/**
 * The one definition of the portal read decision, for a batch: the board projects, the record isn't archived,
 * it has an account (or sits on a reference board) and matches the board's exposure predicate.
 */
async function decideMany(tx: Tx, pass: Pass, ids: Id[]): Promise<Map<Id, Decided>> {
  const out = new Map<Id, Decided>(ids.map((id) => [id, { defs: null, rec: null, bp: null, now: null }]));
  const types = await rows<{ id: Id; object_type_id: Id }>(tx, sql`SELECT id, object_type_id FROM record_index WHERE id = ANY(${uuids(ids)})`);
  const byType = new Map<Id, Id[]>();
  for (const t of types) byType.set(t.object_type_id, [...(byType.get(t.object_type_id) ?? []), t.id]);
  for (const [typeId, typeIds] of byType) {
    const defs = await pass.typeDefs(tx, typeId);
    const recs = await loadRecords(tx, defs, typeIds);
    const byBoard = new Map<Id, LoadedRecord[]>();
    for (const rec of recs) byBoard.set(rec.row.boardId, [...(byBoard.get(rec.row.boardId) ?? []), rec]);
    for (const [boardId, onBoard] of byBoard) {
      const bp = await pass.board(tx, boardId);
      for (const rec of onBoard) out.set(rec.row.id, { defs, rec, bp, now: null });
      if (!boardProjects(bp)) continue;
      const candidates = onBoard.filter((r) => !r.row.archivedAt && (bp.reference || (r.row.clientAccountId && !r.row.clientHidden && boardOpenTo(bp.client, r.row.clientAccountId))));
      const matched = await exposedAmong(tx, defs, bp, candidates.map((r) => r.row.id));
      for (const rec of candidates)
        if (matched.has(rec.row.id))
          out.set(rec.row.id, { defs, rec, bp, now: { account: bp.reference ? null : rec.row.clientAccountId, reference: bp.reference, board: bp.id } });
    }
  }
  return out;
}

/**
 * Judged live on the record in this transaction, or null. A reference row answers with no account: it is
 * reached only through a grant, never by an account of its own.
 */
export async function portalDecision(tx: Tx, recordId: Id): Promise<{ accountId: Id | null; reference: boolean; boardId: Id } | null> {
  const now = (await decideMany(tx, new Pass(), [recordId])).get(recordId)?.now;
  return now ? { accountId: now.account, reference: now.reference, boardId: now.board } : null;
}

const sameVisibility = (a: Visibility | null, b: Visibility | null) =>
  (!a && !b) || (!!a && !!b && a.account === b.account && a.reference === b.reference && a.board === b.board);

const NIL = "00000000-0000-0000-0000-000000000000";

/**
 * The predicate reads the record's own plain fields only (validated when saved, and checked again here), so it
 * needs no reader. Anything that no longer compiles (a field archived since) exposes nothing.
 */
function exposureContext(defs: ObjectTypeDef): CompileContext {
  const actor: Actor = {
    principal: { id: NIL, workspaceId: defs.workspaceId, kind: "automation", role: null, email: null, name: "portal projection", capabilities: [], deactivatedAt: null },
    teamIds: [], channel: "internal", recentAuth: false, credentialId: null, scope: "read",
  };
  const scope: AccessScope = { actor, boards: new Map(), grants: new Map(), approvalRecords: new Map(), rules: NO_RULES };
  return {
    defs, scope, context: "access", lookup: (t) => (t === defs.id ? defs : undefined),
    env: { me: NIL, myTeams: [], today: "1970-01-01", now: new Date(0), timezone: "UTC" },
  };
}

export function exposureSql(defs: ObjectTypeDef, exposure: Condition | null, alias: string): SQL | null {
  if (!exposure) return null;
  if (exposureProblem(exposure, defs)) return null;
  try {
    return compileCondition(exposureContext(defs), exposure, alias);
  } catch {
    return null;
  }
}

/** Which of these records (all on `bp`'s board) match its exposure predicate. */
async function exposedAmong(tx: Tx, defs: ObjectTypeDef, bp: BoardPortal, ids: Id[]): Promise<Set<Id>> {
  if (!ids.length) return new Set();
  const e = bp.exposure as { all?: unknown[] } | null;
  if (e && Array.isArray(e.all) && e.all.length === 0 && Object.keys(e).length === 1) return new Set(ids);
  const cond = exposureSql(defs, bp.exposure, "r");
  if (!cond) return new Set();
  const r = await rows<{ id: Id }>(tx, sql`SELECT r.id FROM ${ident(defs.tableName)} r WHERE r.id = ANY(${uuids(ids)}) AND ${cond}`);
  return new Set(r.map((x) => x.id));
}

const jsonOrNull = (v: unknown) => (v === undefined ? null : v);

/** Exposed fields that hold a value, live, in board order. */
function exposedFields(defs: ObjectTypeDef, bp: BoardPortal): FieldDef[] {
  const on = new Set(bp.exposed);
  return defs.fields.filter((f) => on.has(f.id) && !f.archivedAt && fieldType(f.type).storage !== "none");
}

/** Exposed link fields' entries the accounts can see, and the catalogue grants among them. */
async function writeLinks(tx: Tx, items: Item[], fieldsOf: Map<Id, FieldDef[]>): Promise<void> {
  const accounts = items.filter((i) => i.now?.account);
  if (!accounts.length) return;
  const forward = new Set<Id>(), back = new Set<Id>();
  for (const i of accounts) for (const f of fieldsOf.get(i.id)!) if (fieldType(f.type).storage === "link") (f.options.inverseOf ? back.add(f.options.inverseOf) : forward.add(f.id));
  const src = uuids(accounts.map((i) => i.id));
  const fwd = forward.size ? await rows<{ field_id: Id; mine: Id; other: Id }>(tx, sql`
    SELECT field_id, from_record AS mine, to_record AS other FROM record_link
    WHERE from_record = ANY(${src}) AND field_id = ANY(${uuids([...forward])}) ORDER BY from_record, field_id, position, to_record`) : [];
  const bck = back.size ? await rows<{ field_id: Id; mine: Id; other: Id }>(tx, sql`
    SELECT field_id, to_record AS mine, from_record AS other FROM record_link
    WHERE to_record = ANY(${src}) AND field_id = ANY(${uuids([...back])}) ORDER BY to_record, field_id, created_at, id`) : [];
  const ends = [...new Set([...fwd, ...bck].map((e) => e.other))];
  // Link targets the accounts can see, at target, locked FOR KEY SHARE in record order (waits only
  // for a target's visibility change): own exposed records and reference rows.
  const targets = new Map((ends.length ? await rows<{ record_id: Id; board_id: Id; reference: boolean; client_account_id: Id | null }>(tx, sql`
    SELECT p.record_id, p.board_id, p.reference, p.client_account_id FROM portal_record p
    JOIN portal_generation g ON g.board_id = p.board_id AND p.generation = g.target
    WHERE p.record_id = ANY(${uuids(ends)}) ORDER BY p.record_id FOR KEY SHARE OF p`) : []).map((t) => [t.record_id, t]));
  const linkRows: unknown[] = [];
  const grantRows: unknown[] = [];
  for (const i of accounts) {
    const account = i.now!.account!;
    for (const f of fieldsOf.get(i.id)!) {
      if (fieldType(f.type).storage !== "link") continue;
      const list = f.options.inverseOf ? bck.filter((e) => e.field_id === f.options.inverseOf && e.mine === i.id) : fwd.filter((e) => e.field_id === f.id && e.mine === i.id);
      let pos = 0;
      for (const e of list) {
        const t = targets.get(e.other);
        if (!t || !(t.reference || t.client_account_id === account)) continue;
        if (f.options.targetBoardIds && !f.options.targetBoardIds.includes(t.board_id)) continue;
        linkRows.push({ record_id: i.id, generation: i.bp!.target, field_id: f.id, target_id: e.other, board_id: i.bp!.id, client_account_id: account, target_reference: t.reference, position: pos++ });
        if (t.reference && !i.newGrants.some((g) => g.record_id === e.other)) i.newGrants.push({ record_id: e.other, client_account_id: account });
      }
    }
    for (const g of i.newGrants) grantRows.push({ source_record_id: i.id, generation: i.bp!.target, record_id: g.record_id, source_board_id: i.bp!.id, client_account_id: g.client_account_id });
  }
  await inChunks(linkRows, (c) => tx.execute(sql`
    INSERT INTO portal_link (record_id, generation, field_id, target_id, board_id, client_account_id, target_reference, position)
    SELECT * FROM jsonb_to_recordset(${recordset(c)}) AS x(record_id uuid, generation int, field_id uuid, target_id uuid, board_id uuid,
      client_account_id uuid, target_reference boolean, position int)`));
  await inChunks(grantRows, (c) => tx.execute(sql`
    INSERT INTO portal_reference_grant (source_record_id, generation, record_id, source_board_id, client_account_id)
    SELECT * FROM jsonb_to_recordset(${recordset(c)}) AS x(source_record_id uuid, generation int, record_id uuid, source_board_id uuid, client_account_id uuid)
    ON CONFLICT DO NOTHING`));
}

async function writeRest(tx: Tx, items: Item[], fieldsOf: Map<Id, FieldDef[]>): Promise<void> {
  if (!items.length) return;
  const valueFieldsOf = (i: Item) => fieldsOf.get(i.id)!.filter((f) => fieldType(f.type).storage !== "link");
  const accounts = items.filter((i) => i.now!.account);
  // A computed value only where every source is in the account's sight.
  const asks: SetAsk[] = [];
  for (const i of items) for (const f of valueFieldsOf(i)) {
    const set = isComputed(f) ? i.rec!.sources.get(f.id) ?? null : null;
    if (set) asks.push({ set, account: i.now!.account, board: i.bp!.id, type: i.defs!.id });
  }
  const hidden = await hiddenSetsMany(tx, items[0]!.defs!.workspaceId, asks);
  const shownOf = new Map<Id, Map<Id, unknown>>();
  for (const i of items) {
    const shown = new Map<Id, unknown>();
    for (const f of valueFieldsOf(i)) {
      const set = isComputed(f) ? i.rec!.sources.get(f.id) ?? null : null;
      shown.set(f.id, set && hidden.has(askKey({ set, account: i.now!.account, board: i.bp!.id })) ? null : i.rec!.stored.get(f.id) ?? null);
    }
    shownOf.set(i.id, shown);
  }
  await blankAiValues(tx, items, valueFieldsOf, shownOf);

  // The account boundary: history and comments from before a record became this account's stay out.
  const needSince = accounts.filter((i) => !i.same).map((i) => i.id);
  const sinceOf = new Map(accounts.filter((i) => i.same).map((i) => [i.id, Number(i.was!.since)]));
  if (needSince.length)
    for (const r of await rows<{ id: Id; e: string }>(tx, sql`
      SELECT e.record_id AS id, max(e.id)::text AS e FROM record_event e JOIN record_event_field ef ON ef.event_id = e.id
      WHERE e.record_id = ANY(${uuids(needSince)}) AND ef.attr = 'client_account_id' GROUP BY e.record_id`)) sinceOf.set(r.id, Number(r.e));
  const since = (i: Item) => (i.now!.account ? sinceOf.get(i.id) ?? 0 : 0);
  // Field history starts when the record was last shown to this account on this board: what it held while hidden
  // was never the client's. A row already shown keeps its boundary, across generations. Comments keep the
  // account boundary: each one was written for clients. A reply belongs to its thread, so one posted after a
  // move in a thread from before it is the previous customer's conversation and stays out.
  const fresh = accounts.filter((i) => !i.prior).map((i) => i.id);
  const latestOf = new Map<Id, number>();
  if (fresh.length)
    for (const r of await rows<{ id: Id; e: string }>(tx, sql`
      SELECT record_id AS id, max(id)::text AS e FROM record_event WHERE record_id = ANY(${uuids(fresh)}) GROUP BY record_id`)) latestOf.set(r.id, Number(r.e));
  const shown = (i: Item) => (i.now!.account ? Math.max(since(i), i.prior ? Number(i.prior.shown) : latestOf.get(i.id) ?? 0) : 0);
  const throughOf = (i: Item) => Math.max(i.keepHistory ? Number(i.was!.through) : 0, shown(i));

  // History and comments, read for the whole batch before anything is named.
  const hist = accounts.length ? await rows<{ record_id: Id; ef_id: string; event_id: string; at: Date; field_id: Id | null; attr: string | null; before: unknown; after: unknown }>(tx, sql`
    SELECT e.record_id, ef.id::text AS ef_id, e.id::text AS event_id, e.created_at AS at, ef.field_id, ef.attr, ef.before, ef.after
    FROM unnest(${uuids(accounts.map((i) => i.id))}, ${bigints(accounts.map(throughOf))}) AS k(id, through)
    JOIN record_event e ON e.record_id = k.id AND e.id > k.through
    JOIN record_event_field ef ON ef.event_id = e.id
    WHERE e.record_id = ANY(${uuids(accounts.map((i) => i.id))}) AND e.id > ${Math.min(...accounts.map(throughOf))}
      AND (ef.attr = 'title' OR ef.field_id IS NOT NULL)
    ORDER BY e.record_id, e.id, ef.id`) : [];
  // The fields an AI step (or an automation's copy of AI text) ever wrote on these records.
  const aiWritten = new Set(accounts.length ? (await rows<{ record_id: Id; field_id: Id }>(tx, sql`
    SELECT record_id, field_id FROM ai_value_mark WHERE record_id = ANY(${uuids(accounts.map((i) => i.id))})`)).map((r) => `${r.record_id}:${r.field_id}`) : []);
  const histOf = new Map<Id, typeof hist>();
  for (const i of accounts) {
    // Link fields' history stays out: it would name targets the account may not see. So does a calculated field's:
    // its past values moved with records and fields the client couldn't see. A field's history starts when the
    // field was last exposed on this board: what it held while internal was never the client's.
    const on = new Set(valueFieldsOf(i).filter((f) => !isComputed(f) && !aiWritten.has(`${i.id}:${f.id}`)).map((f) => f.id));
    const exposedSince = (field: Id) => i.bp!.since[field] ?? 0;
    histOf.set(i.id, hist.filter((h) => h.record_id === i.id && (h.attr === "title"
      || (h.field_id !== null && on.has(h.field_id) && Number(h.event_id) > exposedSince(h.field_id)))));
  }
  const comments = accounts.length ? await rows<{ record_id: Id; id: Id; parent_id: Id | null; body: string; created_at: Date; edited_at: Date | null; deleted_at: Date | null; author_name: string; author_kind: string; mentions: Id[] }>(tx, sql`
    SELECT c.record_id, c.id, c.parent_id, c.body, c.created_at, c.edited_at, c.deleted_at, p.name AS author_name, p.kind AS author_kind, c.mentions
    FROM unnest(${uuids(accounts.map((i) => i.id))}, ${bigints(accounts.map(since))}) AS k(id, since)
    JOIN comment c ON c.record_id = k.id AND c.visibility = 'client' AND c.event_id > k.since
    JOIN principal p ON p.id = c.author_id
    LEFT JOIN comment t ON t.id = c.parent_id
    WHERE c.record_id = ANY(${uuids(accounts.map((i) => i.id))})
      AND (c.parent_id IS NULL OR (t.visibility = 'client' AND t.event_id > k.since))
    ORDER BY c.record_id, c.created_at, c.id`) : [];

  const names = await namesFor(tx, items[0]!.defs!.workspaceId, [
    ...items.flatMap((i) => valueFieldsOf(i).map((f) => [f, shownOf.get(i.id)!.get(f.id)] as const)),
    ...accounts.flatMap((i) => {
      const byId = new Map(valueFieldsOf(i).map((f) => [f.id, f]));
      return histOf.get(i.id)!.flatMap((h) => (h.field_id && byId.get(h.field_id) ? [[byId.get(h.field_id)!, h.before] as const, [byId.get(h.field_id)!, h.after] as const] : []));
    }),
  ], comments.flatMap((c) => c.mentions ?? []));

  const recordRows: unknown[] = [];
  const valueRows: unknown[] = [];
  for (const i of items) {
    const values: Record<string, unknown> = {};
    for (const f of valueFieldsOf(i)) values[f.id] = portalForm(f, shownOf.get(i.id)!.get(f.id), names, i.id);
    recordRows.push({
      record_id: i.id, generation: i.bp!.target, board_id: i.bp!.id, workspace_id: i.defs!.workspaceId, client_account_id: i.now!.account,
      reference: i.now!.reference, object_type_id: i.defs!.id, display_id: i.rec!.row.displayId, title: i.rec!.row.title, values,
      record_version: i.rec!.row.version, updated_at: i.rec!.row.updatedAt.toISOString(), history_through: throughOf(i), account_since: since(i),
      shown_since: shown(i),
    });
    if (!i.now!.account) continue; // a reference row: its row only
    for (const f of valueFieldsOf(i)) {
      // A file field's typed ids are the files its portal form kept, never a copied id.
      const t = typedColumns(f, f.type === "file" ? (values[f.id] as Array<{ id: Id }> | null)?.map((x) => x.id) ?? null : shownOf.get(i.id)!.get(f.id));
      valueRows.push({
        record_id: i.id, generation: i.bp!.target, field_id: f.id, board_id: i.bp!.id, client_account_id: i.now!.account,
        value: jsonOrNull(values[f.id]), v_text: t.text, v_number: t.number, v_time: t.time, v_bool: t.bool, v_refs: t.refs,
        source_set: isComputed(f) ? i.rec!.sources.get(f.id) ?? null : null,
      });
    }
  }
  await inChunks(recordRows, (c) => tx.execute(sql`
    INSERT INTO portal_record (record_id, generation, board_id, workspace_id, client_account_id, reference, object_type_id,
                               display_id, title, "values", record_version, updated_at, history_through, account_since, shown_since, followers)
    SELECT record_id, generation, board_id, workspace_id, client_account_id, reference, object_type_id, display_id, title, "values",
           record_version, updated_at, history_through, account_since, shown_since,
           -- Lane PU: the account's own active contacts who follow it (a follow grants nothing: it
           -- is read only while the record is in the account's copy; ruling 52).
           CASE WHEN x.client_account_id IS NULL THEN '{}'::uuid[] ELSE ARRAY(
             SELECT f.principal_id FROM follower f JOIN principal p ON p.id = f.principal_id
             WHERE f.record_id = x.record_id AND p.kind = 'client' AND p.client_account_id = x.client_account_id AND p.deactivated_at IS NULL
             ORDER BY f.principal_id) END
    FROM jsonb_to_recordset(${recordset(c)}) AS x(record_id uuid, generation int, board_id uuid, workspace_id uuid, client_account_id uuid,
      reference boolean, object_type_id uuid, display_id text, title text, "values" jsonb, record_version bigint, updated_at timestamptz,
      history_through bigint, account_since bigint, shown_since bigint)
    ON CONFLICT (record_id, generation) DO UPDATE SET
      board_id = EXCLUDED.board_id, client_account_id = EXCLUDED.client_account_id, reference = EXCLUDED.reference,
      display_id = EXCLUDED.display_id, title = EXCLUDED.title, "values" = EXCLUDED."values", followers = EXCLUDED.followers,
      record_version = EXCLUDED.record_version, updated_at = EXCLUDED.updated_at,
      history_through = EXCLUDED.history_through, account_since = EXCLUDED.account_since, shown_since = EXCLUDED.shown_since`));
  await inChunks(valueRows, (c) => tx.execute(sql`
    INSERT INTO portal_value (record_id, generation, field_id, board_id, client_account_id, value, v_text, v_number, v_time, v_bool, v_refs, source_set)
    SELECT * FROM jsonb_to_recordset(${recordset(c)}) AS x(record_id uuid, generation int, field_id uuid, board_id uuid, client_account_id uuid,
      value jsonb, v_text text, v_number numeric, v_time timestamptz, v_bool boolean, v_refs uuid[], source_set bigint)`));

  const byAccountItem = new Map(accounts.map((i) => [i.id, i]));
  const filesOf = new Map<Id, Array<{ id: Id; name: string; contentType: string; sizeBytes: number }>>();
  if (comments.length)
    for (const f of await rows<{ comment_id: Id; id: Id; name: string; content_type: string; size_bytes: string }>(tx, sql`
      SELECT comment_id, id, name, content_type, size_bytes::text FROM file WHERE comment_id = ANY(${uuids(comments.map((c) => c.id))})
      ORDER BY created_at, id`))
      filesOf.set(f.comment_id, [...(filesOf.get(f.comment_id) ?? []), { id: f.id, name: f.name, contentType: f.content_type, sizeBytes: Number(f.size_bytes) }]);
  const commentRows = comments.map((c) => {
    const i = byAccountItem.get(c.record_id)!;
    return {
      comment_id: c.id, generation: i.bp!.target, record_id: c.record_id, board_id: i.bp!.id, client_account_id: i.now!.account,
      parent_id: c.parent_id, author_name: c.author_name, author_is_client: c.author_kind === "client",
      body: c.deleted_at ? "" : c.body.replace(/<@([0-9a-f-]{36})>/gi, (_, p: string) => `@${names.principals.get(p.toLowerCase()) ?? "someone"}`),
      created_at: toDate(c.created_at)!.toISOString(), edited_at: toDate(c.edited_at)?.toISOString() ?? null, deleted_at: toDate(c.deleted_at)?.toISOString() ?? null,
      files: c.deleted_at ? [] : filesOf.get(c.id) ?? [],
    };
  });
  await inChunks(commentRows, (c) => tx.execute(sql`
    INSERT INTO portal_comment (comment_id, generation, record_id, board_id, client_account_id, parent_id, author_name, author_is_client, body, created_at, edited_at, deleted_at, files, told, unread)
    SELECT x.comment_id, x.generation, x.record_id, x.board_id, x.client_account_id, x.parent_id, x.author_name, x.author_is_client, x.body,
           x.created_at, x.edited_at, x.deleted_at, x.files,
           -- Lane PS (0064, O-133): the contacts of THIS account told about it in the portal, and those
           -- who haven't read it yet. Read only while the comment is in the account's copy.
           ARRAY(SELECT n.principal_id FROM portal_notice n JOIN principal p ON p.id = n.principal_id
                 WHERE n.comment_id = x.comment_id AND p.kind = 'client' AND p.client_account_id = x.client_account_id AND p.deactivated_at IS NULL
                 ORDER BY n.principal_id),
           ARRAY(SELECT n.principal_id FROM portal_notice n JOIN principal p ON p.id = n.principal_id
                 WHERE n.comment_id = x.comment_id AND n.read_at IS NULL AND p.kind = 'client' AND p.client_account_id = x.client_account_id AND p.deactivated_at IS NULL
                 ORDER BY n.principal_id)
    FROM jsonb_to_recordset(${recordset(c)}) AS x(comment_id uuid, generation int, record_id uuid, board_id uuid, client_account_id uuid,
      parent_id uuid, author_name text, author_is_client boolean, body text, created_at timestamptz, edited_at timestamptz, deleted_at timestamptz, files jsonb)`));

  const eventRows: unknown[] = [];
  const throughs: Array<{ id: Id; gen: number; through: string }> = [];
  for (const i of accounts) {
    const list = histOf.get(i.id)!;
    if (!list.length) continue;
    const byId = new Map(valueFieldsOf(i).map((f) => [f.id, f]));
    for (const h of list) {
      const f = h.field_id ? byId.get(h.field_id) : undefined;
      const form = (v: unknown) => (f ? portalForm(f, v, names, i.id) : v);
      eventRows.push({
        record_id: i.id, generation: i.bp!.target, event_field_id: h.ef_id, event_id: h.event_id, board_id: i.bp!.id, client_account_id: i.now!.account,
        field_id: h.field_id, attr: h.attr, at: toDate(h.at)!.toISOString(), before: jsonOrNull(form(h.before)), after: jsonOrNull(form(h.after)),
        status: f?.type === "status",
      });
    }
    throughs.push({ id: i.id, gen: i.bp!.target!, through: list.at(-1)!.event_id });
  }
  await inChunks(eventRows, (c) => tx.execute(sql`
    INSERT INTO portal_event_field (record_id, generation, event_field_id, event_id, board_id, client_account_id, field_id, attr, at, before, after, told, unread)
    SELECT x.record_id, x.generation, x.event_field_id, x.event_id, x.board_id, x.client_account_id, x.field_id, x.attr, x.at, x.before, x.after,
           -- O-138 (0065): on an exposed status field's row, the contacts of THIS account told of the change, and those who haven't read it.
           CASE WHEN x.status THEN ${statusNotices(sql`x.event_id`, sql`x.client_account_id`, false)} ELSE '{}'::uuid[] END,
           CASE WHEN x.status THEN ${statusNotices(sql`x.event_id`, sql`x.client_account_id`, true)} ELSE '{}'::uuid[] END
    FROM jsonb_to_recordset(${recordset(c)}) AS x(record_id uuid, generation int, event_field_id bigint, event_id bigint, board_id uuid,
      client_account_id uuid, field_id uuid, attr text, at timestamptz, before jsonb, after jsonb, status boolean)`));
  if (throughs.length)
    await tx.execute(sql`
      UPDATE portal_record p SET history_through = k.through
      FROM unnest(${uuids(throughs.map((t) => t.id))}, ${bigints(throughs.map((t) => t.gen))}, ${bigints(throughs.map((t) => t.through))}) AS k(id, gen, through)
      WHERE p.record_id = ANY(${uuids(throughs.map((t) => t.id))}) AND p.record_id = k.id AND p.generation = k.gen`);
}

interface SetAsk { set: string; account: Id | null; board: Id; type: Id }
const askKey = (a: { set: string; account: Id | null; board: Id }) => `${a.set}|${a.account ?? ""}|${a.board}`;

/**
 * Which sets the account may NOT see. A set is visible when every record in it is in the account's projection,
 * at target, and every field in it is exposed where it was read: a field of the record's own type on the
 * record's board, a field of a source's type on that source's board. An unknown set hides. A reference row (no
 * account) sees only sets with no records. Sources are locked FOR KEY SHARE before they are judged.
 */
/**
 * Blanks, in place, every shown value a model wrote that no evaluated model vouches for. The source check ran
 * first (a hidden source is already null), so a computed value is asked about as if every input were exposed.
 */
async function blankAiValues(tx: Tx, items: Item[], valueFieldsOf: (i: Item) => FieldDef[], shownOf: Map<Id, Map<Id, unknown>>): Promise<void> {
  const shown = items.flatMap((i) => valueFieldsOf(i).filter((f) => shownOf.get(i.id)!.get(f.id) != null).map((f) => ({ recordId: i.id, field: f })));
  if (!shown.length) return;
  // The one decision the emailed approval link asks too (lib/ai/client-surfaces.ts).
  const blank = await aiBlankOnClientSurfaces(tx, items[0]!.defs!.workspaceId, shown);
  for (const { recordId, field } of shown) if (blank.has(`${recordId}:${field.id}`)) shownOf.get(recordId)!.set(field.id, null);
}

async function hiddenSetsMany(tx: Tx, workspaceId: Id, asks: SetAsk[]): Promise<Set<string>> {
  const uniq = [...new Map(asks.map((a) => [askKey(a), a])).values()];
  if (!uniq.length) return new Set();
  const sets = [...new Set(uniq.filter((a) => a.account).map((a) => a.set))];
  const accts = [...new Set(uniq.filter((a) => a.account).map((a) => a.account!))];
  if (sets.length) {
    await tx.execute(sql`
      SELECT 1 FROM portal_record p WHERE p.record_id IN (SELECT m.record_id FROM computed_source_record m WHERE m.set_id = ANY(${bigints(sets)}))
      ORDER BY p.record_id FOR KEY SHARE OF p`);
    await tx.execute(sql`
      SELECT 1 FROM portal_reference_grant r
      WHERE r.client_account_id = ANY(${uuids(accts)}) AND r.record_id IN (SELECT m.record_id FROM computed_source_record m WHERE m.set_id = ANY(${bigints(sets)}))
      FOR SHARE OF r`);
  }
  const r = await rows<{ set_id: string; account: Id | null; board_id: Id }>(tx, sql`
    WITH q AS (SELECT * FROM unnest(${bigints(uniq.map((a) => a.set))}, ${uuids(uniq.map((a) => a.account))}, ${uuids(uniq.map((a) => a.board))}, ${uuids(uniq.map((a) => a.type))})
               AS q(set_id, account, board_id, type_id))
    SELECT q.set_id::text, q.account, q.board_id FROM q
    LEFT JOIN board_portal own ON own.board_id = q.board_id
    WHERE NOT EXISTS (SELECT 1 FROM computed_source_set cs WHERE cs.id = q.set_id AND cs.workspace_id = ${workspaceId})
       OR EXISTS (SELECT 1 FROM computed_source_record m WHERE m.set_id = q.set_id AND NOT (q.account IS NOT NULL AND EXISTS (
            SELECT 1 FROM portal_record p JOIN portal_generation g ON g.board_id = p.board_id AND p.generation = g.target
            WHERE p.record_id = m.record_id AND (p.client_account_id = q.account OR (p.reference AND EXISTS (
              SELECT 1 FROM portal_reference_grant rg JOIN portal_generation g2 ON g2.board_id = rg.source_board_id AND rg.generation = g2.target
              WHERE rg.record_id = m.record_id AND rg.client_account_id = q.account))))))
       OR EXISTS (SELECT 1 FROM computed_source_field sf JOIN field fd ON fd.id = sf.field_id
                  WHERE sf.set_id = q.set_id AND (
                    (fd.object_type_id = q.type_id AND NOT (sf.field_id = ANY(COALESCE(own.exposed_field_ids, '{}'))))
                    OR EXISTS (SELECT 1 FROM computed_source_record m
                               JOIN portal_record p ON p.record_id = m.record_id
                               JOIN portal_generation g ON g.board_id = p.board_id AND p.generation = g.target
                               JOIN board_portal x ON x.board_id = p.board_id
                               WHERE m.set_id = q.set_id AND m.object_type_id = fd.object_type_id
                                 AND NOT (sf.field_id = ANY(x.exposed_field_ids)))))`);
  return new Set(r.map((x) => askKey({ set: x.set_id, account: x.account, board: x.board_id })));
}

interface Names { principals: Map<Id, string>; teams: Map<Id, string>; files: Map<Id, { name: string; contentType: string; sizeBytes: number; recordId: Id; fieldId: Id | null }> }

/**
 * Names for the people, teams and files among these values, each judged by its own field (a person
 * field's ids are principals, a team field's teams, a file field's files), plus mentioned people.
 */
async function namesFor(tx: Tx, workspaceId: Id, values: ReadonlyArray<readonly [FieldDef, unknown]>, mentioned: Id[] = []): Promise<Names> {
  const want = { p: new Set<Id>(mentioned), t: new Set<Id>(), f: new Set<Id>() };
  for (const [f, v] of values) {
    const into = f.type === "person" || f.type === "people" || (f.type === "ai" && f.options.resultType === "person") ? want.p : f.type === "team" ? want.t : f.type === "file" ? want.f : null;
    if (into) for (const x of Array.isArray(v) ? v : [v]) if (typeof x === "string") into.add(x);
  }
  const ok = (s: Set<Id>) => [...s].filter((x) => /^[0-9a-f-]{36}$/i.test(x)).map((x) => x.toLowerCase());
  const p = ok(want.p), t = ok(want.t), f = ok(want.f);
  return {
    principals: new Map((p.length ? await rows<{ id: Id; name: string; email: string | null }>(tx, sql`SELECT id, name, email FROM principal WHERE id = ANY(${uuids(p)}) AND workspace_id = ${workspaceId}`) : []).map((x) => [x.id, x.name === x.email ? nameFromEmail(x.email) : x.name])),
    teams: new Map((t.length ? await rows<{ id: Id; name: string }>(tx, sql`SELECT id, name FROM team WHERE id = ANY(${uuids(t)}) AND workspace_id = ${workspaceId}`) : []).map((x) => [x.id, x.name])),
    files: new Map((f.length ? await rows<{ id: Id; name: string; content_type: string; size_bytes: string; record_id: Id; field_id: Id | null }>(tx, sql`
      SELECT id, name, content_type, size_bytes::text, record_id, field_id FROM file WHERE id = ANY(${uuids(f)}) AND workspace_id = ${workspaceId}`) : [])
      .map((x) => [x.id, { name: x.name, contentType: x.content_type, sizeBytes: Number(x.size_bytes), recordId: x.record_id, fieldId: x.field_id }])),
  };
}

/**
 * Stored form (stage and choice ids), except people and teams, which carry their names (never an email), and
 * files, which carry their name, type and size. The portal serves whatever the copy lists, so a file whose id
 * belongs to another record or field is left out.
 */
export function portalForm(f: FieldDef, stored: unknown, names: Names, recordId: Id): unknown {
  if (stored === null || stored === undefined) return null;
  const person = (id: unknown) => ({ id, name: names.principals.get(id as Id) ?? null });
  switch (f.type) {
    case "ai": return f.options.resultType === "person" ? person(stored) : stored;
    case "person": return person(stored);
    case "people": return (stored as Id[]).map(person);
    case "team": return { id: stored, name: names.teams.get(stored as Id) ?? null };
    case "file": {
      const home = (stored as Id[]).flatMap((id) => {
        const x = names.files.get(id);
        return x && x.recordId === recordId && x.fieldId === f.id ? [{ id, name: x.name, contentType: x.contentType, sizeBytes: x.sizeBytes }] : [];
      });
      return home.length ? home : null;
    }
    default: return stored;
  }
}

/** The typed columns of portal_value, for the portal's filters and sorts. */
function typedColumns(f: FieldDef, v: unknown): { text: string | null; number: string | null; time: string | null; bool: boolean | null; refs: Id[] | null } {
  const out = { text: null as string | null, number: null as string | null, time: null as string | null, bool: null as boolean | null, refs: null as Id[] | null };
  if (v === null || v === undefined) return out;
  switch (specFor(f).kind) {
    case "text": out.text = typeof v === "string" ? normaliseForIndex(v) : null; break;
    case "number": case "integer": out.number = typeof v === "number" ? String(v) : null; break;
    case "date": out.time = typeof v === "string" ? `${v}T00:00:00Z` : null; break;
    case "datetime": out.time = typeof v === "string" ? v : null; break;
    case "daterange": out.time = typeof (v as { start?: unknown }).start === "string" ? `${(v as { start: string }).start}T00:00:00Z` : null; break;
    case "bool": out.bool = v === true; break;
    case "ref": out.refs = typeof v === "string" ? [v] : null; break;
    case "multi": out.refs = Array.isArray(v) ? (v as Id[]) : null; break;
  }
  return out;
}

/**
 * Hides each board at once (live NULL: the client sees "updating"), together with the portal boards that READ
 * it, and enqueues one rebuild per board. In the caller's transaction, so a configuration change and the
 * hiding commit together. Boards without a portal row are left alone.
 */
export async function bumpBoards(tx: Tx, workspaceId: Id, boardIds: Id[], cause: ProjectionCause, opts: { dependents?: boolean } = {}): Promise<Id[]> {
  if (!boardIds.length) return [];
  let all = [...new Set(boardIds)];
  if (opts.dependents !== false) all = [...new Set([...all, ...(await readersOf(tx, workspaceId, all))])];
  const bumped = await rows<{ board_id: Id; target: number }>(tx, sql`
    INSERT INTO portal_generation (board_id, workspace_id, live, target, client_account_id)
    SELECT b.id, b.workspace_id, NULL, 1, b.client_account_id FROM board b
    WHERE b.id = ANY(${uuids(all)}) AND b.workspace_id = ${workspaceId}
      AND EXISTS (SELECT 1 FROM board_portal bp WHERE bp.board_id = b.id)
    ORDER BY b.id
    ON CONFLICT (board_id) DO UPDATE SET live = NULL, target = portal_generation.target + 1, bumped_at = now(), published_at = NULL,
      client_account_id = EXCLUDED.client_account_id
    RETURNING board_id, target`);
  for (const b of bumped)
    await enqueueJob(tx, "portal.rebuild", { workspaceId, boardId: b.board_id, target: Number(b.target), cause });
  return bumped.map((b) => b.board_id);
}

/** Enabled portal boards (other than `boardIds`) whose exposed fields read the types of `boardIds`. */
async function readersOf(tx: Tx, workspaceId: Id, boardIds: Id[]): Promise<Id[]> {
  const types = new Set((await rows<{ t: Id }>(tx, sql`SELECT DISTINCT object_type_id AS t FROM board WHERE id = ANY(${uuids(boardIds)})`)).map((r) => r.t));
  if (!types.size) return [];
  const portals = await rows<{ board_id: Id; object_type_id: Id; exposed: Id[] }>(tx, sql`
    SELECT bp.board_id, b.object_type_id, bp.exposed_field_ids AS exposed FROM board_portal bp JOIN board b ON b.id = bp.board_id
    WHERE bp.workspace_id = ${workspaceId} AND bp.enabled AND NOT (bp.board_id = ANY(${uuids(boardIds)}))`);
  if (!portals.length) return [];
  const g = await loadGraph(tx, workspaceId);
  const out: Id[] = [];
  for (const p of portals) {
    const defs = await loadTypeDefs(tx, p.object_type_id);
    const reads = defs.fields.some((f) => p.exposed.includes(f.id) && (
      (fieldType(f.type).storage === "link" && (types.has(f.options.targetObjectTypeId ?? "") || f.options.targetBoardIds?.some((id) => boardIds.includes(id))))
      || (isComputed(f) && (g.nodes.get(f.id)?.sourceTypes ?? []).some((t) => types.has(t)))));
    if (reads) out.push(p.board_id);
  }
  return out;
}
