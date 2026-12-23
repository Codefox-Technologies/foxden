import { randomBytes } from "node:crypto";
import { logError } from "@/lib/ops/log";
import type postgres from "postgres";
import type { Id } from "@/lib/core/types";
import { pgClient } from "@/lib/db/client";
import { deniedByFeed } from "@/lib/access/feed";
import { authorise, type SubscriberRef, type SubscriberView } from "./authorise";
import { cursorKey, openCursor, sealCursor, ZERO_MARK } from "./cursor";
import { MaintenanceError, processGate } from "@/lib/ops/fence";
import { ensureStream, rotateIfIncarnation } from "./dispatcher";
import { PresenceBook, type PresenceSnapshot, type PresenceStateT } from "./presence";

/**
 * For EACH subscriber every event is authorised at delivery time, before a byte is written. What they
 * can't read produces no bytes at all: no frame, no id, no count; the cursor still moves.
 * hello {stream}: names this connection for /api/live/watch
 * change {changes}: readable records that changed, one entry per record per batch
 * revoked {ids}: records this connection could read that it no longer can
 * refresh {}: more readable changes than one frame carries
 * resync {}: the cursor can't be resumed, or a grant was lost: reload everything
 * presence {board, record, people}: sent with NO id, so it never moves the cursor
 * notice {}: this person's bell has something new, about something they can read now; NO id either
 * Everything that touches subscriber state runs on one serial chain, and nothing one session does can hold
 * it for long: streams are capped, `watch` is authorised OFF the chain, a replay is bounded by time, and a
 * reader that stops reading is closed with `resync`.
 */

export interface LiveHubOptions {
  appSecret: string;
  sql?: postgres.Sql;
  heartbeatMs?: number;
  /** More readable changes than this in one batch → one `refresh` frame. */
  maxChanges?: number;
  /** By AGE, not by count: a count of deliveries since the cursor includes events the subscriber can't read. */
  replayWindowMs?: number;
  /** It then stops with `resync`. */
  replayBudgetMs?: number;
  /** For `revoked`. */
  maxSeen?: number;
  /** Opening one more closes the oldest. */
  maxPerSession?: number;
  maxPerPrincipal?: number;
  /** More are ignored (still 204). */
  watchPerWindow?: number;
  /** Then it is closed with `resync`. */
  maxQueuedBytes?: number;
  /** An entry not heard from for this long is gone; decisions coalesce for this long. */
  presenceExpiryMs?: number;
  presenceDebounceMs?: number;
  /** The clock presence is heard by (tests). */
  presenceNow?: () => number;
}

export interface OpenInput { sessionHash: string; principalId: Id; workspaceId: Id; lastEventId?: string | null; signal?: AbortSignal }

/**
 * `derived`: the event id of a computed recalculation, else null. `link`: the event id of a `linked` /
 * `unlinked` event, whose kind is told only to a subscriber who can read the other record, else null.
 */
interface Delivery { seq: number; recordId: Id; boardId: Id; kind: string; mark: string; derived: string | null; event: string | null; link: string | null }
const derivedOf = (ds: Delivery[]): string[] => ds.flatMap((d) => (d.derived ? [d.derived] : []));
/** For the field-rule check: an event whose every change is hidden sends nothing. */
const eventsOf = (ds: Delivery[]): string[] => ds.flatMap((d) => (d.event ? [d.event] : []));
const linkEventsOf = (ds: Delivery[]): string[] => ds.flatMap((d) => (d.link ? [d.link] : []));

interface Sub {
  key: string;
  ref: SubscriberRef;
  cursorKey: Buffer;
  controller: ReadableStreamDefaultController<Uint8Array>;
  lastSeq: number;
  lastMark: string;
  seen: Set<Id>;
  boards: Set<Id>;
  /** A change resyncs the stream. */
  rules: string;
  ready: boolean;
  closed: boolean;
  hb: ReturnType<typeof setInterval> | null;
  opened: number;
  watches: number[];
}

interface WsState { incarnation: string; lastRead: number; lastMark: string }

const enc = new TextEncoder();
const READ_CHUNK = 1_000;
/** In small steps, so the time budget is checked often. */
const REPLAY_CHUNK = 200;
const WATCH_WINDOW_MS = 10_000;

export class LiveHub {
  private subs = new Map<string, Sub>();
  private ws = new Map<Id, WsState>();
  private chain: Promise<unknown> = Promise.resolve();
  private readonly sql: postgres.Sql;
  private readonly heartbeatMs: number;
  private readonly maxChanges: number;
  private readonly replayWindowMs: number;
  private readonly replayBudgetMs: number;
  private readonly maxSeen: number;
  private readonly maxPerSession: number;
  private readonly maxPerPrincipal: number;
  private readonly watchPerWindow: number;
  private readonly maxQueuedBytes: number;
  /** Bumped by every fan-out and access change: a watch authorised before a bump is re-checked. */
  private epoch = 0;
  private readonly book: PresenceBook;

  constructor(private readonly opts: LiveHubOptions) {
    this.sql = opts.sql ?? pgClient();
    this.heartbeatMs = opts.heartbeatMs ?? 15_000;
    this.maxChanges = opts.maxChanges ?? 200;
    this.replayWindowMs = opts.replayWindowMs ?? 10 * 60_000;
    this.replayBudgetMs = opts.replayBudgetMs ?? 2_000;
    this.maxSeen = opts.maxSeen ?? 5_000;
    this.maxPerSession = opts.maxPerSession ?? 8;
    this.maxPerPrincipal = opts.maxPerPrincipal ?? 16;
    this.watchPerWindow = opts.watchPerWindow ?? 10;
    this.maxQueuedBytes = opts.maxQueuedBytes ?? 256 * 1024;
    this.book = new PresenceBook({
      viewers: (w) => this.subsOf(w).map((s) => s.ref),
      authorise: (refs, ids) => authorise(refs, ids),
      send: (key, data) => this.presenceFrame(key, data),
      epoch: () => this.epoch,
      serial: (fn) => this.serial(fn),
    }, { expiryMs: opts.presenceExpiryMs, debounceMs: opts.presenceDebounceMs, now: opts.presenceNow });
  }

  get size(): number {
    return this.subs.size;
  }

  /** Tests and diagnostics. */
  sessionOpen(sessionHash: string): boolean {
    return [...this.subs.values()].some((s) => s.ref.sessionHash === sessionHash && !s.closed);
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch((e) => logError("[live] hub step failed", e));
    return next;
  }

  /** The caller has already resolved the session into a principal. */
  open(input: OpenInput): ReadableStream<Uint8Array> {
    const key = randomBytes(16).toString("base64url");
    const ref: SubscriberRef = { key, sessionHash: input.sessionHash, principalId: input.principalId, workspaceId: input.workspaceId };
    let sub!: Sub;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        sub = {
          key, ref, cursorKey: cursorKey(this.opts.appSecret, input.sessionHash), controller,
          lastSeq: 0, lastMark: ZERO_MARK, seen: new Set(), boards: new Set(), rules: "", ready: false, closed: false, hb: null,
          opened: Date.now(), watches: [],
        };
        this.capStreams(ref);
        this.subs.set(key, sub);
      },
      cancel: () => this.end(sub),
    }, new ByteLengthQueuingStrategy({ highWaterMark: this.maxQueuedBytes }));
    // From OPEN on a fixed schedule, never after a replay.
    sub.hb = setInterval(() => this.heartbeat(sub), this.heartbeatMs);
    input.signal?.addEventListener("abort", () => this.end(sub), { once: true });
    void this.serial(() => this.start(sub, input.lastEventId ?? null)).catch(() => this.end(sub));
    return stream;
  }

  /** So the new one fits under the caps. */
  private capStreams(ref: SubscriberRef): void {
    const mine = [...this.subs.values()].filter((s) => !s.closed && s.ref.principalId === ref.principalId);
    const sameSession = mine.filter((s) => s.ref.sessionHash === ref.sessionHash);
    for (const s of sameSession.slice(0, Math.max(0, sameSession.length - this.maxPerSession + 1))) this.end(s);
    const left = mine.filter((s) => !s.closed);
    for (const s of left.slice(0, Math.max(0, left.length - this.maxPerPrincipal + 1))) this.end(s);
  }

  private async start(sub: Sub, lastEventId: string | null): Promise<void> {
    if (sub.closed) return;
    // So the new subscriber starts, or replays up to, the true head.
    await this.pollWorkspace(sub.ref.workspaceId);
    const state = await this.state(sub.ref.workspaceId);
    const view = (await authorise([sub.ref], [])).get(sub.key)!;
    if (!view.live) return this.end(sub);
    sub.boards = view.boards;
    sub.rules = view.rules;
    this.write(sub, "retry: 3000\n\n");
    const pos = lastEventId ? openCursor(sub.cursorKey, lastEventId) : null;
    const valid = pos !== null && (await this.resumable(sub.ref.workspaceId, state, pos));
    if (valid) {
      sub.lastSeq = pos.seq;
      sub.lastMark = pos.mark;
    } else {
      sub.lastSeq = state.lastRead;
      sub.lastMark = state.lastMark;
    }
    this.frame(sub, "hello", { stream: sub.key });
    if (lastEventId && !valid) this.frame(sub, "resync", {});
    if (valid) {
      // Bounded by time, so one reconnect can't hold the chain. Later batches arrive through poll().
      const until = Date.now() + this.replayBudgetMs;
      while (!sub.closed && sub.lastSeq < state.lastRead) {
        if (Date.now() > until) {
          sub.lastSeq = state.lastRead;
          sub.lastMark = state.lastMark;
          sub.seen.clear();
          this.frame(sub, "resync", {});
          break;
        }
        const ds = await this.read(sub.ref.workspaceId, sub.lastSeq, state.lastRead, REPLAY_CHUNK);
        if (!ds.length) break;
        const view2 = (await authorise([sub.ref], ds.map((d) => d.recordId), derivedOf(ds), eventsOf(ds), linkEventsOf(ds))).get(sub.key)!;
        this.writeBatch(sub, ds, view2);
      }
    }
    sub.ready = true;
  }

  /** Same incarnation, inside what's retained, and the mark of that position still matches (no reassignment). */
  private async resumable(workspaceId: Id, state: WsState, pos: { incarnation: string; seq: number; mark: string }): Promise<boolean> {
    if (pos.incarnation !== state.incarnation) return false;
    const [st] = await this.sql<[{ head: string; oldest: string | null; oldest_at: Date | null }?]>`
      SELECT s.next_seq - 1 AS head, o.delivery_seq AS oldest, o.assigned_at AS oldest_at
      FROM live_stream s
      LEFT JOIN LATERAL (SELECT delivery_seq, assigned_at FROM live_delivery d WHERE d.workspace_id = s.workspace_id
                         ORDER BY delivery_seq LIMIT 1) o ON TRUE
      WHERE s.workspace_id = ${workspaceId}`;
    if (!st) return false;
    const head = Number(st.head);
    if (pos.seq > head) return false;
    const fresh = (at: Date | string | null) => at !== null && Date.now() - new Date(at).getTime() <= this.replayWindowMs;
    if (pos.seq === 0) {
      // From before the stream's first delivery: resumable only while that first delivery is recent.
      return pos.mark === ZERO_MARK && (st.oldest === null ? head === 0 : Number(st.oldest) === 1 && fresh(st.oldest_at));
    }
    const [row] = await this.sql<[{ pass_mark: string; assigned_at: Date }?]>`
      SELECT pass_mark, assigned_at FROM live_delivery WHERE workspace_id = ${workspaceId} AND delivery_seq = ${pos.seq}`;
    // Past the replay window by the cursor's OWN age, pruned, or reassigned: resync.
    return row?.pass_mark === pos.mark && fresh(row.assigned_at);
  }

  /** Read and fan out every committed delivery this hub hasn't seen, for every workspace with subscribers. */
  poll(): Promise<void> {
    return this.serial(async () => {
      const workspaces = new Set([...this.subs.values()].filter((s) => s.ready).map((s) => s.ref.workspaceId));
      // One workspace's failure never starves the others.
      for (const w of workspaces) {
        try {
          await this.pollWorkspace(w);
        } catch (e) {
          logError(`[live] poll of workspace ${w} failed`, e);
        }
      }
    });
  }

  private async pollWorkspace(workspaceId: Id): Promise<void> {
    const state = await this.state(workspaceId);
    const [cur] = await this.sql<[{ stream_incarnation: string; head: string }]>`
      SELECT stream_incarnation, next_seq - 1 AS head FROM live_stream WHERE workspace_id = ${workspaceId}`;
    let rotated = !!cur && cur.stream_incarnation !== state.incarnation;
    if (cur && !rotated && state.lastRead > 0 && (await this.rewound(workspaceId, state, Number(cur.head)))) {
      // next_seq went BACK under a connected hub (a restore without a rotation): the seqs it already read are
      // being reassigned. Rotate the stream and start everyone over. A write: under the maintenance fence it
      // waits.
      if (!(await processGate.admit(() => rotateIfIncarnation(workspaceId, state.incarnation, this.sql))).admitted) return;
      rotated = true;
    }
    if (rotated) {
      // A restore or rollback rotated the stream: nothing this hub holds is valid.
      this.ws.delete(workspaceId);
      const fresh = await this.state(workspaceId);
      for (const s of this.subsOf(workspaceId)) {
        s.lastSeq = fresh.lastRead;
        s.lastMark = fresh.lastMark;
        s.seen.clear();
        this.frame(s, "resync", {});
      }
      return;
    }
    if (!this.subsOf(workspaceId).length) {
      this.ws.delete(workspaceId); // Nobody listening: the next subscriber starts at the head
      return;
    }
    for (;;) {
      const ds = await this.read(workspaceId, state.lastRead, Number.MAX_SAFE_INTEGER);
      if (!ds.length) return;
      const subs = this.subsOf(workspaceId);
      this.epoch++;
      if (subs.length) {
        const views = await authorise(subs.map((s) => s.ref), ds.map((d) => d.recordId), derivedOf(ds), eventsOf(ds), linkEventsOf(ds));
        for (const s of subs) this.writeBatch(s, ds, views.get(s.key)!);
      }
      // A changed record someone's presence names: who may be told about it is decided again.
      this.book.touched(workspaceId, ds.map((d) => d.recordId));
      const last = ds[ds.length - 1]!;
      state.lastRead = last.seq;
      state.lastMark = last.mark;
      if (ds.length < READ_CHUNK) return;
    }
  }

  /**
   * The head fell below what was read, or the delivery at the last position read carries another pass's
   * mark. A missing row with the head at or past it is retention pruning, not a rewind.
   */
  private async rewound(workspaceId: Id, state: WsState, head: number): Promise<boolean> {
    if (head < state.lastRead) return true;
    const [row] = await this.sql<[{ pass_mark: string }?]>`
      SELECT pass_mark FROM live_delivery WHERE workspace_id = ${workspaceId} AND delivery_seq = ${state.lastRead}`;
    return !!row && row.pass_mark !== state.lastMark;
  }

  /**
   * On an access NOTIFY and on a timer. A dead session closes the stream with no further bytes; a lost board
   * grant, or a person Admin revoked, sends `resync` and closes it. The access feed is asked OFF the chain,
   * since it may wait on a poll of Admin.
   */
  async recheckAccess(): Promise<void> {
    const denied = await deniedByFeed([...this.subs.values()].map((s) => s.ref.principalId));
    return this.serial(async () => {
      const subs = [...this.subs.values()].filter((s) => s.ready && !s.closed);
      if (!subs.length) return;
      const views = await authorise(subs.map((s) => s.ref), []);
      this.epoch++;
      for (const s of subs) this.applyAccess(s, denied.has(s.ref.principalId) ? { ...views.get(s.key)!, live: false } : views.get(s.key)!);
      this.book.recheck();
    });
  }

  /** Only records readable NOW are remembered, and the answer is the same whatever was asked: no oracle. */
  async watch(streamKey: string, sessionHash: string, ids: Id[]): Promise<void> {
    const sub = this.subs.get(streamKey);
    if (!sub || sub.closed || sub.ref.sessionHash !== sessionHash || !ids.length) return;
    const now = Date.now();
    sub.watches = sub.watches.filter((t) => now - t < WATCH_WINDOW_MS);
    if (sub.watches.length >= this.watchPerWindow) return; // Rate-limited: ignored, same answer
    sub.watches.push(now);
    const fresh = [...new Set(ids)].filter((id) => !sub.seen.has(id));
    if (!fresh.length) return;
    // Authorise OFF the chain (the slow part), then apply in one short serial step.
    const epoch = this.epoch;
    const view = (await authorise([sub.ref], fresh)).get(sub.key)!;
    return this.serial(async () => {
      if (sub.closed) return;
      // A fan-out or access change ran in between: re-check, so a watch never re-adds a record that has just
      // been revoked.
      const v = this.epoch === epoch ? view : (await authorise([sub.ref], fresh)).get(sub.key)!;
      if (!v.live) return this.end(sub);
      for (const id of v.readable.keys()) this.remember(sub, id);
    });
  }

  /** Says only "read your bell again", and only for what this person can read now. */
  async notice(principalId: Id, about: Id | { boardId: Id }): Promise<void> {
    const subs = [...this.subs.values()].filter((s) => s.ready && !s.closed && s.ref.principalId === principalId);
    if (!subs.length) return;
    const views = await authorise(subs.map((s) => s.ref), typeof about === "string" ? [about] : []);
    for (const s of subs) {
      const v = views.get(s.key)!;
      if (v.live && (typeof about === "string" ? v.readable.has(about) : v.boards.has(about.boardId))) this.write(s, "event: notice\ndata: {}\n\n");
    }
  }

  closeAll(): void {
    for (const s of [...this.subs.values()]) this.end(s);
    this.book.clear();
  }

  /** Only that stream's own session may speak for it; the answer is always the same. */
  async presence(streamKey: string, sessionHash: string, state: PresenceStateT): Promise<void> {
    const sub = this.subs.get(streamKey);
    if (!sub || sub.closed || !sub.ready || sub.ref.sessionHash !== sessionHash) return;
    await this.book.post(sub.ref, state);
  }

  sweepPresence(now?: number): void {
    this.book.sweep(now);
  }

  refreshPresence(principalId: Id): Promise<void> {
    return this.book.refreshPrincipal(principalId);
  }

  settlePresence(): Promise<void> {
    return this.book.settle();
  }

  private subsOf(workspaceId: Id): Sub[] {
    return [...this.subs.values()].filter((s) => s.ready && !s.closed && s.ref.workspaceId === workspaceId);
  }

  private async state(workspaceId: Id): Promise<WsState> {
    let s = this.ws.get(workspaceId);
    if (s) return s;
    // A write: skipped under the maintenance fence.
    await processGate.admit(() => ensureStream(this.sql, workspaceId));
    const [row] = await this.sql<[{ stream_incarnation: string; head: string; mark: string | null }]>`
      SELECT s.stream_incarnation, s.next_seq - 1 AS head,
             (SELECT d.pass_mark FROM live_delivery d WHERE d.workspace_id = s.workspace_id AND d.delivery_seq = s.next_seq - 1) AS mark
      FROM live_stream s WHERE s.workspace_id = ${workspaceId}`;
    // It is made once the fence lowers.
    if (!row) throw new MaintenanceError();
    s = { incarnation: row.stream_incarnation, lastRead: Number(row.head), lastMark: row.mark ?? ZERO_MARK };
    this.ws.set(workspaceId, s);
    return s;
  }

  private async read(workspaceId: Id, after: number, upTo: number, limit = READ_CHUNK): Promise<Delivery[]> {
    const r = await this.sql<Array<{ seq: string; record_id: Id; board_id: Id; kind: string; pass_mark: string; derived: string | null; event: string | null; link: string | null }>>`
      SELECT d.delivery_seq AS seq, d.record_id, d.board_id, d.kind, d.pass_mark,
             CASE WHEN e.cause = 'derived' THEN e.id::text END AS derived, e.id::text AS event,
             CASE WHEN e.kind IN ('linked', 'unlinked') THEN e.id::text END AS link
      FROM live_delivery d LEFT JOIN record_event e ON e.id = d.event_id
      WHERE d.workspace_id = ${workspaceId} AND d.delivery_seq > ${after} AND d.delivery_seq <= ${upTo}
      ORDER BY d.delivery_seq LIMIT ${limit}`;
    return r.map((x) => ({ seq: Number(x.seq), recordId: x.record_id, boardId: x.board_id, kind: x.kind, mark: x.pass_mark, derived: x.derived, event: x.event, link: x.link }));
  }

  private applyAccess(sub: Sub, view: SubscriberView): boolean {
    if (!view.live) {
      this.end(sub);
      return false;
    }
    for (const b of sub.boards) {
      if (!view.boards.has(b)) {
        this.frame(sub, "resync", {});
        this.end(sub);
        return false;
      }
    }
    // What the subscriber has on screen may no longer be what they may see, and no per-record event says so.
    if (view.rules !== sub.rules) {
      this.frame(sub, "resync", {});
      this.end(sub);
      return false;
    }
    sub.boards = view.boards;
    return true;
  }

  private writeBatch(sub: Sub, all: Delivery[], view: SubscriberView): void {
    if (sub.closed) return;
    const ds = all.filter((d) => d.seq > sub.lastSeq);
    if (!ds.length) return;
    if (!this.applyAccess(sub, view)) return;
    const lastOf = new Map<Id, Delivery>();
    // A person's or an automation's change: never `derived`.
    const own = new Set<Id>();
    // Nor does an event whose every change is to a field hidden from them.
    for (const d of ds.filter((x) => !(x.event && view.hiddenEvents.has(x.event)))) {
      lastOf.delete(d.recordId); // Re-insert so iteration follows each record's LAST delivery
      lastOf.set(d.recordId, d);
      if (!d.derived) own.add(d.recordId);
    }
    // `derived`: ONLY a computed recalculation arrived for the record in this batch, so a view can tell it
    // from a person's edit (a backfill must not re-read every open board page).
    const changes: Array<{ id: Id; boardId?: Id; kind: string; derived?: true }> = [];
    const revoked: Id[] = [];
    for (const [id, d] of lastOf) {
      if (view.readable.has(id)) {
        const boardId = view.readable.get(id);
        // A link to or from a record this subscriber can't read is a plain update to them.
        const kind = d.link && view.maskedLinkEvents.has(d.link) ? "updated" : d.kind;
        changes.push({ id, ...(boardId ? { boardId } : {}), kind, ...(d.derived && !own.has(id) ? { derived: true as const } : {}) });
        this.remember(sub, id);
      } else if (sub.seen.delete(id)) {
        revoked.push(id);
      }
    }
    const end = ds[ds.length - 1]!;
    sub.lastSeq = end.seq;
    sub.lastMark = end.mark;
    if (changes.length > this.maxChanges) this.frame(sub, "refresh", {});
    else if (changes.length) this.frame(sub, "change", { changes });
    if (revoked.length) this.frame(sub, "revoked", { ids: revoked });
  }

  private remember(sub: Sub, id: Id): void {
    sub.seen.delete(id);
    sub.seen.add(id);
    if (sub.seen.size > this.maxSeen) sub.seen.delete(sub.seen.values().next().value!);
  }

  private cursor(sub: Sub): string {
    const inc = this.ws.get(sub.ref.workspaceId)?.incarnation;
    return sealCursor(sub.cursorKey, { incarnation: inc!, seq: sub.lastSeq, mark: sub.lastMark });
  }

  private frame(sub: Sub, event: string, data: unknown): void {
    this.write(sub, `id: ${this.cursor(sub)}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  /** No `id:`, so the browser's Last-Event-ID (the cursor) stays where it was. */
  private presenceFrame(key: string, data: PresenceSnapshot): void {
    const sub = this.subs.get(key);
    if (sub && sub.ready) this.write(sub, `event: presence\ndata: ${JSON.stringify(data)}\n\n`);
  }

  private heartbeat(sub: Sub): void {
    if (sub.closed) return;
    // Before `ready` the position isn't known yet: the same beat, without an id.
    this.write(sub, sub.ready ? `id: ${this.cursor(sub)}\n: hb\n\n` : ": hb\n\n");
  }

  private write(sub: Sub, text: string): void {
    if (sub.closed) return;
    try {
      sub.controller.enqueue(enc.encode(text));
      // A reader that stopped reading: tell it to start over, and let it go.
      if ((sub.controller.desiredSize ?? 1) <= 0) {
        sub.controller.enqueue(enc.encode("event: resync\ndata: {}\n\n"));
        this.end(sub);
      }
    } catch {
      this.end(sub);
    }
  }

  private end(sub: Sub | undefined): void {
    if (!sub || sub.closed) return;
    sub.closed = true;
    if (sub.hb) clearInterval(sub.hb);
    this.subs.delete(sub.key);
    this.book.drop(sub.key);
    try {
      sub.controller.close();
    } catch {
      /* Already closed or cancelled */
    }
  }
}
