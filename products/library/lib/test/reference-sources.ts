/**
 * A fake of the two sources a room's reference asks (phase 4), for the references' tests and
 * e2e/rooms/reference*.spec.ts: Fennec's lookup door and files route, and Corsac's door and files route, each answering
 * through the shared contracts (`library-fennec`, `library-corsac`, `outsider-delivery`, `files`) with the rules the
 * plan gives them (WS3, WS5). Never a real product.
 *
 * - **Fennec** allows a document version's `view` only while it keeps its own documents, the version is there and
 *   still hashes to the pin, and the document may go outside; the allow is the version's file on its origin.
 * - **Corsac** allows a signed document's `view` only while it is completed and may go outside, the pin is its latest
 *   sealed revision's hash, and the organisation's setting lets this visitor have it: its own recipients (verified),
 *   any verified visitor, or never (`not_configured`). The allow is a 120-second, single-use grant on its files route.
 *   A door message seen before is refused as `stale_request`.
 * - **Faults are switches** a test flips: a source `down`, `slow`, answering `garbage`, or its files route handing
 *   over other bytes than it holds (`swap`). Every ask and every file served is recorded.
 */
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { verifyFileRequest } from "@codefox/shared/contracts/files.ts";
import { CORSAC_LIBRARY_PATH, corsacLibraryFilePath, libraryToCorsacSchema, verifyLibraryToCorsac } from "@codefox/shared/contracts/library-corsac.ts";
import { FENNEC_LIBRARY_LOOKUP_PATH, fennecDocumentFilePath, libraryLookupSchema, verifyLibraryToFennec } from "@codefox/shared/contracts/library-fennec.ts";
import { allowOutsider, denyOutsider, parseOutsiderDeliveryRequest, type OutsiderDeliveryAnswer, type OutsiderDeliveryRequest } from "@codefox/shared/contracts/outsider-delivery.ts";
import { SIGNATURE_HEADER } from "@codefox/shared/contracts/hmac.ts";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { invitees, type ReferenceApp } from "@/lib/db/schema";
import type { BlobStore } from "@/lib/files/store";
import { tokenHash } from "@/lib/rooms/aliases";
import { invite } from "@/lib/rooms/invitees";
import { createRoom } from "@/lib/rooms/rooms";
import { setSuiteLinks } from "@/lib/suite/settings";
import { makePdf } from "@/lib/test/pdf";
import { asBefore0096, seedRoomWorld, type RoomWorld } from "@/lib/test/rooms";
import { seedPerson } from "@/lib/test/shell-factories";
import type { ReferenceDeps } from "@/lib/rooms/references/add";
import type { VisibleRecord } from "@/lib/suite/client";
import { recordKey } from "@/lib/suite/refs";

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export interface FakeDocument {
  app: ReferenceApp;
  /** `dcm_…` (Fennec) or `doc_…` (Corsac). */
  id: string;
  title: string;
  /** Fennec's version id. */
  versionId?: string;
  /** What the source holds now (a new seal or a new file changes its hash). */
  bytes: Buffer;
  /** May go outside: Fennec's not internal, confidential or withdrawn; Corsac's completed, not voided, not private. */
  deliverable?: boolean;
  /** Corsac: the document's recipients. */
  recipients?: string[];
  /** Corsac: completed, but its timestamp revision is still to come, so its find answers no pin yet. */
  sealing?: boolean;
}

export interface FakeAsk {
  app: ReferenceApp;
  request: OutsiderDeliveryRequest;
  answer: OutsiderDeliveryAnswer;
}

export interface FakeSourcesOptions {
  fennec: { origin: string; secret: string };
  corsac: { origin: string; secret: string };
  now?: () => Date;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export function fakeReferenceSources(options: FakeSourcesOptions) {
  const now = options.now ?? (() => new Date());
  const state = {
    documents: [] as FakeDocument[],
    fennecKeepsOwn: true,
    corsacSetting: "recipients" as "recipients" | "any" | "never",
    down: new Set<ReferenceApp>(),
    slow: new Map<ReferenceApp, number>(),
    garbage: new Set<ReferenceApp>(),
    /** The files route hands these bytes for a document instead of what it holds (by document id). */
    swap: new Map<string, Buffer>(),
    asks: [] as FakeAsk[],
    /** Each file a files route served. */
    served: [] as Array<{ app: ReferenceApp; id: string }>,
    /** Door messages refused, by code. */
    refused: [] as string[],
    /** How long an allow is good for: Fennec's 60 s, Corsac's 120 s grant (negative: already past). */
    allowMs: { fennec: 60_000, corsac: 120_000 } as Record<ReferenceApp, number>,
  };
  const grants = new Map<string, { documentId: string; expiresAt: number; used: boolean }>();
  const seen = new Set<string>();
  let granted = 0;

  const docOf = (app: ReferenceApp, id: string) => state.documents.find((d) => d.app === app && d.id === id);

  function decideFennec(request: OutsiderDeliveryRequest): OutsiderDeliveryAnswer {
    const item = request.item;
    if (item.type !== "document-version" || !state.fennecKeepsOwn) return denyOutsider("not_configured");
    const doc = docOf("fennec", item.documentId);
    if (!doc || doc.versionId !== item.versionId) return denyOutsider("not_found");
    if (doc.deliverable === false) return denyOutsider("not_deliverable");
    if (sha256(doc.bytes) !== item.sha256) return denyOutsider("changed");
    return allowOutsider({ url: `${options.fennec.origin}${fennecDocumentFilePath(item.versionId)}`, expiresAt: new Date(now().getTime() + state.allowMs.fennec) });
  }

  function decideCorsac(request: OutsiderDeliveryRequest): OutsiderDeliveryAnswer {
    const item = request.item;
    if (item.type !== "signed-document") return denyOutsider("not_configured");
    const doc = docOf("corsac", item.documentId);
    if (!doc) return denyOutsider("not_found");
    if (doc.deliverable === false) return denyOutsider("not_deliverable");
    if (sha256(doc.bytes) !== item.sha256) return denyOutsider("changed");
    if (state.corsacSetting === "never") return denyOutsider("not_configured");
    if (!request.outsider.verified) return denyOutsider("unverified");
    if (state.corsacSetting === "recipients" && !(doc.recipients ?? []).includes(request.outsider.email)) return denyOutsider("not_recipient");
    const grant = `g${++granted}${Math.random().toString(36).slice(2, 10)}`;
    const expiresAt = now().getTime() + state.allowMs.corsac;
    grants.set(grant, { documentId: doc.id, expiresAt, used: false });
    return allowOutsider({ url: `${options.corsac.origin}${corsacLibraryFilePath(doc.id)}?grant=${grant}`, expiresAt: new Date(expiresAt) });
  }

  async function fennecLookup(request: Request): Promise<Response> {
    const raw = await request.text();
    if (!verifyLibraryToFennec({ rawBody: raw, headers: request.headers, secret: options.fennec.secret, now }).ok) return json(401, { error: "bad_signature" });
    const lookup = libraryLookupSchema.safeParse(JSON.parse(raw));
    if (!lookup.success || lookup.data.type !== "library.outsider.delivery") return json(400, { error: "invalid_body" });
    const parsed = parseOutsiderDeliveryRequest(lookup.data.delivery);
    if (!parsed.ok) return json(200, parsed.answer);
    const answer = decideFennec(parsed.request);
    state.asks.push({ app: "fennec", request: parsed.request, answer });
    return json(200, answer);
  }

  async function corsacDoor(request: Request): Promise<Response> {
    const raw = await request.text();
    const verified = verifyLibraryToCorsac({ rawBody: raw, headers: request.headers, secret: options.corsac.secret, now });
    if (!verified.ok) {
      state.refused.push(verified.code);
      return json(401, { error: verified.code });
    }
    const signature = request.headers.get(SIGNATURE_HEADER) ?? "";
    if (seen.has(signature)) {
      state.refused.push("stale_request");
      return json(401, { error: "stale_request" });
    }
    seen.add(signature);
    const message = libraryToCorsacSchema.safeParse(JSON.parse(raw));
    if (!message.success) return json(400, { error: "invalid_body" });
    const parsed = parseOutsiderDeliveryRequest(message.data.delivery);
    if (!parsed.ok) return json(200, parsed.answer);
    const answer = decideCorsac(parsed.request);
    state.asks.push({ app: "corsac", request: parsed.request, answer });
    return json(200, answer);
  }

  function file(app: ReferenceApp, request: Request, url: URL): Response {
    const verified = verifyFileRequest({
      pathWithQuery: url.pathname + url.search,
      headers: request.headers,
      secretFor: (a) => (a === "library" ? options[app].secret : null),
      allowedApps: ["library"],
      now,
    });
    if (!verified.ok) return json(verified.status, { error: verified.code });
    let doc: FakeDocument | undefined;
    if (app === "fennec") {
      doc = state.documents.find((d) => d.app === "fennec" && url.pathname === fennecDocumentFilePath(d.versionId ?? ""));
    } else {
      const grant = grants.get(url.searchParams.get("grant") ?? "");
      doc = grant && !grant.used && grant.expiresAt > now().getTime() ? docOf("corsac", grant.documentId) : undefined;
      if (doc && url.pathname !== corsacLibraryFilePath(doc.id)) doc = undefined;
      if (grant) grant.used = true;
    }
    if (!doc) return json(404, { error: "not_found" });
    state.served.push({ app, id: doc.id });
    const bytes = state.swap.get(doc.id) ?? doc.bytes;
    return new Response(new Uint8Array(bytes), { status: 200, headers: { "content-type": "application/pdf", "content-length": String(bytes.length) } });
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const app: ReferenceApp | null = url.origin === new URL(options.fennec.origin).origin ? "fennec" : url.origin === new URL(options.corsac.origin).origin ? "corsac" : null;
    if (!app) throw new TypeError(`fetch failed: nothing fake at ${url.origin}`);
    if (state.down.has(app)) throw new TypeError(`fetch failed: ${app} is down`);
    const delay = state.slow.get(app);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    if (state.garbage.has(app)) return new Response("<html>gateway error</html>", { status: 200 });
    if (request.method === "POST" && url.pathname === (app === "fennec" ? FENNEC_LIBRARY_LOOKUP_PATH : CORSAC_LIBRARY_PATH)) return app === "fennec" ? fennecLookup(request) : corsacDoor(request);
    if (request.method === "GET") return file(app, request, url);
    return json(404, { error: "not_found" });
  }

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const signal = init?.signal;
    if (!signal) return handle(request);
    if (signal.aborted) throw signal.reason;
    return Promise.race([handle(request), new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
  }) as typeof fetch;

  /** Serves one source over HTTP on 127.0.0.1, for a browser test: its origin must be `http://127.0.0.1:<port>`. */
  async function listen(app: ReferenceApp, port: number): Promise<{ close: () => Promise<void> }> {
    const server: Server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      try {
        const headers = Object.fromEntries(Object.entries(req.headers).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : [])));
        const answer = await handle(new Request(`${options[app].origin}${req.url}`, { method: req.method, headers, body: req.method === "POST" ? Buffer.concat(chunks) : undefined }));
        res.writeHead(answer.status, Object.fromEntries(answer.headers.entries()));
        res.end(Buffer.from(await answer.arrayBuffer()));
      } catch {
        req.socket.destroy();
      }
    });
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    return { close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
  }

  /** A document's pin as its source holds it now. */
  const pinOf = (doc: FakeDocument) => ({ versionId: doc.app === "fennec" ? (doc.versionId ?? null) : null, sha256: sha256(doc.bytes) });

  /**
   * The pin its source's find answers (the suite graph's `pin`): Fennec's for a version that may go outside while it
   * keeps its own documents; Corsac's for a completed document once its timestamp revision is in. Otherwise none.
   */
  const findPinOf = (doc: FakeDocument): VisibleRecord["pin"] => {
    if (doc.deliverable === false) return undefined;
    if (doc.app === "fennec") return state.fennecKeepsOwn && doc.versionId ? { version: doc.versionId, sha256: sha256(doc.bytes) } : undefined;
    return doc.sealing ? undefined : { sha256: sha256(doc.bytes) };
  };

  /** A document as the person adding it sees it in its product (a find or may-see record). */
  const recordOf = (doc: FakeDocument): VisibleRecord => ({
    app: doc.app,
    type: "document",
    id: doc.id,
    title: doc.title,
    detail: null,
    url: `${options[doc.app].origin}/documents/${doc.id}`,
    ...(doc.app === "corsac" ? { state: doc.deliverable === false ? "voided" : "completed" } : {}),
  });

  /**
   * What an add asks in a test instead of the suite client: the person's own find and may-see in the product, here
   * everything the fake holds unless `hidden` says otherwise. Find matches a title, or a document's id exactly, and
   * answers each document's pin as its source would (`findPinOf`); may-see answers none, as the contract has it.
   */
  const deps = (opts: { hidden?: (doc: FakeDocument) => boolean; unanswered?: boolean } = {}): ReferenceDeps => ({
    find: async (_viewer, app, q) => ({
      records: opts.unanswered
        ? []
        : state.documents
            .filter((d) => d.app === app && !opts.hidden?.(d) && (d.id === q || d.title.toLowerCase().includes(q.toLowerCase())))
            .map((d) => {
              const pin = findPinOf(d);
              return { ...recordOf(d), ...(pin ? { pin } : {}) };
            }),
      unanswered: !!opts.unanswered,
    }),
    maySee: async (_viewer, refs) => {
      const visible = new Map<string, VisibleRecord>();
      if (!opts.unanswered)
        for (const r of refs) {
          const doc = state.documents.find((d) => d.app === r.app && d.id === r.id);
          if (doc && !opts.hidden?.(doc)) visible.set(recordKey(r), recordOf(doc));
        }
      return { visible, unanswered: opts.unanswered ? [...new Set(refs.map((r) => r.app))] : [] };
    },
  });

  return { state, fetch: fetchImpl, handle, listen, pinOf, recordOf, deps };
}

export type FakeReferenceSources = ReturnType<typeof fakeReferenceSources>;

/** The pairs the references' tests set in their environment (each file in its own `vi.hoisted`, before env() is read). */
export const FENNEC_PAIR = { origin: "https://crm.references.test", secret: "library-fennec-pair-secret-for-references-0123456789" };
export const CORSAC_PAIR = { origin: "https://sign.references.test", secret: "library-corsac-pair-secret-for-references-0123456789" };

export interface ReferenceWorld extends RoomWorld {
  admin: Awaited<ReturnType<typeof seedPerson>>;
  roomId: string;
  /** Willem is the NDA's recipient; Zia is invited too, and is not. */
  tokens: { willem: string; zia: string };
  fake: FakeReferenceSources;
  proposal: FakeDocument;
  nda: FakeDocument;
}

const tokenOf = (link: string) => link.split("/").filter(Boolean).pop()!;

/**
 * A room with two invitees, an admin who switched Fennec's and Corsac's links on, and the two sources faked: a Fennec
 * proposal (two pages) and a Corsac NDA (one page) whose recipient is Willem. Nothing is in the room yet.
 */
export async function seedReferenceWorld(opts: { store?: BlobStore; sources?: FakeReferenceSources } = {}): Promise<ReferenceWorld> {
  const w = await seedRoomWorld({ store: opts.store });
  const admin = await seedPerson(w.org, { role: "admin", name: "Ann Admin" });
  for (const app of ["fennec", "corsac"] as const) await setSuiteLinks(getDb(), admin, app, true);
  const roomId = await asBefore0096(await createRoom(getDb(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Apex", preparedFor: null }));
  const willem = tokenOf((await invite(getDb(), w.owner, roomId, { name: "Willem de Klerk", email: "willem@apex.test", send: false })).link);
  const zia = tokenOf((await invite(getDb(), w.owner, roomId, { name: "Zia Mokoena", email: "zia@apex.test", send: false })).link);
  const fake = opts.sources ?? fakeReferenceSources({ fennec: FENNEC_PAIR, corsac: CORSAC_PAIR });
  const proposal: FakeDocument = { app: "fennec", id: "dcm_0apexproposal", versionId: "dcv_0apexproposal2", title: "Apex proposal", bytes: makePdf(["Apex proposal, page one", "Apex proposal, page two"]) };
  const nda: FakeDocument = { app: "corsac", id: "doc_Q2n8xK4pL7aB9cD1", title: "Apex mutual NDA", bytes: makePdf(["Apex mutual NDA, signed by both"]), recipients: ["willem@apex.test"] };
  fake.state.documents.push(proposal, nda);
  return { ...w, admin, roomId, tokens: { willem, zia }, fake, proposal, nda };
}

/** The address an invitee proved: here the one they invited themselves at, which a room takes as proved (lib/rooms/gate/visit.ts). */
export async function proveAddress(token: string): Promise<void> {
  await getDb().update(invitees).set({ selfInvited: true, invitedBy: null }).where(eq(invitees.tokenHash, tokenHash(token)));
}
