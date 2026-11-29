/**
 * The browser's side of live co-editing (design §6.2, §15.2): one `CollabProvider` per open page. It
 * owns the page's Y.Doc and awareness (what the editor, `PageEditor`, is given), connects to the
 * collab service with a token, runs the sync and awareness protocols, and knows which of its edits
 * the server has committed (lib/collab/protocol.ts):
 *
 * - every local edit goes out as `update` with a rising ack id; "Saved" means the server has
 *   acknowledged the last one, "Saving" that some edit is not acknowledged yet;
 * - on every (re)connection the server's step 1 is answered with everything the server lacks, which
 *   carries every edit it never acknowledged (offline edits, edits lost in a crash, edits a rolled
 *   back deploy lost): the server appends that replay like any update, and acknowledges it;
 * - every update the doc takes is also written to a `LocalStore` (IndexedDB in a browser), so a
 *   reload or a crashed tab restores the doc and the next connection replays what was unsent;
 * - a drain (`updating`, or close 1012) means a deploy: the provider stops sending, keeps editing
 *   locally, and reconnects with backoff;
 * - a connection that has stopped answering is taken for closed at once, without waiting for the
 *   socket to say so, which on a dropped network can take minutes: when the browser says it is
 *   offline, or when an edit's ack has not come in `ACK_WAIT_MS`. The page says "Offline" and keeps
 *   every edit, and the provider reconnects as soon as the browser is back online;
 * - a purge (`reset`, or a fresh token with a newer epoch) means every local copy is stale: the
 *   provider drops its stored copy and stops, and the page must reload with a new doc. Its snapshot
 *   says whether unsent edits were lost, which the page tells the person (`LOST_EDITS_WORDS`);
 * - the page's open clashes (§6.6) arrive whole on joining and on every change (`clashes`), and are
 *   in the snapshot for the page to draw; they stay as last heard while offline; so do its comment
 *   threads (`comments`, §6.8) and open proposals (`proposals`, §6.7);
 * - an edit too large to save (`not-saved`, or the service refusing a message too big to read, close
 *   1009) is final for that edit, never a dropped connection to retry: the provider keeps it (and every
 *   edit after it) unsent, says so (`too-large`), and stays connected, sending nothing, until its person
 *   changes something. Then it starts over (sync step 1) and resends what the server lacks with deleted
 *   content collected, deletions first, so an undo makes it small and cutting the page down makes room;
 * - a refusal is final for the page, never a dropped connection to retry: the app refusing a token
 *   (`token` throws `CollabNoAccess`: the page is gone for this person, or they are signed out or
 *   switched off), or the service refusing a fresh one as it joins (close 4401 `access` or `page`
 *   before any sync), is `no-access`; a message refused (close 4403) is `refused`. Either stops every
 *   reconnection. A connection closed 4401 once it was in (access changed under it) asks for a fresh
 *   token as before, so one that only lost its edit right comes back read only. Only a reload starts
 *   `refused` again; `no-access` starts again when its page calls `resume()` (the person came back to
 *   the tab) and the app grants a token again.
 */
import { decodeJwt } from "jose";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { indexedDbStore, type LocalStore } from "./local-store";
import {
  CLOSE,
  encodeSave,
  encodeUpdate,
  encodeWith,
  MSG,
  readClashes,
  readComments,
  readNotSaved,
  readProposals,
  readSaved,
  type LiveClash,
  type LiveProposal,
  type LiveThread,
  type SaveResult,
} from "./protocol";

export type CollabStatus = "connecting" | "saving" | "saved" | "offline" | "updating" | "reset" | "too-large" | "no-access" | "refused";

export const COLLAB_WORDS: Record<CollabStatus, string> = {
  connecting: "Connecting",
  saving: "Saving",
  saved: "Saved",
  offline: "Offline",
  updating: "Updating, reconnecting shortly",
  reset: "This page was purged and has to reload",
  "too-large": "Not saved: this change would make the page too large. Undo it, or split the page.",
  "no-access": "You no longer have access to this page",
  refused: "Not saved: this tab's changes were refused. Reload the page to carry on.",
};

/** Thrown by a provider's `token` when the app refuses one: the person may not open the page now. Final, until `resume()`. */
export class CollabNoAccess extends Error {}

/** Said with `reset` when the purge cost the person edits the server never had. */
export const LOST_EDITS_WORDS = "Your edits on this page that had not been saved could not be kept: it was purged while they were waiting.";

export interface CollabSnapshot {
  status: CollabStatus;
  /** Some local edit has not been acknowledged (offline, or still saving). */
  unsaved: boolean;
  /** Set with `reset` when unsent edits were dropped with the stale copy. */
  lostEdits: boolean;
  /** The page's open clashes, oldest first: empty while it is live. */
  clashes: readonly LiveClash[];
  /** The page's comment threads, as the collab service last sent them (lib/comments/live.ts). */
  comments: readonly LiveThread[];
  /** The page's open proposals, as the collab service last sent them (lib/proposals/live.ts). */
  proposals: readonly LiveProposal[];
}

export interface CollabProviderOptions {
  pageId: string;
  /**
   * A token for each connection (they live two minutes): the page view's first, then fresh ones.
   * Throws `CollabNoAccess` when the app refuses one; anything else it throws is retried.
   */
  token: () => Promise<string>;
  /** The collab endpoint; by default `/collab` on this origin, over ws or wss to match. */
  url?: string;
  doc?: Y.Doc;
  /** Where the page is kept between loads: IndexedDB in a browser unless given, null for nowhere. */
  store?: LocalStore | null;
  /** Node, and tests, pass their own. */
  WebSocket?: typeof WebSocket;
}

const STORE_ORIGIN = Symbol("library-local-store");
const MAX_BACKOFF_MS = 10_000;
/** How long an edit's ack may take on an open connection before the connection is taken for dead and replaced. */
const ACK_WAIT_MS = 15_000;
/** What a dropped connection is closed as, to `closed`: WebSocket's own code for a connection lost without a close. */
const CLOSE_DROPPED = 1006;
/** How long typing must pause, once an edit was too large, before the provider tries again. */
const RESEND_AFTER_MS = 400;

export class CollabProvider {
  readonly doc: Y.Doc;
  readonly awareness: awarenessProtocol.Awareness;
  /** Resolves once the stored copy (if any) is in the doc and the first connection is tried. */
  readonly ready: Promise<void>;
  snapshot: CollabSnapshot = { status: "connecting", unsaved: false, lostEdits: false, clashes: [], comments: [], proposals: [] };
  canEdit = false;

  private readonly store: LocalStore | null;
  private ws: WebSocket | null = null;
  private epoch = -1;
  private nextAck = 0;
  private sentAck = 0;
  private ackedAck = 0;
  /** Local edits the current connection has not carried: the next replay will. */
  private dirty = false;
  private replayed = false;
  private synced = false;
  private everSynced = false;
  private updating = false;
  private isReset = false;
  /** Refused for good: `no-access` (until `resume`) or `refused` (until a reload). */
  private final: "no-access" | "refused" | null = null;
  private resuming = false;
  private localLoaded = false;
  private lostEdits = false;
  private destroyed = false;
  private attempts = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Running while an edit waits for its ack: it drops the connection if the ack never comes (`ACK_WAIT_MS`). */
  private ackTimer: ReturnType<typeof setTimeout> | null = null;
  private storedUnsent = false;
  /** The server refused this copy's unsent edits as too large: nothing is sent until the person changes something. */
  private tooLarge = false;
  /** The server's state vector as last heard while too large: what a resend is cut against. */
  private serverSv: Uint8Array | null = null;
  /** The person changed something since the refusal: try again once connected. */
  private changedSinceRefusal = false;
  private resendTimer: ReturnType<typeof setTimeout> | null = null;
  /** A resend's deletions are out, waiting for their ack before the rest goes (`resend`). */
  private resendRest: { ackId: number; sv: Uint8Array } | null = null;
  private clashes: readonly LiveClash[] = [];
  private comments: readonly LiveThread[] = [];
  private proposals: readonly LiveProposal[] = [];
  private nextRequest = 0;
  private readonly saves = new Map<number, (r: SaveResult) => void>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly opts: CollabProviderOptions) {
    this.doc = opts.doc ?? new Y.Doc();
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.store = opts.store !== undefined ? opts.store : typeof indexedDB === "undefined" ? null : indexedDbStore();
    this.doc.on("update", this.onDocUpdate);
    this.awareness.on("update", this.onAwarenessUpdate);
    if (typeof window !== "undefined") {
      window.addEventListener("offline", this.onOffline);
      window.addEventListener("online", this.onOnline);
    }
    this.ready = this.connect();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Save a version now (§6.3), with an optional note and an optional name. */
  save(note = "", name?: string): Promise<SaveResult> {
    const ws = this.ws;
    if (!ws || !this.synced || !this.canEdit || this.updating) return Promise.resolve({ ok: false, reason: "offline" });
    const requestId = ++this.nextRequest;
    ws.send(encodeSave(requestId, note, name));
    return new Promise((resolve) => this.saves.set(requestId, resolve));
  }

  destroy(): void {
    this.destroyed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.resendTimer) clearTimeout(this.resendTimer);
    this.stopAckWait();
    if (typeof window !== "undefined") {
      window.removeEventListener("offline", this.onOffline);
      window.removeEventListener("online", this.onOnline);
    }
    this.doc.off("update", this.onDocUpdate);
    awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], "destroy");
    this.awareness.off("update", this.onAwarenessUpdate);
    this.awareness.destroy();
    this.ws?.close(1000);
    this.ws = null;
    this.listeners.clear();
  }

  /** Once, with the first token's epoch: the stored copy goes into the doc, unless it is stale. */
  private async loadLocal(): Promise<void> {
    this.localLoaded = true;
    if (!this.store) return;
    const local = await this.store.load(this.opts.pageId).catch(() => null);
    if (local && local.epoch !== this.epoch) {
      this.lostEdits = local.unsent;
      await this.store.clear(this.opts.pageId).catch(() => {});
    } else if (local) {
      Y.transact(this.doc, () => local.updates.forEach((u) => Y.applyUpdate(this.doc, u)), STORE_ORIGIN);
      this.storedUnsent = local.unsent;
      this.dirty ||= local.unsent;
    }
  }

  /** The claims the provider acts on, read unverified (the server verifies). Sets the epoch once. */
  private readClaims(token: string): { epoch: number } {
    const claims = decodeJwt(token);
    const epoch = Number(claims.epoch);
    if (!Number.isSafeInteger(epoch)) throw new Error("collab: token without an epoch");
    if (this.epoch < 0) this.epoch = epoch;
    this.canEdit = claims.edit === true;
    return { epoch };
  }

  /**
   * After `no-access`, when the person is back (the page calls it as its tab is seen or focused): asks
   * the app once for a token, and connects again if it grants one. Nothing otherwise, and never a retry.
   */
  async resume(): Promise<void> {
    if (this.final !== "no-access" || this.resuming || this.destroyed || this.isReset) return;
    this.resuming = true;
    try {
      const token = await this.opts.token();
      if (this.final !== "no-access" || this.destroyed || this.isReset) return;
      const { epoch } = this.readClaims(token);
      this.final = null;
      this.attempts = 0;
      if (epoch !== this.epoch) return this.toReset();
      this.open(token);
      this.emit();
    } catch {
      // Still refused, or not reachable: it stays as it is until the person is back again.
    } finally {
      this.resuming = false;
    }
  }

  private async connect(): Promise<void> {
    this.timer = null;
    if (this.destroyed || this.isReset || this.final) return;
    let token: string;
    let epoch: number;
    try {
      token = await this.opts.token();
      ({ epoch } = this.readClaims(token));
    } catch (err) {
      if (err instanceof CollabNoAccess) return this.toFinal("no-access");
      return this.retry();
    }
    if (!this.localLoaded) await this.loadLocal();
    if (this.destroyed || this.isReset || this.final) return;
    if (epoch !== this.epoch) return this.toReset();
    this.open(token);
    this.emit();
  }

  private open(token: string): void {
    const Impl = this.opts.WebSocket ?? WebSocket;
    const url = this.opts.url ?? `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/collab`;
    const ws = new Impl(`${url}?token=${encodeURIComponent(token)}`);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => {
      ws.send(encodeWith(MSG.sync, (e) => syncProtocol.writeSyncStep1(e, this.doc)));
      if (this.awareness.getLocalState() !== null) ws.send(this.awarenessMessage([this.doc.clientID]));
    };
    ws.onmessage = (ev: MessageEvent) => this.receive(ws, new Uint8Array(ev.data as ArrayBuffer));
    ws.onclose = (ev: CloseEvent) => this.closed(ws, ev.code, ev.reason);
  }

  private receive(ws: WebSocket, data: Uint8Array): void {
    if (ws !== this.ws) return;
    const d = decoding.createDecoder(data);
    switch (decoding.readVarUint(d)) {
      case MSG.sync: {
        const kind = decoding.readVarUint(d);
        const payload = decoding.readVarUint8Array(d);
        if (kind === syncProtocol.messageYjsSyncStep1) {
          // A server serving again; everything it lacks carries every edit it never acknowledged.
          this.updating = false;
          if (this.tooLarge) {
            // Held back: it was refused, and goes again only once the person has changed something.
            this.serverSv = payload;
            if (this.changedSinceRefusal) this.scheduleResend();
          } else if (this.canEdit) {
            this.sendUpdate(Y.encodeStateAsUpdate(this.doc, payload));
            this.dirty = false;
          }
          this.replayed = true;
        } else {
          Y.applyUpdate(this.doc, payload, this);
          if (kind === syncProtocol.messageYjsSyncStep2) {
            this.synced = this.everSynced = true;
            this.attempts = 0;
          }
        }
        break;
      }
      case MSG.awareness:
        awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(d), this);
        break;
      case MSG.ack:
        this.ackedAck = Math.max(this.ackedAck, decoding.readVarUint(d));
        // An ack came: the connection answers. What is still unacknowledged gets a fresh wait.
        this.stopAckWait();
        if (this.sentAck > this.ackedAck) this.waitForAck(ws);
        if (this.resendRest && this.ackedAck >= this.resendRest.ackId) this.resendTheRest(ws);
        if (!this.unsaved()) this.markUnsent(false);
        break;
      case MSG.notSaved:
        this.refused(readNotSaved(d).stateVector);
        break;
      case MSG.saved: {
        const { requestId, result } = readSaved(d);
        this.saves.get(requestId)?.(result);
        this.saves.delete(requestId);
        break;
      }
      case MSG.updating:
        this.updating = true;
        break;
      case MSG.clashes:
        this.clashes = readClashes(d);
        break;
      case MSG.comments:
        this.comments = readComments(d);
        break;
      case MSG.proposals:
        this.proposals = readProposals(d);
        break;
      case MSG.reset:
        return this.toReset();
    }
    this.emit();
  }

  private closed(ws: WebSocket, code: number, reason: string): void {
    if (ws !== this.ws) return;
    const wasIn = this.synced;
    this.stopAckWait();
    this.ws = null;
    this.replayed = this.synced = false;
    this.resendRest = null;
    // Unacknowledged edits are not resent one by one: the next connection's replay carries them.
    if (this.sentAck > this.ackedAck) this.dirty = true;
    this.ackedAck = this.sentAck;
    for (const resolve of this.saves.values()) resolve({ ok: false, reason: "offline" });
    this.saves.clear();
    const others = [...this.awareness.getStates().keys()].filter((id) => id !== this.doc.clientID);
    awarenessProtocol.removeAwarenessStates(this.awareness, others, this);
    if (code === CLOSE.reset) return this.toReset();
    // Refused for good: a message (4403), or a fresh token as it joined. Reconnecting would only be refused again.
    if (code === CLOSE.refused) return this.toFinal("refused");
    if (code === CLOSE.unauthorised && !wasIn && (reason === "access" || reason === "page")) return this.toFinal("no-access");
    // A message the service would not read: reconnect to keep seeing the page, and send nothing until a change.
    if (code === CLOSE.tooBig) this.refused(null);
    if (code === CLOSE.updating) this.updating = true;
    this.retry();
    this.emit();
  }

  private retry(): void {
    if (this.destroyed || this.isReset || this.final || this.timer) return;
    const base = this.updating ? 1000 : 250;
    const delay = Math.min(MAX_BACKOFF_MS, base * 2 ** this.attempts++) * (0.5 + Math.random() / 2);
    this.timer = setTimeout(() => void this.connect(), delay);
    this.emit();
  }

  /** Refused for good: stop, keep the doc as it is on screen, and say so. Nothing reconnects. */
  private toFinal(why: "no-access" | "refused"): void {
    this.final = why;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.resendTimer) clearTimeout(this.resendTimer);
    this.resendTimer = null;
    const ws = this.ws;
    this.ws = null;
    this.replayed = this.synced = false;
    if (this.sentAck > this.ackedAck) this.dirty = true;
    this.ackedAck = this.sentAck;
    ws?.close(1000);
    const others = [...this.awareness.getStates().keys()].filter((id) => id !== this.doc.clientID);
    awarenessProtocol.removeAwarenessStates(this.awareness, others, this);
    this.emit();
  }

  private toReset(): void {
    if (this.isReset) return;
    this.isReset = true;
    this.lostEdits ||= this.unsaved() || this.storedUnsent;
    this.doc.off("update", this.onDocUpdate);
    if (this.timer) clearTimeout(this.timer);
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000);
    if (this.store) void this.store.clear(this.opts.pageId).catch(() => {});
    this.emit();
  }

  private sendUpdate(update: Uint8Array): void {
    const ackId = ++this.nextAck;
    this.ws!.send(encodeUpdate(ackId, update));
    this.sentAck = ackId;
    if (!this.ackTimer) this.waitForAck(this.ws!);
  }

  /** Drops `ws` if the edits sent on it are still unacknowledged after `ACK_WAIT_MS`. */
  private waitForAck(ws: WebSocket): void {
    this.ackTimer = setTimeout(() => {
      this.ackTimer = null;
      if (ws === this.ws && this.sentAck > this.ackedAck) this.drop(ws);
    }, ACK_WAIT_MS);
  }

  private stopAckWait(): void {
    if (this.ackTimer) clearTimeout(this.ackTimer);
    this.ackTimer = null;
  }

  /**
   * A connection that has stopped answering, taken for closed now (see the header): what it never acknowledged goes
   * with the next connection's replay, as after any close, and the provider reconnects.
   */
  private drop(ws: WebSocket): void {
    if (ws !== this.ws) return;
    this.closed(ws, CLOSE_DROPPED, "");
    ws.close();
  }

  private readonly onOffline = (): void => {
    if (this.ws) this.drop(this.ws);
  };

  /** Back online: a reconnection waiting out its backoff goes now. */
  private readonly onOnline = (): void => {
    if (!this.timer || this.destroyed) return;
    clearTimeout(this.timer);
    this.timer = null;
    this.attempts = 0;
    void this.connect();
  };

  /** Too large (`not-saved`, or close 1009): what was sent and not acknowledged never will be, and is unsent. */
  private refused(serverSv: Uint8Array | null): void {
    this.tooLarge = true;
    this.serverSv = serverSv;
    this.changedSinceRefusal = false;
    this.resendRest = null;
    if (this.resendTimer) clearTimeout(this.resendTimer);
    this.resendTimer = null;
    if (this.sentAck > this.ackedAck) this.dirty = true;
    this.ackedAck = this.sentAck;
  }

  private scheduleResend(): void {
    if (this.resendTimer) clearTimeout(this.resendTimer);
    this.resendTimer = setTimeout(() => this.resend(), RESEND_AFTER_MS);
  }

  /**
   * After a refusal and a change: start over (sync step 1), send the doc's deletions, and once they are
   * acknowledged, what the server lacks with deleted content collected. Deletions take no room, so they
   * are always taken, and the rest is measured against a doc they have already cut down. Offline, it
   * waits for the next connection's step 1.
   */
  private resend(): void {
    this.resendTimer = null;
    const ws = this.ws;
    if (!this.tooLarge || !ws || ws.readyState !== ws.OPEN || !this.replayed || !this.serverSv) return;
    const sv = this.serverSv;
    this.tooLarge = false;
    this.changedSinceRefusal = false;
    ws.send(encodeWith(MSG.sync, (e) => syncProtocol.writeSyncStep1(e, this.doc)));
    this.sendUpdate(Y.encodeStateAsUpdate(this.doc, Y.encodeStateVector(this.doc)));
    this.resendRest = { ackId: this.sentAck, sv };
    this.emit();
  }

  private resendTheRest(ws: WebSocket): void {
    const { sv } = this.resendRest!;
    this.resendRest = null;
    if (ws !== this.ws || this.tooLarge) return;
    this.sendUpdate(collected(this.doc, sv));
    this.dirty = false;
  }

  private unsaved(): boolean {
    return this.dirty || this.sentAck > this.ackedAck;
  }

  private markUnsent(unsent: boolean): void {
    if (!this.store || this.storedUnsent === unsent || this.epoch < 0) return;
    this.storedUnsent = unsent;
    void this.store.setUnsent(this.opts.pageId, unsent).catch(() => {});
  }

  private readonly onDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === STORE_ORIGIN) return;
    const local = origin !== this;
    if (local && !this.canEdit) return;
    if (this.store && this.epoch >= 0) void this.store.append(this.opts.pageId, this.epoch, update).catch(() => {});
    if (!local) return;
    this.markUnsent(true);
    const ws = this.ws;
    if (this.tooLarge) {
      this.dirty = true;
      this.changedSinceRefusal = true;
      this.scheduleResend();
    } else if (ws && ws.readyState === ws.OPEN && this.replayed && !this.updating && !this.resendRest) this.sendUpdate(update);
    else this.dirty = true;
    this.emit();
  };

  private readonly onAwarenessUpdate = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown): void => {
    if (origin === this) return;
    const ws = this.ws;
    if (ws && ws.readyState === ws.OPEN) ws.send(this.awarenessMessage([...added, ...updated, ...removed]));
  };

  private awarenessMessage(ids: number[]): Uint8Array {
    return encodeWith(MSG.awareness, (e) => encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(this.awareness, ids)));
  }

  private emit(): void {
    const status: CollabStatus = this.isReset
      ? "reset"
      : this.final
        ? this.final
        : this.tooLarge
          ? "too-large"
          : this.updating
            ? "updating"
            : !this.synced
              ? this.everSynced || this.attempts > 0
                ? "offline"
                : "connecting"
              : this.unsaved()
                ? "saving"
                : "saved";
    const next = { status, unsaved: this.unsaved(), lostEdits: this.lostEdits, clashes: this.clashes, comments: this.comments, proposals: this.proposals };
    const prev = this.snapshot;
    if (
      prev.status === next.status &&
      prev.unsaved === next.unsaved &&
      prev.lostEdits === next.lostEdits &&
      prev.clashes === next.clashes &&
      prev.comments === next.comments &&
      prev.proposals === next.proposals
    )
      return;
    this.snapshot = next;
    for (const fn of this.listeners) fn();
  }
}

/**
 * What `doc` holds that a server at `sv` lacks, with deleted content collected (a copy with garbage
 * collection on): an undone insertion is sent as the size of a deletion. Yjs keeps undone content in
 * the doc for redo, so the doc's own update would carry it whole.
 */
function collected(doc: Y.Doc, sv: Uint8Array): Uint8Array {
  const copy = new Y.Doc({ gc: true });
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  const update = Y.encodeStateAsUpdate(copy, sv);
  copy.destroy();
  return update;
}
