/**
 * The collab service (design §6.2, §15.1): WebSockets on `/collab`, one `Room` per open page, the
 * LISTEN on `library_doc` that routes other writers' appends to their rooms (and those on clashes, comment
 * threads, proposals and access that tell a room to read again), `/health` and
 * `/metrics`, and the drain a deploy relies on (§15.2).
 *
 * A connection carries its token in the query string (`/collab?token=...`, lib/collab/token.ts). One
 * without a valid token is closed with `CLOSE.unauthorised`; one whose token names an older epoch
 * than the page's is sent `reset` and closed. The service starts not serving: `serve()` opens it,
 * which the entry point (`server.ts`) does only once the app of the same build is healthy.
 *
 * `drain()` is SIGTERM's: refuse new connections, tell every client `updating`, take nothing more
 * from them, finish and acknowledge what is already queued, then close every socket with
 * `CLOSE.updating`. What a client sent after that it still holds, and replays to the next build.
 *
 * With `sweepEveryMs`, serving also starts the sweep (`sweep.ts`): at once, then on that period, it
 * ends the sessions a dead process left live. The entry point sets it; tests call `sweep()`.
 *
 * What one client may cost (`LIMITS`, and `messageLimits` from the doc cap): a message is at most
 * `maxMessageBytes` (past it, the WebSocket closes `CLOSE.tooBig`, which the provider takes as an edit
 * too large to save), a connection sends at most its share of messages and bytes a second (past it, it
 * is closed `CLOSE.busy` and reconnects with backoff), and a person, and a page, hold a bounded number
 * of connections. A frame that breaks the WebSocket protocol closes its socket, never the process.
 */
import http from "node:http";
import { dbHealth } from "@codefox/shared/http/health.ts";
import { sql } from "drizzle-orm";
import type postgres from "postgres";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import type { Db } from "@/lib/db/client";
import { DOC_CHANNEL, parseDocNotice } from "@/lib/doc/log";
import { CLASH_CHANNEL } from "@/lib/write/clash";
import { THREADS_CHANNEL } from "@/lib/comments/live";
import { PROPOSALS_CHANNEL } from "@/lib/proposals/live";
import { SESSION_GRACE_MS, SESSION_IDLE_MS, type SessionHooks } from "@/lib/collab/hooks";
import { ACCESS_CHANNEL } from "@/lib/collab/page-token";
import { CLOSE, encodeReset, encodeUpdating } from "@/lib/collab/protocol";
import { verifyCollabToken } from "@/lib/collab/token";
import { maxDocBytes } from "@/lib/write/doc";
import { Room, type Conn } from "./room";
import { holdRooms, sweepOrphanedSessions } from "./sweep";

/** §15.4: the update log is compacted past 10,000 updates or 5 MB. */
export const COMPACT_AFTER = { updates: 10_000, bytes: 5 * 1024 * 1024 };

/**
 * What one client may cost. A connection may send 200 messages a second (a typist sends a few dozen),
 * with a burst above it for a replay, and a person, and a page, hold a bounded number of connections.
 */
export const LIMITS = {
  messages: { burst: 400, perSecond: 200 },
  connectionsPerUser: 16,
  connectionsPerPage: 200,
};

/**
 * The bytes one client may send, from the doc cap (`LIBRARY_MAX_DOC_MB`, §15.4), so they move with it.
 * A reconnect replays everything the server lacks in one message, and Yjs encodes a doc in up to four
 * times its text: four times the cap holds a whole doc (8 MB at the default 2 MB). A second's share is
 * half of that, with a burst of two messages above it.
 */
export function messageLimits(docBytes: number = maxDocBytes()) {
  const maxMessageBytes = 4 * docBytes;
  return { maxMessageBytes, bytes: { burst: 2 * maxMessageBytes, perSecond: maxMessageBytes / 2 } };
}

export interface CollabServiceOptions {
  db: Db;
  /** The pool `LISTEN` runs on, and the room locks' connection is reserved from. */
  listener: ReturnType<typeof postgres>;
  hooks: SessionHooks;
  /**
   * Whether Foxden Admin lets a person in, decided again as each connection joins and whenever access
   * changes (the entry point passes lib/access/feed.ts `decideAccess`). Unset, everyone: standalone.
   */
  access?: (userId: string) => Promise<boolean>;
  secret: string;
  /** The commit this build reports on `/health`. */
  version: string | null;
  compactAfter?: { updates: number; bytes: number };
  graceMs?: number;
  idleMs?: number;
  /** How often to sweep for orphaned sessions once serving; unset, never. */
  sweepEveryMs?: number;
}

export interface CollabService {
  server: http.Server;
  /** Listens (0 for any free port) and answers the port. */
  listen(port: number, host?: string): Promise<number>;
  /** Starts accepting editors. */
  serve(): void;
  drain(): Promise<void>;
  metrics(): CollabMetrics;
  /** Ends the live sessions no process holds open and nobody wrote to for the idle period. */
  sweep(): Promise<string[]>;
  /** Decides access again for every open connection, as an access notice does for one organisation's. */
  recheckAccess(): void;
}

export interface CollabMetrics {
  serving: boolean;
  draining: boolean;
  pages: number;
  clients: number;
  /** Receipt to acknowledgement of each update, over the last `ACK_WINDOW` (§15.4 wants p95 under 150 ms). */
  ack: { count: number; p50: number; p95: number; p99: number; max: number };
}

const ACK_WINDOW = 10_000;
const HEARTBEAT_MS = 30_000;

export function createCollabService(opts: CollabServiceOptions): CollabService {
  const { db, hooks, secret, version } = opts;
  const limits = messageLimits();
  const graceMs = opts.graceMs ?? SESSION_GRACE_MS;
  const idleMs = opts.idleMs ?? SESSION_IDLE_MS;
  const rooms = new Map<string, Room>();
  const acks: number[] = [];
  let ackNext = 0;
  let serving = false;
  let draining = false;
  let sweeper: ReturnType<typeof setInterval> | null = null;
  const log = (message: string, err?: unknown) => console.error(message, err ?? "");
  // The room locks' connection died, and every lock with it: a sweep or a move elsewhere could now
  // take a page that is open here. Every room closes, and its clients reconnect to a room that holds
  // its lock again.
  const locks = holdRooms(opts.listener, () => {
    log("collab: the room locks' connection was lost; closing every room");
    for (const room of [...rooms.values()]) room.fail("lost");
  });
  const connections = { perUser: new Map<string, number>(), perPage: new Map<string, number>() };

  const ctx = {
    db,
    hooks,
    locks,
    access: opts.access ?? (async () => true),
    compactAfter: opts.compactAfter ?? COMPACT_AFTER,
    onAck(ms: number) {
      acks[ackNext++ % ACK_WINDOW] = ms;
    },
    onClosed(room: Room) {
      if (rooms.get(room.pageId) === room) rooms.delete(room.pageId);
    },
    log,
  };

  async function roomFor(pageId: string): Promise<Room> {
    for (;;) {
      const existing = rooms.get(pageId);
      if (existing && !existing.closing) {
        await existing.load();
        return existing;
      }
      if (existing) {
        await existing.closed;
        continue;
      }
      const room = new Room(pageId, ctx);
      rooms.set(pageId, room);
      try {
        await room.load();
      } catch (err) {
        room.close();
        throw err;
      }
      return room;
    }
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: limits.maxMessageBytes });
  const alive = new WeakSet<WebSocket>();

  async function accept(socket: WebSocket, token: string): Promise<void> {
    socket.binaryType = "nodebuffer";
    alive.add(socket);
    socket.on("pong", () => alive.add(socket));
    // Listening from the first moment: the client speaks as soon as it is open, and what it says
    // while its token is checked and its page loads is kept for the room.
    let conn: Conn | null = null;
    let room: Room | null = null;
    const early: Uint8Array[] = [];
    const messages = bucket(LIMITS.messages);
    const bytesIn = bucket(limits.bytes);
    socket.on("message", (data: RawData) => {
      const bytes = toBytes(data);
      if (!messages(1) || !bytesIn(bytes.byteLength)) return socket.close(CLOSE.busy, "rate");
      if (room && conn) room.receive(conn, bytes);
      else early.push(bytes);
    });
    // A frame that breaks the protocol (too large, bad opcode, bad UTF-8): ws closes the socket.
    socket.on("error", (err) => log("collab: a socket broke the protocol", err.message));
    socket.on("close", () => conn && room?.leave(conn, graceMs));

    const claims = await verifyCollabToken(token, secret);
    if (!claims) return socket.close(CLOSE.unauthorised, "token");
    if (socket.readyState !== socket.OPEN) return;
    const counted = [count(connections.perUser, claims.userId, LIMITS.connectionsPerUser), count(connections.perPage, claims.pageId, LIMITS.connectionsPerPage)];
    socket.on("close", () => counted.forEach((done) => done?.()));
    if (counted.includes(null)) return socket.close(CLOSE.busy, "connections");
    conn = { socket, claims, awarenessIds: new Set() };

    let loaded: Room;
    try {
      loaded = await roomFor(claims.pageId);
    } catch (err) {
      log(`collab: could not open ${claims.pageId}`, err);
      return socket.close(CLOSE.failed, "unavailable");
    }
    if (socket.readyState !== socket.OPEN) return loaded.release(graceMs);
    if (loaded.organisationId !== claims.organisationId) {
      loaded.release(graceMs);
      return socket.close(CLOSE.unauthorised, "page");
    }
    if (claims.epoch !== loaded.epoch) {
      loaded.release(graceMs);
      if (claims.epoch < loaded.epoch) {
        socket.send(encodeReset(loaded.epoch));
        return socket.close(CLOSE.reset, "reset");
      }
      // A token newer than the room: the room missed a purge. Check, and have the client retry.
      loaded.notice(-1);
      return socket.close(CLOSE.failed, "stale");
    }
    let admitted: Awaited<ReturnType<Room["admit"]>> | "failed";
    try {
      admitted = await loaded.admit(conn);
    } catch (err) {
      log(`collab: could not decide access to ${claims.pageId}`, err);
      admitted = "failed";
    }
    if (admitted !== "joined") {
      loaded.release(graceMs);
      return admitted === "refused" ? socket.close(CLOSE.unauthorised, "access") : socket.close(CLOSE.failed, "unavailable");
    }
    if (socket.readyState !== socket.OPEN) return loaded.leave(conn, graceMs);
    room = loaded;
    for (const bytes of early.splice(0)) room.receive(conn, bytes);
  }

  const server = http.createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    if (path === "/health") {
      // Not ok until it serves editors, and not while draining: the updater's gate reads this.
      if (!serving || draining) return reply(503, { ok: false, version });
      void dbHealth(() => db.execute(sql`SELECT 1`), version).then(async (r) => reply(r.status, await r.json()));
      return;
    }
    if (path === "/metrics") return reply(200, metrics());
    reply(404, { error: "not_found" });
  });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://collab");
    if (url.pathname !== "/collab" || !serving || draining) {
      socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => void accept(ws, url.searchParams.get("token") ?? ""));
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        ws.terminate();
        continue;
      }
      alive.delete(ws);
      ws.ping();
    }
  }, HEARTBEAT_MS);
  const idleCheck = setInterval(() => rooms.forEach((r) => r.checkIdle(idleMs)), Math.max(50, Math.min(30_000, idleMs / 4)));

  const listening = opts.listener.listen(
    DOC_CHANNEL,
    (payload) => {
      const notice = parseDocNotice(payload);
      if (notice) rooms.get(notice.pageId)?.notice(notice.lastSeq);
    },
    // (Re)connected: a notice may have been missed while the LISTEN was down.
    () => rooms.forEach((r) => r.notice(-1)),
  );
  const listeningClashes = opts.listener.listen(
    CLASH_CHANNEL,
    (pageId) => rooms.get(pageId)?.clashesChanged(),
    () => rooms.forEach((r) => r.clashesChanged()),
  );
  // A page's comment threads or open proposals changed: its room re-reads them.
  const listeningThreads = opts.listener.listen(
    THREADS_CHANNEL,
    (pageId) => rooms.get(pageId)?.threadsChanged(),
    () => rooms.forEach((r) => r.threadsChanged()),
  );
  const listeningProposals = opts.listener.listen(
    PROPOSALS_CHANNEL,
    (pageId) => rooms.get(pageId)?.proposalsChanged(),
    () => rooms.forEach((r) => r.proposalsChanged()),
  );
  // Who may open pages changed in an organisation: its rooms decide again for every connection.
  const listeningAccess = opts.listener.listen(
    ACCESS_CHANNEL,
    (organisationId) => rooms.forEach((r) => r.organisationId === organisationId && r.accessChanged()),
    () => rooms.forEach((r) => r.accessChanged()),
  );

  const sweep = () => sweepOrphanedSessions(db, hooks, idleMs, log);

  function metrics(): CollabMetrics {
    const sorted = acks.slice().sort((a, b) => a - b);
    const at = (q: number) => (sorted.length ? round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!) : 0);
    let clients = 0;
    for (const r of rooms.values()) clients += r.conns.size;
    return {
      serving,
      draining,
      pages: rooms.size,
      clients,
      ack: { count: ackNext, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: round(sorted[sorted.length - 1] ?? 0) },
    };
  }

  return {
    server,
    async listen(port, host) {
      await Promise.all([listening, listeningClashes, listeningThreads, listeningProposals, listeningAccess]);
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => resolve());
      });
      return (server.address() as { port: number }).port;
    },
    serve() {
      serving = true;
      if (opts.sweepEveryMs && !sweeper) {
        const run = () => void sweep().catch((err) => log("collab: the sweep failed", err));
        run();
        sweeper = setInterval(run, opts.sweepEveryMs);
      }
    },
    async drain() {
      draining = true;
      const updating = encodeUpdating();
      for (const ws of wss.clients) if (ws.readyState === ws.OPEN) ws.send(updating);
      await Promise.all([...rooms.values()].map((r) => r.drain()));
      const closing = [...wss.clients].map((ws) => new Promise<void>((r) => (ws.once("close", () => r()), ws.close(CLOSE.updating, "updating"))));
      await Promise.race([Promise.all(closing), new Promise((r) => setTimeout(r, 2_000))]);
      for (const ws of wss.clients) ws.terminate();
      clearInterval(heartbeat);
      clearInterval(idleCheck);
      if (sweeper) clearInterval(sweeper);
      for (const room of [...rooms.values()]) room.close();
      await locks.close();
      await (await listening).unlisten();
      await (await listeningClashes).unlisten();
      await (await listeningThreads).unlisten();
      await (await listeningProposals).unlisten();
      await (await listeningAccess).unlisten();
      await new Promise<void>((r) => server.close(() => r()));
    },
    metrics,
    sweep,
    recheckAccess() {
      rooms.forEach((r) => r.accessChanged());
    },
  };
}

/** A token bucket: up to `burst` at once, refilled at `perSecond`. Answers whether `n` more fit. */
function bucket({ burst, perSecond }: { burst: number; perSecond: number }): (n: number) => boolean {
  let tokens = burst;
  let at = performance.now();
  return (n) => {
    const now = performance.now();
    tokens = Math.min(burst, tokens + ((now - at) / 1000) * perSecond);
    at = now;
    if (tokens < n) return false;
    tokens -= n;
    return true;
  };
}

/** Counts one more connection under `key`, or null past `max`; the answer uncounts it, once. */
function count(counts: Map<string, number>, key: string, max: number): (() => void) | null {
  const n = counts.get(key) ?? 0;
  if (n >= max) return null;
  counts.set(key, n + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const left = (counts.get(key) ?? 1) - 1;
    if (left > 0) counts.set(key, left);
    else counts.delete(key);
  };
}

function toBytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function round(ms: number): number {
  return Math.round(ms * 10) / 10;
}
