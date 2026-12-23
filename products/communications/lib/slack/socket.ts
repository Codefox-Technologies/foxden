import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import type { SlackBackend } from "./backend";
import { liveConnection } from "./connection";
import { acceptSlackSocketEnvelope } from "./inbound";
import { openSlackSecret } from "./secrets";

// An envelope is acked only after it is durably accepted, so a database that is briefly down means Slack sends
// it again. The inbound dedupe key makes a redelivery, or the same envelope on two connections during a
// refresh, one row.

/** The socket this manager drives. Narrow on purpose: a send, a close, and the three things it hears. */
type SlackSocket = { send(data: string): void; close(): void };
type SlackSocketHandlers = { onOpen(): void; onMessage(data: string): void; onClose(): void };

/** How a socket is opened, a port so the connection logic can be driven without Slack. */
export type SlackSocketConnect = (url: string, handlers: SlackSocketHandlers) => Promise<SlackSocket>;

/** Slack's own guidance is a heartbeat every 30 s; §7 reads it as "the worker hasn't been connected since …". */
const SOCKET_HEARTBEAT_MS = 30_000;
/** How long to wait before looking again when there is nothing to connect with (Socket Mode off, no token). */
const SOCKET_IDLE_MS = 5_000;
/** 1 s doubling to 1 min: reconnecting against a Slack that is refusing must not become a hot loop. */
const SOCKET_BACKOFF_FIRST_MS = 1_000;
const SOCKET_BACKOFF_MAX_MS = 60_000;

/** The default: the global WebSocket, which Node has carried since 22. */
const webSocketConnect: SlackSocketConnect = async (url, handlers) => {
  const socket = new WebSocket(url);
  socket.addEventListener("open", () => handlers.onOpen());
  socket.addEventListener("message", (event: MessageEvent) => handlers.onMessage(typeof event.data === "string" ? event.data : ""));
  socket.addEventListener("close", () => handlers.onClose());
  // An error is always followed by a close, so it needs no handling of its own; it is caught only because an
  // unhandled "error" event on a WebSocket throws in Node.
  socket.addEventListener("error", () => undefined);
  return { send: (data) => socket.send(data), close: () => socket.close() };
};

type SlackSocketManager = {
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
