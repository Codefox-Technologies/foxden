import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A loopback-only fake of the Telnyx REST API (slice 2), for
 * `CAPE_TELNYX_API_BASE`-style tests: the driver's client is pointed at it and
 * every request it makes is recorded — method, path, query, form body and the
 * bearer — so a test can show exactly what would have reached Telnyx. Routes
 * are `METHOD /path-regex` → a handler; anything unrouted is Telnyx's 404.
 * Slice 3 adds the JSON verbs the telephony-credential API uses (`body` is the
 * raw request body) and `text` replies (its access-token endpoint). The hold
 * media add `PUT`, the raw bytes and content type of a multipart
 * upload (`raw`, `contentType`) and `bytes` replies (a media download).
 */
export interface FakeRequest { method: string; path: string; query: URLSearchParams; form: URLSearchParams; body: string; raw: Buffer;
  contentType: string | null; authorization: string | null }
/** `destroy` (slice 7, X6): drop the connection instead of answering. */
export type FakeReply = { status?: number; json?: unknown; text?: string; bytes?: Uint8Array; destroy?: boolean };
type Handler = (req: FakeRequest, match: RegExpMatchArray) => FakeReply | Promise<FakeReply>;

export interface FakeTelnyx {
  url: string;
  requests: FakeRequest[];
  on(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: RegExp, handler: Handler): void;
  /** Slice 7 (X8): called once a routed reply has been flushed to the client. */
  onFinish: ((req: FakeRequest, status: number) => void) | null;
  reset(): void;
  close(): Promise<void>;
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

export async function startFakeTelnyx(): Promise<FakeTelnyx> {
  let routes: Array<{ method: string; path: RegExp; handler: Handler }> = [];
  const requests: FakeRequest[] = [];
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const raw = await readBody(req), body = raw.toString("utf8");
    const recorded: FakeRequest = { method: req.method ?? "GET", path: decodeURIComponent(url.pathname), query: url.searchParams,
      form: new URLSearchParams(body), body, raw, contentType: req.headers["content-type"] ?? null, authorization: req.headers.authorization ?? null };
    requests.push(recorded);
    // As the live TeXML API does (422, seen not in the docs): a list page over 20 is refused.
    const pageSize = recorded.path.startsWith("/v2/texml/") ? recorded.query.get("PageSize") : null;
    if (pageSize !== null && !(Number(pageSize) <= 20)) {
      res.writeHead(422, { "content-type": "application/json" });
      res.end(JSON.stringify({ errors: [{ detail: "PageSize must be at most 20" }] }));
      return;
    }
    for (const r of routes) {
      const m = r.method === recorded.method ? recorded.path.match(r.path) : null;
      if (!m) continue;
      const reply = await r.handler(recorded, m);
      if (reply.destroy) { res.socket?.destroy(); return; }
      res.on("finish", () => fake.onFinish?.(recorded, reply.status ?? 200));
      if (reply.bytes !== undefined) {
        res.writeHead(reply.status ?? 200, { "content-type": "application/octet-stream" });
        res.end(Buffer.from(reply.bytes));
        return;
      }
      if (reply.text !== undefined) {
        res.writeHead(reply.status ?? 200, { "content-type": "text/plain" });
        res.end(reply.text);
        return;
      }
      res.writeHead(reply.status ?? 200, { "content-type": "application/json" });
      res.end(JSON.stringify(reply.json ?? {}));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ errors: [{ detail: "Resource not found" }] }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const fake: FakeTelnyx = {
    url: `http://127.0.0.1:${port}`,
    requests,
    onFinish: null,
    on(method, path, handler) { routes.push({ method, path, handler }); },
    reset() { routes = []; requests.length = 0; fake.onFinish = null; },
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
  return fake;
}
