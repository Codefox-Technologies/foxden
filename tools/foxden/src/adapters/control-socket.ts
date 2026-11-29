/**
 * The unix socket the control service listens on, and nothing else.
 *
 * This is the one file allowed to listen (`scripts/security-check.sh` check 11), as `adapters/editor.ts` is the one
 * allowed to spawn an editor. Listening is a side effect neither `CommandRunner` nor `FsPort` can express: it is
 * not a command that runs and ends, and it is not a file. So it is an adapter of its own, and it is kept this small
 * on purpose: it turns a request into `ControlRequest`, hands it to the handler it was given, and writes the answer.
 * It decides nothing. Who is let in, which names exist and what runs are all `control/handler.ts`, which is pure
 * and tested without a socket.
 *
 * Three rules it keeps:
 *  - **A unix socket, never a port.** Nothing here can be reached from the network; a caller has to be on the box
 *    (or in a container the socket's directory is mounted into).
 *  - **The body is bounded** (`MAX_BODY_BYTES`): every request is a small JSON object.
 *  - **An error is one fixed sentence.** Whatever a handler throws, the wire says nothing about why.
 *
 * A read can take a while: `updates` asks every product's registry and took about 12 s on a real box. Bun closes a
 * connection that has sent nothing for 10 s by default, so the socket was hung up before the answer and Admin's
 * Products page said "Not known" for every product (soft-launch test). Admin waits up to 70 s for a
 * read, so the service waits longer than that.
 */
import { MAX_BODY_BYTES, type ControlRequest, type ControlResponse } from "../control/contract.ts";

/** Seconds a request may run before Bun closes its connection: above Admin's 70 s wait for a read. */
export const IDLE_TIMEOUT_SECONDS = 90;

export interface SocketServer {
  /** Stops listening. In-flight requests are dropped. */
  stop(): Promise<void>;
  /** Resolves when `stop` has been called: what `foxden console serve` waits on. */
  closed: Promise<void>;
}

/** Listens on `path` and answers each request with `handle`. The caller removes a stale socket file first and sets
 * the new one's mode after, through `FsPort`. */
export type ListenUnix = (path: string, handle: (req: ControlRequest) => Promise<ControlResponse>) => SocketServer;

export const listenUnix: ListenUnix = (path, handle) => {
  let release: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => {
    release = resolve;
  });
  // Bun honours `idleTimeout` on a socket too (`tests/unit/control-socket.test.ts` holds it), but its types list it
  // only for a server on a port, and `server.timeout(request, s)` has no effect on a socket. Hence the spread.
  const idle: object = { idleTimeout: IDLE_TIMEOUT_SECONDS };
  const server = Bun.serve({
    unix: path,
    maxRequestBodySize: MAX_BODY_BYTES,
    ...idle,
    async fetch(request) {
      const url = new URL(request.url);
      const headers: Record<string, string> = {};
      request.headers.forEach((value, name) => {
        headers[name.toLowerCase()] = value;
      });
      const answer = await handle({ method: request.method, path: url.pathname + url.search, headers, body: await request.text() });
      return Response.json(answer.body, { status: answer.status });
    },
    error() {
      return Response.json({ ok: false, error: "the control service could not answer" }, { status: 500 });
    },
  });
  return {
    closed,
    async stop() {
      await server.stop(true);
      release();
    },
  };
};
