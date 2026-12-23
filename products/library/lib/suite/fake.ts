import { createServer, type Server } from "node:http";
import findFixture from "@codefox/shared/contracts/fixtures/suite-find.json";
import maySeeFixture from "@codefox/shared/contracts/fixtures/suite-may-see.json";
import {
  buildSuiteMintAnswer,
  isSuiteGraphApp,
  buildSuiteReadAnswer,
  parseSuiteMintRequest,
  parseSuiteReadRequest,
  SUITE_READ_PATH,
  type SuiteGraphApp,
  type SuiteMintRefusal,
  type SuiteReadOp,
  type SuiteRecord,
} from "@codefox/shared/contracts/suite-graph.ts";
import { answers, refuse } from "@codefox/shared/suite/door.ts";
import { SUITE_CALL_PATH } from "@codefox/shared/suite/message.ts";
import { readTokensMint } from "@codefox/shared/suite/to-admin-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";

export type FakeParty = "admin" | SuiteGraphApp;

/** A record one product holds, and who may see it: everyone linked there, or these Library user ids. */
export interface FakeRecord extends SuiteRecord {
  app: SuiteGraphApp;
  seenBy: "everyone" | string[];
}

export const FAKE_ORIGINS = {
  admin: "https://admin.example.test",
  fennec: "https://crm.example.test",
  recall: "https://meet.example.test",
  corsac: "https://sign.example.test",
  sechura: "https://work.example.test",
} as const satisfies Record<FakeParty, string>;

/** The fixtures' records, each seen by everyone, plus one Arctic meeting. */
function fixtureRecords(): FakeRecord[] {
  const of = (app: SuiteGraphApp, records: SuiteRecord[]): FakeRecord[] => records.map((r) => ({ ...r, app, seenBy: "everyone" }));
  return [
    ...of("fennec", findFixture.answer.records as SuiteRecord[]),
    ...of("corsac", maySeeFixture.answer.records as SuiteRecord[]),
    { app: "recall", ref: "meeting/m_0a1b2c3d4e5f", title: "Apex weekly", detail: "28 Oct 2026", url: `${FAKE_ORIGINS.recall}/?meeting=m_0a1b2c3d4e5f`, seenBy: "everyone" },
  ];
}

interface FakeCall {
  to: FakeParty;
  op: SuiteReadOp | "mint" | null;
  status: number;
  body: unknown;
}

export interface FakeSuiteOptions {
  /** The secret Admin holds as FEED_SECRET_LIBRARY. */
  feedSecret: string;
  records?: FakeRecord[];
  /** Library user ids Admin knows, and the products each is linked in. Absent: everyone, in every product. */
  people?: Record<string, readonly SuiteGraphApp[]>;
  origins?: Partial<Record<FakeParty, string>>;
  now?: () => Date;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const unb64 = (s: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(Buffer.from(s, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
};

export function fakeSuite(options: FakeSuiteOptions) {
  const origins = { ...FAKE_ORIGINS, ...options.origins };
  const now = options.now ?? (() => new Date());
  const state = {
    records: options.records ?? fixtureRecords(),
    people: options.people,
    calls: [] as FakeCall[],
    down: new Set<FakeParty>(),
    slow: new Map<FakeParty, number>(),
    garbage: new Set<FakeParty>(),
    /** Admin refuses every token for this product with this code. */
    refuse: new Map<SuiteGraphApp, SuiteMintRefusal>(),
  };
  const used = new Set<string>();
  let minted = 0;

  const partyOf = (url: URL): FakeParty | null => (Object.keys(origins) as FakeParty[]).find((p) => new URL(origins[p]).origin === url.origin) ?? null;
  const linked = (userId: string, app: SuiteGraphApp) => !state.people || (state.people[userId] ?? []).includes(app);

  const admin = standInDoor("management", options.feedSecret, [answers(readTokensMint, (data, app) => {
    const parsed = parseSuiteMintRequest(data);
    if (!parsed.ok) return refuse("invalid_body", 400);
    const iat = Math.floor(now().getTime() / 1000);
    return buildSuiteMintAnswer(parsed.request, (ask) => {
        // Library's own grant reaches the graph's three products only; Admin refuses anything else, and so does this.
        if (!isSuiteGraphApp(ask.app)) return { ok: false, refused: "no_grant" };
        const refused = state.refuse.get(ask.app);
        if (refused) return { ok: false, refused };
        if (!linked(parsed.request.appUserId, ask.app)) return { ok: false, refused: "not_linked" };
        const claims = { aud: ask.app, azp: app, op: ask.op, app_user_id: parsed.request.appUserId, jti: `fake-${++minted}`, iat, exp: iat + 60 };
        return { ok: true, token: `${b64({ alg: "EdDSA", typ: "codefox-read+jwt" })}.${b64(claims)}.ZmFrZQ` };
      });
  })]);

  async function read(app: SuiteGraphApp, request: Request): Promise<{ response: Response; op: SuiteReadOp | null }> {
    let body: unknown;
    try {
      body = JSON.parse(await request.text());
    } catch {
      return { response: json(400, { error: "invalid_body" }), op: null };
    }
    const parsed = parseSuiteReadRequest(body, app);
    if (!parsed.ok) return { response: json(400, { error: "invalid_body" }), op: null };
    const { request: asked } = parsed;
    const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
    const claims = unb64(bearer.split(".")[1] ?? "");
    const fresh = claims && typeof claims.exp === "number" && claims.exp > now().getTime() / 1000;
    if (!claims || !fresh || claims.aud !== app || claims.op !== asked.op || used.has(String(claims.jti))) return { response: json(401, { error: "unauthorized" }), op: asked.op };
    used.add(String(claims.jti));
    const userId = String(claims.app_user_id);
    const mine = state.records.filter((r) => r.app === app && (r.seenBy === "everyone" || r.seenBy.includes(userId)));
    const q = asked.op === "find" ? asked.q.toLowerCase() : "";
    // As the products do: a title holding the query, or a document whose id it is exactly.
    const candidates = asked.op === "find" ? mine.filter((r) => r.title.toLowerCase().includes(q) || r.ref === `document/${asked.q}`) : mine;
    return { response: json(200, buildSuiteReadAnswer(app, asked, candidates.map(({ app: _a, seenBy: _s, ...record }) => record))), op: asked.op };
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const party = partyOf(url);
    if (!party) throw new TypeError(`fetch failed: nothing fake at ${url.origin}`);
    if (state.down.has(party)) {
      state.calls.push({ to: party, op: null, status: 0, body: null });
      throw new TypeError(`fetch failed: ${party} is down`);
    }
    const delay = state.slow.get(party);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    const wanted = party === "admin" ? SUITE_CALL_PATH : SUITE_READ_PATH;
    if (request.method !== "POST" || url.pathname !== wanted) return json(404, { error: "not_found" });
    const copy = request.clone();
    const { response, op } = party === "admin" ? { response: await admin(request), op: "mint" as const } : await read(party, request);
    let body: unknown = null;
    try {
      body = JSON.parse(await copy.text());
      if (party === "admin") body = (body as { data: unknown }).data;
    } catch {
      body = null;
    }
    state.calls.push({ to: party, op, status: response.status, body });
    return state.garbage.has(party) ? new Response("<html>gateway error</html>", { status: 200 }) : response;
  }

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const signal = init?.signal;
    if (!signal) return handle(request);
    // A deadline the caller set (AbortSignal.timeout) still applies to a slow fake.
    if (signal.aborted) throw signal.reason;
    return Promise.race([handle(request), new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
  }) as typeof fetch;

  /** Serves one party over HTTP on 127.0.0.1, for a browser test: its origin must be `http://127.0.0.1:<port>`. */
  async function listen(party: FakeParty, port: number): Promise<{ close: () => Promise<void> }> {
    const server: Server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      try {
        const headers = Object.fromEntries(Object.entries(req.headers).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : [])));
        const answer = await handle(new Request(`${origins[party]}${req.url}`, { method: req.method, headers, body: req.method === "POST" ? Buffer.concat(chunks) : undefined }));
        res.writeHead(answer.status, Object.fromEntries(answer.headers.entries()));
        res.end(Buffer.from(await answer.arrayBuffer()));
      } catch {
        req.socket.destroy();
      }
    });
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    return { close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
  }

  return { state, origins, fetch: fetchImpl, handle, listen };
}
