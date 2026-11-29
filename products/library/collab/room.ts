/**
 * One open page on the collab service: its Y.Doc, its clients, and the one queue every change to it
 * goes through (design §6.2, §6.3).
 *
 * - **Append before acknowledging.** A client's updates wait in the queue; the pump takes everything
 *   queued (so updates arriving while one batch commits are coalesced into the next) and appends it
 *   through the write path's `appendEdit`, one call per run of one connection's updates. Only once a
 *   call answers `ok` are its updates applied to the doc, broadcast, and acknowledged with `ack`. A
 *   failed append acknowledges nothing: its senders are disconnected, and their reconnect replays
 *   what the server lacks.
 * - **Too large.** A run `appendEdit` refuses as too large (§15.4) is tried once more after the log is
 *   compacted (deleted text then stops counting), and if it is still refused, nothing of it is applied
 *   or broadcast and its connection is sent `not-saved` with the room's state vector. The connection
 *   stays open (it still sees everyone else's edits) and the room takes no update from it until it
 *   starts over with sync step 1 and a resend (lib/collab/protocol.ts), so nothing that follows the
 *   refused edit, and so cannot be applied without it, is appended. Nobody else is touched.
 * - **Nothing twice.** An update is trimmed to what the doc and the earlier updates of its run do
 *   not already hold before it is appended (a reconnect's replay can overlap an update still queued
 *   from the old socket), and one with nothing new is acknowledged with its run without being
 *   appended. Never trimmed against another run, which may fail: an acknowledgement covers only what
 *   is committed.
 * - **Other writers arrive by NOTIFY.** The write path, or another collab process, appends to the
 *   log; their NOTIFY on `library_doc` makes the pump read the updates after the last seq the room
 *   holds and apply them with `LOG_ORIGIN`, which broadcasts them to every client and never appends
 *   them again. Notices for seqs this room appended itself are ignored.
 * - **The epoch.** A purge rewrites the log, bumps `doc_state.epoch` and NOTIFYs like any write.
 *   Every catch-up reads the epoch first, and a moved one resets the room: its clients are sent
 *   `reset` and closed, so no copy of the old text is synced back. A purge can also commit between
 *   a catch-up and an append (a reconnect replaying edits made on the old text), so every append
 *   names the room's epoch and the write path refuses it under the page lock when it has moved
 *   (`appendEdit`'s "epoch"): nothing in that batch is appended or acknowledged, and the room
 *   resets the same way.
 * - **Clashes.** The room holds the page's open clashes and sends them all (`clashes`) to each
 *   client that joins, and to every client whenever they change: a NOTIFY on `CLASH_CHANNEL`
 *   (whoever recorded or resolved one), or an edit `appendEdit` says resolved one. They are re-read
 *   in the pump, after the catch-up, so a client has the text a clash points into before the clash.
 * - **Comments and proposals** (phase 3) follow the clashes' pattern: the room holds the
 *   page's comment threads (lib/comments/live.ts) and open proposals (lib/proposals/live.ts), sends each
 *   list whole (`comments`, `proposals`) to each client that joins, and to every client whenever it
 *   changes, re-read in the pump after the catch-up on a NOTIFY on `THREADS_CHANNEL` or
 *   `PROPOSALS_CHANNEL` (or the LISTEN reconnecting). An unchanged list is not sent again.
 * - **Presence.** From before it opens the session until it closes, the room holds its page's room
 *   lock (`sweep.ts`), which is how a sweep in any process knows the page is open somewhere.
 * - **Sessions.** `open` before the first client is served, `save`, `cut` and `end` in queue order,
 *   so a version includes every edit sent before it was asked for (lib/collab/hooks.ts). A `save` that
 *   names its version passes the name through the hooks; one that names none saves as before. Nobody
 *   typing for the idle period `cut`s a version and the page stays live while anyone has it open;
 *   only the last client leaving `end`s the session.
 * - **Access.** A connection joins only once the token route's decision, made again as it joins, still
 *   holds: Foxden Admin's (`RoomContext.access`, the fold the app decides by) and the page's
 *   (`liveRightOf`). Whenever access changes in the page's organisation (`ACCESS_CHANNEL`: 0014's
 *   triggers, and 0015's on Admin's feed) it is made again for every connection, and one that lost
 *   the page, or lost its edit right, is closed (its provider asks for a fresh token: none, or a
 *   read-only one).
 * - **What a client may send.** Content in the editor's fragment only (`inFragment`), beside the
 *   position migrations the editor's Yjs binding keeps for that fragment (positions, never text), and
 *   presence for one awareness client id of its own, a few KB at most. Anything that does not decode
 *   closes that connection, never the service.
 * - **Who a client is, in presence.** Its `user` (the name on its caret and avatar, and the caret's
 *   tone) is stamped from the token's person as their account has it (`liveRightOf`, read again with
 *   every access check), on every presence message it sends, readers' included: whatever name the
 *   browser put there is dropped (lib/collab/presence.ts).
 */
import { eq, sql } from "drizzle-orm";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import type { WebSocket } from "ws";
import type { Db } from "@/lib/db/client";
import { docState, docUpdates, pages } from "@/lib/db/schema";
import { compact, loadDoc, readUpdatesAfter } from "@/lib/doc/log";
import { YDOC_FRAGMENT } from "@/lib/doc/codec";
import { openClashes } from "@/lib/write/clash";
import { liveThreads } from "@/lib/comments/live";
import { liveProposals } from "@/lib/proposals/live";
import type { SessionHooks } from "@/lib/collab/hooks";
import { liveRightOf } from "@/lib/collab/page-token";
import { presenceUser, stampPresence, type PresenceUser } from "@/lib/collab/presence";
import {
  CLOSE,
  encodeAck,
  encodeClashes,
  encodeComments,
  encodeNotSaved,
  encodeProposals,
  encodeRefused,
  encodeReset,
  encodeSaved,
  encodeWith,
  MSG,
  readSave,
  type LiveClash,
  type LiveProposal,
  type LiveThread,
  type SaveResult,
} from "@/lib/collab/protocol";
import type { CollabClaims } from "@/lib/collab/token";
import type { RoomLocks } from "./sweep";

/** The origin of everything applied from the log rather than from a client of this room. */
export const LOG_ORIGIN = "library-log";

/** The most one awareness message may carry: a name, a colour and a cursor take a few hundred bytes. */
export const MAX_AWARENESS_BYTES = 4 * 1024;

export interface Conn {
  socket: WebSocket;
  claims: CollabClaims;
  /** Awareness client ids this connection has set, removed when it leaves. */
  awarenessIds: Set<number>;
  /** The one awareness client id it may set: the first it sets that no other connection holds. */
  awarenessId?: number;
  /** Who it is in presence, from the account (set as it joins, and again on every access check). */
  user?: PresenceUser;
  /** Its edits were refused as too large (`not-saved`): no update of its is taken until it starts over. */
  refused?: boolean;
}

export interface RoomContext {
  db: Db;
  hooks: SessionHooks;
  /** Whether Foxden Admin lets this person in (lib/access/feed.ts `decideAccess`); always, standalone. */
  access(userId: string): Promise<boolean>;
  /** §15.4: the log is compacted past either. */
  compactAfter: { updates: number; bytes: number };
  /** This process's room locks: held while a room is open (sweep.ts). */
  locks: RoomLocks;
  /** Called with each acknowledged update's receipt-to-ack time (§15.5). */
  onAck(ms: number): void;
  /** The room has closed and must be forgotten. */
  onClosed(room: Room): void;
  log(message: string, err?: unknown): void;
}

type Item =
  | { kind: "update"; conn: Conn; ackId: number; update: Uint8Array; at: number }
  | { kind: "save"; conn: Conn; requestId: number; note: string; name?: string }
  | { kind: "cut" }
  | { kind: "end" }
  | { kind: "close" };

export class Room {
  readonly doc = new Y.Doc({ gc: true });
  readonly awareness = new awarenessProtocol.Awareness(this.doc);
  readonly conns = new Map<WebSocket, Conn>();
  organisationId = "";
  epoch = 0;
  /** The log's seq this doc holds everything up to. */
  heldSeq = 0;
  closing = false;
  readonly closed: Promise<void>;

  private queue: Item[] = [];
  private notices: number[] = [];
  /** Last seqs of this room's own commits whose NOTIFY has not arrived yet. */
  private ownSeqs = new Set<number>();
  private loading: Promise<void> | null = null;
  private loaded = false;
  private pumping = false;
  private finished = false;
  /** Set when a commit's seqs did not follow on from `heldSeq`: someone appended in between. */
  private behind = false;
  private intake = true;
  private idle: Promise<void> = Promise.resolve();
  private authors = new Set<string>();
  private sessionOpen = false;
  private lastEditAt = Date.now();
  /** A version was cut for the idle period since the last edit. */
  private idleCut = false;
  /** Bumped by every access notice; `admit` decides again when it moved meanwhile. */
  private accessChanges = 0;
  private accessDirty = false;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private logCount = 0;
  private logBytes = 0;
  private compacting = false;
  private locked = false;
  private clashes: LiveClash[] = [];
  private clashesDirty = false;
  private threads: LiveThread[] = [];
  private threadsDirty = false;
  private proposals: LiveProposal[] = [];
  private proposalsDirty = false;
  private markClosed!: () => void;

  constructor(
    readonly pageId: string,
    private readonly ctx: RoomContext,
  ) {
    this.closed = new Promise((r) => (this.markClosed = r));
    this.awareness.setLocalState(null);
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      const msg = encodeWith(MSG.sync, (e) => syncProtocol.writeUpdate(e, update));
      for (const conn of this.conns.values()) if (conn !== origin) send(conn, msg);
    });
    this.awareness.on("update", ({ added, updated, removed }: AwarenessChange, origin: unknown) => {
      const conn = origin as Conn | undefined;
      if (conn?.awarenessIds) {
        for (const id of [...added, ...updated]) conn.awarenessIds.add(id);
        for (const id of removed) conn.awarenessIds.delete(id);
      }
      const changed = [...added, ...updated, ...removed];
      const msg = encodeWith(MSG.awareness, (e) => encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed)));
      for (const c of this.conns.values()) send(c, msg);
    });
  }

  /** Opens the session and loads the doc, once however often it is asked. */
  load(): Promise<void> {
    return (this.loading ??= this.open());
  }

  /** The epoch is read before the doc, so a purge after the read is seen as a change. */
  private async open(): Promise<void> {
    const { db, hooks } = this.ctx;
    await this.ctx.locks.hold(this.pageId);
    this.locked = true;
    await hooks.open(this.pageId);
    this.sessionOpen = true;
    const [row] = await db
      .select({ organisationId: pages.organisationId, epoch: docState.epoch })
      .from(pages)
      .leftJoin(docState, eq(docState.pageId, pages.id))
      .where(eq(pages.id, this.pageId));
    if (!row) throw new Error(`collab: no page ${this.pageId}`);
    this.organisationId = row.organisationId;
    this.epoch = row.epoch ?? 0;
    const loaded = await loadDoc(db, this.pageId);
    Y.transact(
      this.doc,
      () => {
        if (loaded.snapshot) Y.applyUpdate(this.doc, loaded.snapshot);
        for (const { update } of loaded.updates) Y.applyUpdate(this.doc, update);
      },
      LOG_ORIGIN,
    );
    this.heldSeq = loaded.lastSeq;
    this.logCount = loaded.updates.length;
    this.logBytes = loaded.updates.reduce((n, u) => n + u.update.byteLength, 0);
    this.clashes = await this.readClashes();
    this.threads = await liveThreads(db, this.pageId);
    this.proposals = await liveProposals(db, this.pageId);
    this.loaded = true;
    this.maybeCompact();
    this.pump(); // notices heard while loading
  }

  join(conn: Conn): void {
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = null;
    this.conns.set(conn.socket, conn);
    send(conn, encodeWith(MSG.sync, (e) => syncProtocol.writeSyncStep1(e, this.doc)));
    const states = [...this.awareness.getStates().keys()];
    if (states.length) send(conn, encodeWith(MSG.awareness, (e) => encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(this.awareness, states))));
    send(conn, encodeClashes(this.clashes));
    send(conn, encodeComments(this.threads));
    send(conn, encodeProposals(this.proposals));
  }

  leave(conn: Conn, graceMs: number): void {
    if (!this.conns.delete(conn.socket)) return;
    awarenessProtocol.removeAwarenessStates(this.awareness, [...conn.awarenessIds], null);
    this.release(graceMs);
  }

  /** With nobody left, closes the room (ending the session) after `graceMs` unless someone joins. */
  release(graceMs: number): void {
    if (this.conns.size === 0 && !this.closing && !this.graceTimer) {
      this.graceTimer = setTimeout(() => {
        this.graceTimer = null;
        if (this.conns.size === 0) this.enqueue({ kind: "close" });
      }, graceMs);
    }
  }

  /** A client's message. One that does not decode, or breaks the protocol, closes its connection only. */
  receive(conn: Conn, data: Uint8Array): void {
    if (conn.socket.readyState !== conn.socket.OPEN) return; // closed for its access: it says nothing more
    try {
      this.handle(conn, data);
    } catch (err) {
      this.ctx.log(`collab: a malformed message on ${this.pageId}`, err instanceof Error ? err.message : err);
      refuse(conn, "protocol");
    }
  }

  private handle(conn: Conn, data: Uint8Array): void {
    const d = decoding.createDecoder(data);
    const type = decoding.readVarUint(d);
    switch (type) {
      case MSG.sync: {
        // A client sends step 1 only: its content comes as `update`, which is appended and acknowledged.
        if (decoding.readVarUint(d) !== syncProtocol.messageYjsSyncStep1) return refuse(conn, "protocol");
        const sv = decoding.readVarUint8Array(d);
        conn.refused = false; // a refused connection starting over: what it sends next is its resend
        send(conn, encodeWith(MSG.sync, (e) => syncProtocol.writeSyncStep2(e, this.doc, sv)));
        return;
      }
      case MSG.awareness: {
        const update = decoding.readVarUint8Array(d);
        if (update.byteLength > MAX_AWARENESS_BYTES) return refuse(conn, "protocol");
        const own = this.ownAwareness(conn, update);
        if (own) awarenessProtocol.applyAwarenessUpdate(this.awareness, own, conn);
        return;
      }
      case MSG.update: {
        if (!conn.claims.canEdit) return refuse(conn, "read-only");
        const ackId = decoding.readVarUint(d);
        const update = decoding.readVarUint8Array(d);
        if (!inFragment(update)) return refuse(conn, "protocol");
        // Refused as too large, and not started over: its resend will carry this.
        if (conn.refused) return;
        // Draining: not acknowledged, so the client keeps it and replays it to the next build.
        if (this.intake) this.enqueue({ kind: "update", conn, ackId, update, at: performance.now() });
        return;
      }
      case MSG.save: {
        if (!conn.claims.canEdit) return refuse(conn, "read-only");
        const { requestId, note, name } = readSave(d);
        if (this.intake) this.enqueue({ kind: "save", conn, requestId, note, name });
        else send(conn, encodeSaved(requestId, { ok: false, reason: "offline" }));
        return;
      }
      default:
        return refuse(conn, "protocol");
    }
  }

  /**
   * The entry of an awareness update for this connection's own client id, re-encoded with its `user`
   * stamped from the account (`stampPresence`), or null. The first id a connection sets that no other
   * connection holds becomes its own; entries for any other id (someone else's presence, or a provider
   * passing on a timed-out one) are dropped. Every state must be JSON, or the message is malformed.
   */
  private ownAwareness(conn: Conn, update: Uint8Array): Uint8Array | null {
    const d = decoding.createDecoder(update);
    let own: { id: number; clock: number; state: string } | null = null;
    for (let n = decoding.readVarUint(d); n > 0; n--) {
      const id = decoding.readVarUint(d);
      const clock = decoding.readVarUint(d);
      const state: unknown = JSON.parse(decoding.readVarString(d));
      if (conn.awarenessId === undefined && ![...this.conns.values()].some((c) => c !== conn && c.awarenessId === id)) conn.awarenessId = id;
      if (id === conn.awarenessId) own = { id, clock, state: JSON.stringify(stampPresence(state, conn.user!)) };
    }
    if (!own) return null;
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, 1);
    encoding.writeVarUint(e, own.id);
    encoding.writeVarUint(e, own.clock);
    encoding.writeVarString(e, own.state);
    return encoding.toUint8Array(e);
  }

  /** A NOTIFY on `library_doc` for this page (`lastSeq` -1: the LISTEN reconnected, so check). */
  notice(lastSeq: number): void {
    this.notices.push(lastSeq);
    this.pump();
  }

  /** A NOTIFY on `CLASH_CHANNEL` for this page (or the LISTEN reconnected): re-read its clashes. */
  clashesChanged(): void {
    this.clashesDirty = true;
    this.pump();
  }

  /** A NOTIFY on `THREADS_CHANNEL` for this page (or the LISTEN reconnected): re-read its threads. */
  threadsChanged(): void {
    this.threadsDirty = true;
    this.pump();
  }

  /** A NOTIFY on `PROPOSALS_CHANNEL` for this page (or the LISTEN reconnected): re-read its proposals. */
  proposalsChanged(): void {
    this.proposalsDirty = true;
    this.pump();
  }

  /**
   * Who may open pages changed in this page's organisation (a NOTIFY on `ACCESS_CHANNEL`, or the
   * LISTEN reconnected): decide again for every connection.
   */
  accessChanged(): void {
    this.accessChanges++;
    this.accessDirty = true;
    this.pump();
  }

  /**
   * Joins a connection once the token route's decision, made again now, still holds: a token lives
   * two minutes, and access may have gone since it was minted. Made again if access changed while it
   * was being made, so no change is missed by both this and the re-check of the joined.
   */
  async admit(conn: Conn): Promise<"joined" | "refused" | "closing"> {
    for (;;) {
      const seen = this.accessChanges;
      const right = await this.rightOf(conn.claims.userId);
      if (seen !== this.accessChanges) continue;
      if (this.closing) return "closing";
      if (!right || (conn.claims.canEdit && !right.canEdit)) return "refused";
      conn.user = presenceUser(right.name, conn.claims.userId);
      this.join(conn);
      return "joined";
    }
  }

  /** Cuts a version once nobody has typed for `idleMs`; the session stays open while anyone is here. */
  checkIdle(idleMs: number): void {
    if (this.sessionOpen && !this.closing && !this.idleCut && Date.now() - this.lastEditAt >= idleMs) {
      this.idleCut = true;
      this.enqueue({ kind: "cut" });
    }
  }

  /** Drain: take nothing more from clients, and resolve once everything already queued is done. */
  async drain(): Promise<void> {
    this.intake = false;
    await this.idle;
  }

  /** The epoch moved on: every client is told to discard its copy, and the room goes. */
  reset(epoch: number): void {
    for (const conn of this.conns.values()) {
      send(conn, encodeReset(epoch));
      conn.socket.close(CLOSE.reset, "reset");
    }
    this.close();
  }

  close(): void {
    this.closing = true;
    this.queue = [];
    if (!this.pumping) this.finish();
  }

  /** Closes every client (each reconnects and replays what was not acknowledged), then the room. */
  fail(reason: string): void {
    for (const conn of this.conns.values()) conn.socket.close(CLOSE.failed, reason);
    this.close();
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.closing = true;
    if (this.graceTimer) clearTimeout(this.graceTimer);
    if (this.locked) void this.ctx.locks.release(this.pageId).catch((err) => this.ctx.log(`collab: releasing ${this.pageId} failed`, err));
    this.awareness.destroy();
    this.doc.destroy();
    this.ctx.onClosed(this);
    this.markClosed();
  }

  private enqueue(item: Item): void {
    if (this.closing) return;
    this.queue.push(item);
    this.pump();
  }

  private pump(): void {
    if (this.pumping || this.closing || !this.loaded) return;
    this.pumping = true;
    this.idle = (async () => {
      try {
        while (
          !this.closing &&
          (this.queue.length > 0 || this.notices.length > 0 || this.behind || this.clashesDirty || this.threadsDirty || this.proposalsDirty || this.accessDirty)
        ) {
          if (this.accessDirty) await this.recheckAccess();
          if (this.notices.length > 0 || this.behind) await this.catchUp();
          if (this.closing) break;
          if (this.clashesDirty) await this.refreshClashes();
          if (this.threadsDirty) await this.refreshThreads();
          if (this.proposalsDirty) await this.refreshProposals();
          const cut = this.queue.findIndex((i) => i.kind !== "update");
          const updates = this.queue.splice(0, cut === -1 ? this.queue.length : cut) as Extract<Item, { kind: "update" }>[];
          if (updates.length > 0) {
            await this.commit(updates);
            continue;
          }
          const next = this.queue.shift();
          if (next?.kind === "save") await this.save(next);
          else if (next?.kind === "cut") await this.cut();
          else if (next?.kind === "end") await this.end();
          else if (next?.kind === "close") {
            await this.end();
            // Someone joined while it ended: open it again at once, so it is never idle under them.
            if (this.conns.size === 0) this.closing = true;
            else await this.reopen();
          }
        }
      } catch (err) {
        this.ctx.log(`collab: page ${this.pageId} failed`, err);
        for (const conn of this.conns.values()) conn.socket.close(CLOSE.failed, "failed");
        this.closing = true;
      } finally {
        this.pumping = false;
        if (this.closing) this.finish();
      }
    })();
  }

  private async commit(batch: Extract<Item, { kind: "update" }>[]): Promise<void> {
    // One append per run of one connection's updates, in arrival order. A connection whose run fails
    // is acknowledged nothing after it: it is closed, and its reconnect replays what the server lacks.
    // One whose run is too large keeps what was acknowledged before it, and is told (`refuseEdits`).
    const runs: (typeof batch)[] = [];
    for (const item of batch) {
      const run = runs[runs.length - 1];
      if (run && run[0]!.conn === item.conn) run.push(item);
      else runs.push([item]);
    }
    const acks = new Map<Conn, number>();
    const dead = new Set<Conn>();
    const refused = new Set<Conn>();
    const shut = new Set<Conn>();
    const acked: typeof batch = [];
    for (const run of runs) {
      const items = run.filter((i) => !dead.has(i.conn) && !refused.has(i.conn) && !shut.has(i.conn));
      if (items.length === 0) continue;
      const fresh = this.trim(items).filter((e): e is { item: (typeof batch)[number]; update: Uint8Array } => e.update !== null);
      if (fresh.length > 0) {
        const appended = await this.append(items[0]!.conn.claims.userId, fresh.map((e) => e.update));
        // The page was purged after this room last looked: append and acknowledge nothing more.
        if (appended === "epoch") return this.resetToStored();
        if (appended === "failed") {
          for (const i of items) dead.add(i.conn);
          continue;
        }
        if (appended === "too-large") {
          refused.add(items[0]!.conn);
          continue;
        }
        // The page's space was archived or deleted: nothing of it was appended, and nothing more of its sender's is.
        if (appended === "closed") {
          shut.add(items[0]!.conn);
          continue;
        }
        this.held(appended.seqs);
        if (appended.resolvedClashIds.length > 0) this.clashesDirty = true;
        for (const { item, update } of fresh) {
          Y.applyUpdate(this.doc, update, item.conn);
          this.authors.add(item.conn.claims.userId);
          this.logBytes += update.byteLength;
        }
        this.logCount += fresh.length;
        this.lastEditAt = Date.now();
        this.idleCut = false;
      }
      for (const i of items) acks.set(i.conn, i.ackId);
      acked.push(...items);
    }

    if (dead.size > 0) {
      this.queue = this.queue.filter((i) => !("conn" in i) || !dead.has(i.conn));
      for (const conn of dead) conn.socket.close(CLOSE.failed, "not saved");
    }
    if (refused.size > 0) this.queue = this.queue.filter((i) => i.kind !== "update" || !refused.has(i.conn));
    for (const [conn, ackId] of acks) if (!dead.has(conn)) send(conn, encodeAck(ackId));
    if (shut.size > 0) {
      // Closed as a connection whose edit right has gone (`recheckAccess`): its provider asks for a fresh token and
      // comes back read only, or not at all. The others are decided again too, whether or not the notice has come.
      this.queue = this.queue.filter((i) => !("conn" in i) || !shut.has(i.conn));
      for (const conn of shut) conn.socket.close(CLOSE.unauthorised, "access");
      this.accessDirty = true;
    }
    for (const conn of refused) this.refuseEdits(conn);
    const now = performance.now();
    for (const item of acked) if (!dead.has(item.conn)) this.ctx.onAck(now - item.at);
    this.maybeCompact();
  }

  /**
   * Tells a connection that what it sent after its last acknowledgement was too large to save, with
   * this doc's state vector to resend against, and takes nothing more from it until it starts over.
   */
  private refuseEdits(conn: Conn): void {
    conn.refused = true;
    this.ctx.log(`collab: an edit to ${this.pageId} was too large to save; its sender was told`);
    send(conn, encodeNotSaved("too-large", Y.encodeStateVector(this.doc)));
  }

  /**
   * One run's updates, each trimmed to the structs neither the committed doc nor an earlier update of
   * the run holds: a run is appended in one transaction, so what it is trimmed against commits with
   * it or not at all. One with no new structs is kept only if it deletes something not yet deleted;
   * one with nothing new at all (`update` null) is acknowledged with its run, without being appended.
   */
  private trim<T extends { update: Uint8Array }>(items: T[]): Array<{ item: T; update: Uint8Array | null }> {
    const sv = Y.decodeStateVector(Y.encodeStateVector(this.doc));
    let deleted: Y.Snapshot | null = null;
    return items.map((item) => {
      const update = Y.diffUpdate(item.update, Y.encodeStateVector(sv));
      const structs = Y.decodeUpdate(update).structs.filter((s) => s instanceof Y.Item || s instanceof Y.GC);
      if (structs.length === 0) {
        deleted ??= Y.snapshot(this.doc);
        if (Y.snapshotContainsUpdate(deleted, update)) return { item, update: null };
      }
      for (const s of structs) {
        const held = sv.get(s.id.client) ?? 0;
        if (s.id.clock <= held) sv.set(s.id.client, Math.max(held, s.id.clock + s.length));
      }
      return { item, update };
    });
  }

  /**
   * Appends one author's updates through the write path, under this room's epoch, opening the
   * session if it went idle. "epoch": a purge moved the page on, and nothing was appended.
   * "too-large": the doc's limit, still, once the log was compacted; nothing was appended.
   * "closed": the page's space is archived or deleted; nothing was appended.
   */
  private async append(authorId: string, updates: Uint8Array[]): Promise<{ seqs: number[]; resolvedClashIds: string[] } | "epoch" | "too-large" | "closed" | "failed"> {
    const { hooks } = this.ctx;
    const input = { organisationId: this.organisationId, pageId: this.pageId, updates, authorId, epoch: this.epoch };
    try {
      await this.reopen();
      let result = await hooks.appendEdit(input);
      if (!result.ok && result.reason === "idle") {
        await hooks.open(this.pageId);
        result = await hooks.appendEdit(input);
      }
      // Text deleted since the last compaction still counts against the limit until it is compacted.
      if (!result.ok && result.reason === "too-large" && this.logCount > 0 && (await this.compactNow())) result = await hooks.appendEdit(input);
      if (result.ok) return result;
      if (result.reason === "epoch" || result.reason === "too-large" || result.reason === "closed") return result.reason;
      this.ctx.log(`collab: ${this.pageId} stayed idle after opening`);
    } catch (err) {
      this.ctx.log(`collab: append to ${this.pageId} failed`, err);
    }
    return "failed";
  }

  /** An append found the epoch moved: every client is reset to the page's epoch as stored. */
  private async resetToStored(): Promise<void> {
    const [row] = await this.ctx.db.select({ epoch: docState.epoch }).from(docState).where(eq(docState.pageId, this.pageId));
    this.reset(row?.epoch ?? this.epoch + 1);
  }

  private async readClashes(): Promise<LiveClash[]> {
    return (await openClashes(this.ctx.db, this.pageId)).map((c) => ({
      id: c.id,
      incomingVersion: c.incomingVersion,
      start: c.ranges.live.start,
      end: c.ranges.live.end,
      live: c.ranges.live.markdown,
      incoming: c.ranges.incoming.markdown,
    }));
  }

  /** Re-reads the open clashes and, when they changed, sends them to every client. */
  private async refreshClashes(): Promise<void> {
    this.clashesDirty = false;
    const next = await this.readClashes();
    const ids = (list: LiveClash[]) => list.map((c) => c.id).join(" ");
    if (ids(next) === ids(this.clashes)) return;
    this.clashes = next;
    const msg = encodeClashes(next);
    for (const conn of this.conns.values()) send(conn, msg);
  }

  /** Re-reads the page's threads and, when they changed, sends them to every client. */
  private async refreshThreads(): Promise<void> {
    this.threadsDirty = false;
    const next = await liveThreads(this.ctx.db, this.pageId);
    if (JSON.stringify(next) === JSON.stringify(this.threads)) return;
    this.threads = next;
    const msg = encodeComments(next);
    for (const conn of this.conns.values()) send(conn, msg);
  }

  /** Re-reads the page's open proposals and, when they changed, sends them to every client. */
  private async refreshProposals(): Promise<void> {
    this.proposalsDirty = false;
    const next = await liveProposals(this.ctx.db, this.pageId);
    if (JSON.stringify(next) === JSON.stringify(this.proposals)) return;
    this.proposals = next;
    const msg = encodeProposals(next);
    for (const conn of this.conns.values()) send(conn, msg);
  }

  /** Records seqs this room appended: its own NOTIFY is then ignored, and a gap before them read. */
  private held(seqs: number[]): void {
    const last = seqs[seqs.length - 1]!;
    this.ownSeqs.add(last);
    if (seqs[0] === this.heldSeq + 1) this.heldSeq = last;
    else this.behind = true; // someone appended in between: read the gap
    for (const s of this.ownSeqs) if (s < this.heldSeq - 1000) this.ownSeqs.delete(s);
  }

  /** Reads what other writers appended, after checking the epoch. */
  private async catchUp(): Promise<void> {
    let foreign = this.behind;
    this.behind = false;
    for (const seq of this.notices.splice(0)) if (!this.ownSeqs.delete(seq)) foreign = true;
    if (!foreign) return;
    const { db } = this.ctx;
    const [row] = await db.select({ epoch: docState.epoch }).from(docState).where(eq(docState.pageId, this.pageId));
    if (row && row.epoch !== this.epoch) return this.reset(row.epoch);
    const updates = await readUpdatesAfter(db, this.pageId, this.heldSeq);
    if (updates === null) {
      // Compaction passed our seq: load again (applying what we already hold changes nothing).
      const loaded = await loadDoc(db, this.pageId);
      Y.transact(
        this.doc,
        () => {
          if (loaded.snapshot) Y.applyUpdate(this.doc, loaded.snapshot);
          for (const { update } of loaded.updates) Y.applyUpdate(this.doc, update);
        },
        LOG_ORIGIN,
      );
      this.heldSeq = Math.max(this.heldSeq, loaded.lastSeq);
      this.logCount = loaded.updates.length;
      this.logBytes = loaded.updates.reduce((n, u) => n + u.update.byteLength, 0);
    } else if (updates.length > 0) {
      Y.transact(this.doc, () => updates.forEach((u) => Y.applyUpdate(this.doc, u.update)), LOG_ORIGIN);
      this.heldSeq = updates[updates.length - 1]!.seq;
      this.logCount += updates.length;
      this.logBytes += updates.reduce((n, u) => n + u.update.byteLength, 0);
    }
    this.maybeCompact();
  }

  /** Opens the session again if this room ended it. */
  private async reopen(): Promise<void> {
    if (this.sessionOpen) return;
    await this.ctx.hooks.open(this.pageId);
    this.sessionOpen = true;
  }

  /**
   * Makes the token route's decision again for every connection (`rightOf`): one that may no
   * longer open the page, or that was let in to edit and may no longer, is closed as unauthorised and
   * what it queued is dropped unacknowledged. Its provider asks for a fresh token, and gets none or a
   * read-only one.
   */
  private async recheckAccess(): Promise<void> {
    this.accessDirty = false;
    const rights = new Map<string, ReturnType<typeof liveRightOf>>();
    const revoked = new Set<Conn>();
    for (const conn of [...this.conns.values()]) {
      const { userId } = conn.claims;
      if (!rights.has(userId)) rights.set(userId, this.rightOf(userId));
      const right = await rights.get(userId)!;
      if (!right || (conn.claims.canEdit && !right.canEdit)) revoked.add(conn);
      else conn.user = presenceUser(right.name, conn.claims.userId);
    }
    if (revoked.size === 0) return;
    this.queue = this.queue.filter((i) => !("conn" in i) || !revoked.has(i.conn));
    for (const conn of revoked) conn.socket.close(CLOSE.unauthorised, "access");
  }

  /** The token route's decision for a person, made now: Admin's, then the page's. */
  private async rightOf(userId: string): ReturnType<typeof liveRightOf> {
    return (await this.ctx.access(userId)) ? liveRightOf(this.ctx.db, userId, this.pageId) : null;
  }

  private async save(item: Extract<Item, { kind: "save" }>): Promise<void> {
    await this.reopen();
    const authorIds = this.authors.size > 0 ? [...this.authors] : [item.conn.claims.userId];
    let result: SaveResult;
    try {
      result = await this.ctx.hooks.save(this.pageId, { authorIds, ...(item.note ? { note: item.note } : {}), ...(item.name ? { name: item.name } : {}) });
    } catch (err) {
      this.ctx.log(`collab: save of ${this.pageId} failed`, err);
      result = { ok: false, reason: "failed" };
    }
    if (result.ok) this.authors.clear();
    send(item.conn, encodeSaved(item.requestId, result));
  }

  /** Nobody has typed for the idle period, and the page is still open: cut a version, staying live. */
  private async cut(): Promise<void> {
    if (!this.sessionOpen) return;
    try {
      await this.ctx.hooks.cut(this.pageId, { authorIds: [...this.authors] });
      this.authors.clear();
    } catch (err) {
      this.ctx.log(`collab: cutting a version of ${this.pageId} failed`, err);
    }
  }

  private async end(): Promise<void> {
    if (!this.sessionOpen) return;
    try {
      await this.ctx.hooks.end(this.pageId, { authorIds: [...this.authors] });
      this.authors.clear();
      this.sessionOpen = false;
    } catch (err) {
      this.ctx.log(`collab: ending the session on ${this.pageId} failed`, err);
    }
  }

  private maybeCompact(): void {
    const { updates, bytes } = this.ctx.compactAfter;
    if (this.compacting || this.closing || (this.logCount <= updates && this.logBytes <= bytes)) return;
    void this.compactNow().finally(() => this.maybeCompact()); // edits that arrived meanwhile may be past the threshold again
  }

  /** Compacts the log now, unless a compaction is already running; answers whether this one ran. */
  private async compactNow(): Promise<boolean> {
    if (this.compacting) return false;
    this.compacting = true;
    const { db } = this.ctx;
    try {
      await compact(db, this.pageId);
      const [row] = await db
        .select({ count: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(octet_length(${docUpdates.bytes})), 0)::bigint` })
        .from(docUpdates)
        .where(eq(docUpdates.pageId, this.pageId));
      this.logCount = row?.count ?? 0;
      this.logBytes = Number(row?.bytes ?? 0);
      return true;
    } catch (err) {
      this.ctx.log(`collab: compacting ${this.pageId} failed`, err);
      return false;
    } finally {
      this.compacting = false;
    }
  }
}

interface AwarenessChange {
  added: number[];
  updated: number[];
  removed: number[];
}

function send(conn: Conn, msg: Uint8Array): void {
  if (conn.socket.readyState === conn.socket.OPEN) conn.socket.send(msg);
}

/**
 * Whether every struct of an update that names its parent names the editor's fragment
 * (lib/doc/codec.ts), and none is a keyed entry on the fragment itself. Content anywhere else would
 * reach no version, no search and no credential scan, and no purge could take it out (§5.3, §16). A
 * struct that names no parent takes its origin's, so naming is enough.
 *
 * The one other parent taken is the map the editor's Yjs binding (@tiptap/y-tiptap) writes beside
 * the fragment whenever an edit replaces a block (Enter, a heading, a block moved): where each caret
 * and selection inside it goes, which the other clients read to keep theirs in place. Refusing it
 * refused every such edit. An entry there is taken only as y-tiptap writes it (`isPositionMigration`):
 * numbers and the fragment's name, never text.
 */
function inFragment(update: Uint8Array): boolean {
  return Y.decodeUpdate(update).structs.every((s) => {
    if (!(s instanceof Y.Item) || typeof (s.parent as unknown) !== "string") return true;
    if ((s.parent as unknown) === YDOC_FRAGMENT) return s.parentSub === null;
    return (s.parent as unknown) === POSITION_MIGRATIONS && isPositionMigration(s);
  });
}

/** y-tiptap's map of the fragment's position migrations (its `getPositionMigrationStore`). */
export const POSITION_MIGRATIONS = `__tiptap_position_migrations:root:${YDOC_FRAGMENT}`;

/**
 * One entry of `POSITION_MIGRATIONS` as y-tiptap 3 writes it (`writePositionMigration`): keyed
 * `<client>:<clock>`, holding `{ version: 1, client, clock, seen: [client, clock][], transfers }`,
 * each transfer a source range and a target position or null. Or such an entry since deleted.
 */
function isPositionMigration(item: Y.Item): boolean {
  if (typeof item.parentSub !== "string" || !/^\d+:\d+$/.test(item.parentSub)) return false;
  if (item.content instanceof Y.ContentDeleted) return true;
  if (!(item.content instanceof Y.ContentAny) || item.content.arr.length !== 1) return false;
  const m = item.content.arr[0] as Record<string, unknown> | null;
  return (
    only(m, ["version", "client", "clock", "seen", "transfers"]) &&
    m.version === 1 &&
    count(m.client) &&
    count(m.clock) &&
    Array.isArray(m.seen) &&
    m.seen.every((pair) => Array.isArray(pair) && pair.length === 2 && pair.every(count)) &&
    Array.isArray(m.transfers) &&
    m.transfers.every((t: Record<string, unknown> | null) => only(t, ["source", "target"]) && isSource(t.source) && (t.target === null || isTarget(t.target)))
  );
}

const count = (v: unknown): boolean => Number.isSafeInteger(v) && (v as number) >= 0;
const boundary = (v: unknown): boolean => v === undefined || v === "start" || v === "end";
const isId = (v: unknown): boolean => only(v, ["client", "clock"]) && count(v.client) && count(v.clock);

function only(v: unknown, keys: string[]): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).every((k) => keys.includes(k));
}

function isSource(v: unknown): boolean {
  return only(v, ["client", "clock", "length", "boundary"]) && count(v.client) && count(v.clock) && count(v.length) && boundary(v.boundary);
}

function isTarget(v: unknown): boolean {
  return (
    only(v, ["client", "clock", "type", "tname", "assoc", "boundary"]) &&
    count(v.client) &&
    count(v.clock) &&
    (v.type === null || isId(v.type)) &&
    (v.tname === undefined || v.tname === YDOC_FRAGMENT) &&
    (v.assoc === undefined || Number.isSafeInteger(v.assoc)) &&
    boundary(v.boundary)
  );
}

function refuse(conn: Conn, reason: string): void {
  send(conn, encodeRefused(reason));
  conn.socket.close(CLOSE.refused, reason);
}
