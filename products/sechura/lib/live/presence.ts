import { sql } from "drizzle-orm";
import type { Id } from "@/lib/core/types";
import { rows, withReadSnapshot } from "@/lib/db/tx";
import { logError } from "@/lib/ops/log";
import type { SubscriberRef, SubscriberView } from "./authorise";
import { PRESENCE_EXPIRY_MS, presenceColour, type PresencePerson, type PresenceSnapshot, type PresenceStateT } from "./presence-shape";

/**
 * Decided for each viewer at delivery through the same access answer as the record frames: a board, a
 * record or a field only to someone who can read it. A person who turned sharing off is never shown to
 * anyone.
 * SINGLE-INSTANCE by design: the book lives in this process's memory, so people on different app processes
 * don't see each other (docs/presence.md). Only staff sessions hold a live stream, so a client neither
 * appears nor sees anyone.
 */
export { PRESENCE_EXPIRY_MS, PRESENCE_HEARTBEAT_MS, PRESENCE_COLOURS, PresenceState, presenceColour } from "./presence-shape";
export type { PresencePerson, PresenceSnapshot, PresenceStateT } from "./presence-shape";

interface Normal { board: Id | null; view: Id | null; record: Id | null; editing: { record: Id; field: string } | null; dragging: Id | null; writing: Id | null }
export interface PresenceEntry {
  ref: SubscriberRef;
  state: Normal;
  /** When this stream first said it was here (people keep their place in a row of faces), and last did. */
  since: number;
  at: number;
  name: string;
  guest: boolean;
  /** False: nobody sees them; they still see others. */
  share: boolean;
  /** Null when it is a personal view: nobody else learns its name. */
  viewName: string | null;
}

const normal = (s: PresenceStateT): Normal => ({
  board: s.board ?? null, view: s.board ? s.view ?? null : null, record: s.record ?? null,
  editing: s.editing ?? null, dragging: s.dragging ?? null, writing: s.writing ?? null,
});

/** What `authorise` is asked about. */
export function recordsOf(e: PresenceEntry): Id[] {
  const s = e.state;
  return [s.record, s.editing?.record ?? null, s.dragging, s.writing].filter((x): x is Id => !!x);
}

/** A board, a record or a field this entry's own access can no longer read is dropped. */
function held(e: PresenceEntry, v: SubscriberView): Normal {
  const s = e.state;
  const can = (id: Id | null) => (id && v.readable.has(id) ? id : null);
  const board = s.board && v.boards.has(s.board) ? s.board : null;
  return {
    board, view: board ? s.view : null, record: can(s.record),
    editing: s.editing && v.readable.has(s.editing.record) && (s.editing.field === "title" || !v.hiddenFields.has(s.editing.field)) ? s.editing : null,
    dragging: can(s.dragging), writing: can(s.writing),
  };
}

/**
 * Pure. `others` carry their own access, so what someone can no longer read themselves is never shown as
 * theirs.
 */
export function snapshotFor(viewer: PresenceEntry, vv: SubscriberView, others: ReadonlyArray<{ entry: PresenceEntry; view: SubscriberView }>): PresenceSnapshot {
  const mine = held(viewer, vv);
  const vb = mine.board;
  const vr = mine.record;
  const out = new Map<Id, PresencePerson & { since: number; viewAt: number }>();
  for (const { entry: o, view: ov } of others) {
    if (!o.share || !ov.live || o.ref.principalId === viewer.ref.principalId || o.ref.workspaceId !== viewer.ref.workspaceId) continue;
    const s = held(o, ov);
    const p = out.get(o.ref.principalId) ?? { id: o.ref.principalId, name: o.name, colour: presenceColour(o.ref.principalId), ...(o.guest ? { guest: true as const } : {}), since: o.since, viewAt: 0 };
    p.since = Math.min(p.since, o.since);
    if (vb && s.board === vb) {
      p.onBoard = true;
      // Two tabs on the board: the view of the one heard from last.
      if (o.at >= p.viewAt) { p.view = s.view ? o.viewName : null; p.viewAt = o.at; }
    }
    if (vr && s.record === vr) p.here = true;
    if (vr && s.writing === vr) p.writing = true;
    const ed = s.editing;
    if (ed && vv.readable.has(ed.record) && (ed.field === "title" || !vv.hiddenFields.has(ed.field))
      && ((vb !== null && vv.readable.get(ed.record) === vb) || ed.record === vr)) {
      if (!p.editing?.some((x) => x.record === ed.record && x.field === ed.field)) p.editing = [...(p.editing ?? []), { record: ed.record, field: ed.field }];
    }
    if (s.dragging && vb !== null && vv.readable.get(s.dragging) === vb && !p.dragging?.includes(s.dragging)) p.dragging = [...(p.dragging ?? []), s.dragging];
    out.set(o.ref.principalId, p);
  }
  const people = [...out.values()]
    .filter((p) => p.onBoard || p.here || p.writing || p.editing || p.dragging)
    .sort((a, b) => a.since - b.since || (a.id < b.id ? -1 : 1))
    .map(({ since: _s, viewAt: _v, ...p }) => p);
  return { board: vb, record: vr, people };
}

export interface PresenceHost {
  /** The workspace's open, ready streams. */
  viewers(workspaceId: Id): SubscriberRef[];
  authorise(refs: SubscriberRef[], recordIds: Id[]): Promise<Map<string, SubscriberView>>;
  /** No cursor id: presence never moves a stream's position. */
  send(key: string, data: PresenceSnapshot): void;
  /** Bumped by every record fan-out and access change: a snapshot authorised before a bump is re-checked. */
  epoch(): number;
  serial<T>(fn: () => Promise<T>): Promise<T>;
}

export interface PresenceOptions { expiryMs?: number; debounceMs?: number; postsPerWindow?: number; now?: () => number }
const POST_WINDOW_MS = 10_000;

export class PresenceBook {
  private entries = new Map<string, PresenceEntry>();
  private sent = new Map<string, string>();
  private posts = new Map<string, { principal: Id; times: number[] }>();
  private timers = new Map<Id, ReturnType<typeof setTimeout>>();
  private running = new Map<Id, Promise<void>>();
  private again = new Set<Id>();
  private readonly expiryMs: number;
  private readonly debounceMs: number;
  private readonly postsPerWindow: number;
  private readonly now: () => number;

  constructor(private readonly host: PresenceHost, opts: PresenceOptions = {}) {
    this.expiryMs = opts.expiryMs ?? PRESENCE_EXPIRY_MS;
    this.debounceMs = opts.debounceMs ?? 60;
    this.postsPerWindow = opts.postsPerWindow ?? 30;
    this.now = opts.now ?? Date.now;
  }

  get size(): number {
    return this.entries.size;
  }

  /** Over the rate limit: ignored. */
  async post(ref: SubscriberRef, state: PresenceStateT): Promise<void> {
    const now = this.now();
    const recent = (this.posts.get(ref.key)?.times ?? []).filter((t) => now - t < POST_WINDOW_MS);
    if (recent.length >= this.postsPerWindow) return;
    recent.push(now);
    const latest = { principal: ref.principalId, times: recent };
    this.posts.set(ref.key, latest);
    const s = normal(state);
    const facts = await withReadSnapshot(async (tx) => {
      const [who] = await rows<{ name: string; kind: string; share: boolean }>(tx, sql`
        SELECT p.name, p.kind, COALESCE((SELECT (pp.value->>'share')::boolean FROM principal_preference pp
                                         WHERE pp.principal_id = p.id AND pp.key = 'presence'), true) AS share
        FROM principal p WHERE p.id = ${ref.principalId} AND p.workspace_id = ${ref.workspaceId}`);
      // A shared view of that board, or the person's own (whose name nobody else is told).
      const [view] = s.view && s.board ? await rows<{ name: string; personal: boolean }>(tx, sql`
        SELECT name, owner_id IS NOT NULL AS personal FROM board_view
        WHERE id = ${s.view} AND board_id = ${s.board} AND archived_at IS NULL AND (owner_id IS NULL OR owner_id = ${ref.principalId})`) : [];
      return { who, view };
    });
    // A slow read may finish after a newer POST, a disconnect, or an opt-out. Never revive that state.
    if (!facts.who || this.posts.get(ref.key) !== latest) return;
    if (s.view && !facts.view) s.view = null;
    const was = this.entries.get(ref.key);
    this.entries.set(ref.key, {
      ref, state: s, since: was?.since ?? now, at: now, name: facts.who.name, guest: facts.who.kind === "guest", share: facts.who.share,
      viewName: facts.view && !facts.view.personal ? facts.view.name : null,
    });
    const changed = !was || was.share !== facts.who.share || JSON.stringify(was.state) !== JSON.stringify(s) || was.viewName !== (facts.view && !facts.view.personal ? facts.view.name : null);
    if (changed) this.schedule(ref.workspaceId);
  }

  drop(key: string): void {
    const e = this.entries.get(key);
    this.sent.delete(key);
    this.posts.delete(key);
    if (!e) return;
    this.entries.delete(key);
    this.schedule(e.ref.workspaceId);
  }

  /** A tab that froze, a laptop shut. */
  sweep(now = this.now()): void {
    for (const [key, e] of this.entries) if (now - e.at > this.expiryMs) this.drop(key);
    for (const [key, ts] of this.posts) if (!ts.times.some((t) => now - t < POST_WINDOW_MS)) this.posts.delete(key);
  }

  /** One that someone's presence names is decided again, as its readers may have changed. */
  touched(workspaceId: Id, recordIds: readonly Id[]): void {
    if (!recordIds.length) return;
    const ids = new Set(recordIds);
    for (const e of this.entries.values()) {
      if (e.ref.workspaceId === workspaceId && recordsOf(e).some((id) => ids.has(id))) return this.schedule(workspaceId);
    }
  }

  /** Access may have changed for anyone, so every workspace is decided again. */
  recheck(): void {
    for (const w of new Set([...this.entries.values()].map((e) => e.ref.workspaceId))) this.schedule(w);
  }

  /** Read again for each of their streams. */
  async refreshPrincipal(principalId: Id): Promise<void> {
    for (const [key, post] of this.posts) if (post.principal === principalId) this.posts.set(key, { ...post });
    const mine = [...this.entries.values()].filter((e) => e.ref.principalId === principalId);
    if (!mine.length) return;
    // Fail closed until the new choice is known.
    for (const e of mine) e.share = false;
    this.schedule(mine[0]!.ref.workspaceId);
    const [r] = await withReadSnapshot((tx) => rows<{ share: boolean }>(tx, sql`
      SELECT COALESCE((SELECT (value->>'share')::boolean FROM principal_preference WHERE principal_id = ${principalId} AND key = 'presence'), true) AS share`));
    for (const e of mine) e.share = r?.share ?? true;
    this.schedule(mine[0]!.ref.workspaceId);
  }

  /** One run at a time, and one more if asked while it ran. */
  schedule(workspaceId: Id): void {
    if (this.running.has(workspaceId)) { this.again.add(workspaceId); return; }
    if (this.timers.has(workspaceId)) return;
    this.timers.set(workspaceId, setTimeout(() => {
      this.timers.delete(workspaceId);
      const run = this.fanOut(workspaceId).catch((e) => logError(`[presence] fan-out of workspace ${workspaceId} failed`, e)).finally(() => {
        this.running.delete(workspaceId);
        if (this.again.delete(workspaceId)) this.schedule(workspaceId);
      });
      this.running.set(workspaceId, run);
    }, this.debounceMs));
  }

  async settle(): Promise<void> {
    for (let i = 0; i < 20 && (this.timers.size || this.running.size); i++) {
      for (const [w, t] of [...this.timers]) { clearTimeout(t); this.timers.delete(w); this.running.set(w, this.fanOut(w).finally(() => this.running.delete(w))); }
      await Promise.all([...this.running.values()]);
      for (const w of [...this.again]) { this.again.delete(w); this.schedule(w); }
    }
  }

  clear(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.entries.clear();
    this.sent.clear();
    this.posts.clear();
  }

  private async fanOut(workspaceId: Id): Promise<void> {
    const open = new Map(this.host.viewers(workspaceId).map((r) => [r.key, r]));
    for (const [key, e] of this.entries) if (e.ref.workspaceId === workspaceId && !open.has(key)) { this.entries.delete(key); this.sent.delete(key); }
    const entries = [...this.entries.values()].filter((e) => e.ref.workspaceId === workspaceId);
    if (!entries.length) return;
    const refs = entries.map((e) => e.ref);
    const ids = [...new Set(entries.flatMap(recordsOf))];
    const epoch = this.host.epoch();
    let views = await this.host.authorise(refs, ids);
    await this.host.serial(async () => {
      // A record fan-out or an access change ran in between: decide again, so no frame carries what was just
      // revoked.
      if (this.host.epoch() !== epoch) views = await this.host.authorise(refs, ids);
      const now = this.host.viewers(workspaceId);
      const still = new Set(now.map((r) => r.key));
      const all = entries.filter((e) => still.has(e.ref.key) && this.entries.get(e.ref.key) === e)
        .map((entry) => ({ entry, view: views.get(entry.ref.key)! })).filter((x) => x.view);
      for (const { entry, view } of all) {
        if (!view.live) continue;
        const snap = snapshotFor(entry, view, all.filter((x) => x.entry !== entry));
        const json = JSON.stringify(snap);
        if (this.sent.get(entry.ref.key) === json) continue;
        this.sent.set(entry.ref.key, json);
        this.host.send(entry.ref.key, snap);
      }
    });
  }
}
