import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import type { SlackBackend } from "./backend";
import { liveConnection } from "./connection";
import { acceptSlackSocketEnvelope } from "./inbound";
import { openSlackSecret } from "./secrets";

// Socket Mode (spec §5.7): for a server Slack cannot reach.
//
// The worker opens one connection per process with the app-level token and pushes every envelope through the same
// accept function the Request URLs use (lib/slack/inbound.ts), then acks it by `envelope_id`. Everything outbound —
// posts, card updates, `response_url` answers — is ordinary HTTPS from this box, so threads, replies and buttons
// all work with no public URL at all; this is the only piece that changes.
//
// What it must not do is lose an envelope. One is acked only after it is durably accepted, so a database that is
// briefly down means Slack sends it again rather than Culpeo forgetting it; and the inbound dedupe key (§5.2) is
// what makes a redelivery — or the same envelope arriving on two connections during a refresh — one row.
//
// The manager has no loop of its own: `turn()` is called by the worker's Slack loop, beside the deliveries, the way
// every other piece of this connector is driven. One connection per process (§5.7).

/** The socket this manager drives. Narrow on purpose: a send, a close, and the three things it hears. */
export type SlackSocket = { send(data: string): void; close(): void };
export type SlackSocketHandlers = { onOpen(): void; onMessage(data: string): void; onClose(): void };

/**
 * How a socket is opened — the seam the tests drive.
 *
 * DEPARTURE from §12's "a fake socket server": the fake is at this port rather than a WebSocket server inside
 * `tests/fakes/slack.ts`. Node has no WebSocket server built in, so a real one means either a new dependency or
 * hand-rolling RFC 6455 framing in a test fake, and neither tests anything this file decides. What this file
 * decides — when to ack, how a disconnect warning is handled, the heartbeat, one row per envelope — is exactly
 * what the port lets a test drive.
 */
export type SlackSocketConnect = (url: string, handlers: SlackSocketHandlers) => Promise<SlackSocket>;

/** Slack's own guidance is a heartbeat every 30 s; §7 reads it as "the worker hasn't been connected since …". */
export const SOCKET_HEARTBEAT_MS = 30_000;
/** How long to wait before looking again when there is nothing to connect with (Socket Mode off, no token). */
export const SOCKET_IDLE_MS = 5_000;
/** 1 s doubling to 1 min: reconnecting against a Slack that is refusing must not become a hot loop. */
export const SOCKET_BACKOFF_FIRST_MS = 1_000;
export const SOCKET_BACKOFF_MAX_MS = 60_000;

/** The default: the global WebSocket, which Node has carried since 22. */
export const webSocketConnect: SlackSocketConnect = async (url, handlers) => {
  const socket = new WebSocket(url);
  socket.addEventListener("open", () => handlers.onOpen());
  socket.addEventListener("message", (event: MessageEvent) => handlers.onMessage(typeof event.data === "string" ? event.data : ""));
  socket.addEventListener("close", () => handlers.onClose());
  // An error is always followed by a close, so it needs no handling of its own; it is caught only because an
  // unhandled "error" event on a WebSocket throws in Node.
  socket.addEventListener("error", () => undefined);
  return { send: (data) => socket.send(data), close: () => socket.close() };
};

export type SlackSocketManager = {
  /** One turn: connect if there is something to connect with, otherwise keep the heartbeat fresh. Never throws. */
  turn(): Promise<void>;
  /** Everything the socket has handed over has been processed (what a test awaits after feeding an envelope). */
  settle(): Promise<void>;
  stop(): Promise<void>;
  /** Envelopes acked, and whether a socket is open: the two things a test and the worker's log care about. */
  readonly acked: number;
  readonly open: boolean;
};

export function startSlackSocket(
  db: Database,
  backend: SlackBackend,
  options: { connect?: SlackSocketConnect; now?: () => number } = {},
): SlackSocketManager {
  const connect = options.connect ?? webSocketConnect;
  const now = options.now ?? (() => Date.now());
  let stopping = false;
  let socket: SlackSocket | null = null;
  // Each connection gets a generation, so a socket that closes after it has been replaced cannot clear the
  // replacement — which is exactly the sequence a `disconnect` warning produces.
  let generation = 0;
  let acked = 0;
  let failures = 0;
  let nextAttemptAt = 0;
  let heartbeatAt = 0;
  let connectionId: string | null = null;
  // Envelopes are handled one at a time, in the order Slack sent them, and `settle()` waits for the queue.
  let queue: Promise<void> = Promise.resolve();

  async function heartbeat(force = false): Promise<void> {
    if (!connectionId || (!force && now() - heartbeatAt < SOCKET_HEARTBEAT_MS)) return;
    heartbeatAt = now();
    await db.execute(sql`update slack_connections set socket_seen_at = clock_timestamp() where id = ${connectionId}`).catch(() => undefined);
  }

  /** The connection an envelope arrived on, so its ack goes back the way it came. */
  type Connection = { socket: SlackSocket | null };

  async function handle(raw: string, from: Connection): Promise<void> {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = typeof message.type === "string" ? message.type : "";
    if (type === "hello") {
      await heartbeat(true);
      return;
    }
    if (type === "disconnect") {
      // Slack warns before it closes one (Appendix A §3). The replacement is opened *first*, so there is never a
      // window with no socket, and the old one is closed once the new one is up: two for a moment is well inside
      // the ten Slack allows. Nothing in flight is lost, because nothing is acked until it is stored.
      const old = socket;
      socket = null;
      await open().catch(() => undefined);
      old?.close();
      return;
    }
    const envelopeId = typeof message.envelope_id === "string" ? message.envelope_id : null;
    if (!envelopeId) return;
    const answer = await acceptSlackSocketEnvelope(db, { type, payload: (message.payload ?? {}) as Record<string, unknown> });
    // Acked only once it is safely stored, or was never worth storing. A 5xx is not acked: Slack sends it again,
    // and the dedupe key makes the second copy a no-op if the first did land after all. The ack goes back on the
    // connection that delivered it, which may no longer be the current one.
    if (answer.status >= 500) return;
    from.socket?.send(JSON.stringify({ envelope_id: envelopeId }));
    acked++;
    await heartbeat();
  }

  async function open(): Promise<void> {
    const connection = await liveConnection(db);
    connectionId = connection?.id ?? null;
    if (!connection || connection.transport !== "socket" || connection.state !== "active") return;
    const appToken = connection.app_token_box ? openSlackSecret(connection.app_token_box) : null;
    if (!appToken) return;
    const opened = await backend.openSocket(appToken);
    if (opened.kind !== "ok") {
      // A token Slack refuses is recorded for Settings as a code, never a value. The manager keeps trying, because
      // pasting a working app-level token is the fix and it should need no restart.
      if (opened.kind === "token") {
        await db.execute(sql`
          update slack_connections set last_error = ${opened.code}, last_error_at = clock_timestamp()
          where id = ${connection.id} and last_error is distinct from ${opened.code}`).catch(() => undefined);
      }
      throw new Error(opened.kind);
    }
    const mine = ++generation;
    const self: Connection = { socket: null };
    self.socket = await connect(opened.value.url, {
      onOpen: () => { failures = 0; },
      onMessage: (data) => { queue = queue.then(() => handle(data, self)).catch(() => undefined); },
      onClose: () => { if (mine === generation) socket = null; },
    });
    // Superseded while it was connecting (a second disconnect warning): the newer one stands and this one goes.
    if (mine !== generation) {
      self.socket.close();
      return;
    }
    socket = self.socket;
    failures = 0;
    await heartbeat(true);
  }

  return {
    async turn() {
      if (stopping) return;
      if (socket) return heartbeat();
      if (now() < nextAttemptAt) return;
      try {
        await open();
        // Connected, or nothing to connect with: either way, look again on the idle clock.
        nextAttemptAt = now() + (socket ? 0 : SOCKET_IDLE_MS);
      } catch {
        failures++;
        nextAttemptAt = now() + Math.min(SOCKET_BACKOFF_MAX_MS, SOCKET_BACKOFF_FIRST_MS * 2 ** (failures - 1));
      }
    },
    async settle() {
      await queue.catch(() => undefined);
    },
    async stop() {
      stopping = true;
      socket?.close();
      socket = null;
      await queue.catch(() => undefined);
    },
    get acked() { return acked; },
    get open() { return socket !== null; },
  };
}
