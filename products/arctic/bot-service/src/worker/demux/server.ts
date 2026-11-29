import { createServer } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { decodeDemuxMessage, type DemuxMessage } from "./frames.js";

/**
 * Per-worker audio ingest for the participant-audio lane. Binds an ephemeral
 * port on 127.0.0.1 only — the Meet page runs in the same container and dials
 * ws://127.0.0.1:<port>/?token=…; nothing off-box can reach it. The token is
 * minted per call by real.ts, so a stale page from a previous call can't feed
 * frames into a new meeting.
 *
 * Handler contract mirrors every other lane: malformed input is counted and
 * dropped, `onMessage` failures are swallowed after a bounded warn — the
 * socket layer must never throw into ws internals or tear down the call.
 */
export interface DemuxServerCounters {
  connections: number;
  rejectedConnections: number;
  messages: number;
  bytes: number;
  malformed: number;
}

export interface DemuxServer {
  port: number;
  url: string;
  counters(): DemuxServerCounters;
  stop(): Promise<void>;
}

export function startDemuxServer(opts: {
  token: string;
  onMessage: (message: DemuxMessage) => void;
  warn?: (message: string) => void;
}): Promise<DemuxServer> {
  const warn = opts.warn ?? console.warn;
  const counters: DemuxServerCounters = {
    connections: 0,
    rejectedConnections: 0,
    messages: 0,
    bytes: 0,
    malformed: 0,
  };
  let warnedHandlerError = false;

  const http = createServer();
  const wss = new WebSocketServer({ server: http, maxPayload: 1024 * 1024 });
  const clients = new Set<WebSocket>();

  wss.on("connection", (socket, request) => {
    const token = new URL(request.url ?? "/", "http://127.0.0.1").searchParams.get("token");
    if (token !== opts.token) {
      counters.rejectedConnections += 1;
      socket.close(4401, "bad token");
      return;
    }
    counters.connections += 1;
    clients.add(socket);
    socket.on("close", () => clients.delete(socket));
    socket.on("error", () => {});
    socket.on("message", (data, isBinary) => {
      const payload = isBinary
        ? (Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as Buffer))
        : data.toString();
      counters.bytes += typeof payload === "string" ? payload.length : payload.length;
      const message = decodeDemuxMessage(payload);
      if (!message) {
        counters.malformed += 1;
        return;
      }
      counters.messages += 1;
      try {
        opts.onMessage(message);
      } catch (err) {
        if (!warnedHandlerError) {
          warnedHandlerError = true;
          warn(
            `[participant-audio] frame handler failed (further failures silent): ` +
              `${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    });
  });

  let stopping: Promise<void> | null = null;
  const stop = (): Promise<void> => {
    if (stopping) return stopping;
    stopping = new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      for (const socket of clients) {
        try {
          socket.close(1001, "shutting down");
        } catch {
          /* already gone */
        }
      }
      wss.close(() => {
        http.close(() => finish());
      });
      // A socket that never acknowledges the close must not hold teardown.
      const t = setTimeout(() => {
        for (const socket of clients) socket.terminate();
        finish();
      }, 3_000);
      t.unref?.();
    });
    return stopping;
  };

  return new Promise((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, "127.0.0.1", () => {
      const address = http.address();
      if (address === null || typeof address === "string") {
        reject(new Error("demux server: no bound address"));
        return;
      }
      resolve({
        port: address.port,
        url: `ws://127.0.0.1:${address.port}/?token=${opts.token}`,
        counters: () => ({ ...counters }),
        stop,
      });
    });
  });
}
