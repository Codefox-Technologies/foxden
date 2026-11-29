import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signBody } from "@codefox/shared/contracts/hmac.ts";
import { fileFetchPayload } from "@codefox/shared/contracts/files.ts";
import { db } from "@/lib/db/client";
import { artifactRevisions, documents } from "@/lib/db/schema";
import { updateInstanceSettings } from "@/lib/settings";
import { newId } from "@/lib/ids";
import { putObject } from "@/lib/storage";
import { eq } from "drizzle-orm";

/**
 * The only door bytes leave this product through, end to end: a real HMAC over
 * a real request, against the real database and the real object store.
 *
 * Every `it` names the thing it refuses. The three authorization branches this
 * route adds on top of `verifyFileRequest` — the org, the terminal state and
 * the tombstone — are the whole security value of the seam, and none of them
 * is exercised by the shared contract's own tests.
 */

const SECRET = "f".repeat(40);
const PDF = Buffer.from("%PDF-1.7 sealed\n");

let artifactId: string;
let documentId: string;

/** Signed exactly as `fetchFile` signs it. */
function signedRequest(
  opts: { id?: string; secret?: string; app?: string; org?: string; timestamp?: string } = {},
): Request {
  const id = opts.id ?? artifactId;
  const app = opts.app ?? "fennec";
  const org = opts.org ?? "org_codefox_ai";
  const path = `/api/files/${encodeURIComponent(id)}`;
  const ts = opts.timestamp ?? Math.floor(Date.now() / 1000).toString();
  return new Request(`http://localhost:3000${path}`, {
    headers: {
      "x-codefox-timestamp": ts,
      "x-codefox-app": app,
      "x-codefox-org": org,
      "x-codefox-signature": signBody(
        fileFetchPayload(ts, app as "fennec", path, org),
        opts.secret ?? SECRET,
      ),
      "x-codefox-requested-by": "zoltan@codefox.ai",
    },
  });
}

const call = async (req: Request, id?: string) => {
  vi.resetModules(); // env() caches
  const { GET } = await import("./route");
  return GET(req, { params: Promise.resolve({ objectId: id ?? artifactId }) });
};

async function seedDocument(over: Partial<typeof documents.$inferInsert> = {}) {
  documentId = newId("doc");
  artifactId = newId("art");
  const fileKey = `artifacts/${documentId}/r1-${artifactId}.pdf`;
  await putObject(fileKey, PDF);
  await db.insert(documents).values({
    id: documentId,
    kind: "document",
    title: "SOW - Meridian",
    completedAt: new Date(),
    // Shared with the whole organisation: the only level a peer may fetch (lib/suite/may-leave.ts).
    visibility: "org",
    ...over,
  });
  await db.insert(artifactRevisions).values({
    id: artifactId,
    documentId,
    revision: 1,
    kind: "sealed",
    sha256: "a".repeat(64),
    fileKey,
  });
}

beforeEach(async () => {
  process.env.SUITE_FILE_READERS = "fennec";
  process.env.SUITE_FILE_SECRETS = `fennec=${SECRET}`;
  process.env.ALLOWED_EMAIL_DOMAINS = "codefox.ai";
  await seedDocument();
});

describe("GET /api/files/[objectId]", () => {
  it("serves a sealed artifact to a verified peer", async () => {
    const res = await call(signedRequest());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("content-disposition")).toBe(`inline; filename="SOW - Meridian.pdf"; filename*=UTF-8''SOW%20-%20Meridian.pdf`);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PDF);
  });

  it("serves nobody when no peers are configured — the self-hosted default", async () => {
    process.env.SUITE_FILE_READERS = "";
    const res = await call(signedRequest());
    // The suite's one answer for an unpaired file door (`@codefox/shared/files/serve.ts`).
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "not_configured" });
  });

  it("refuses an app this instance does not serve", async () => {
    const res = await call(signedRequest({ app: "recall" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "unknown_app" });
  });

  it("refuses a request signed with the wrong secret", async () => {
    const res = await call(signedRequest({ secret: "z".repeat(40) }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "bad_signature" });
  });

  it("refuses a signature replayed against a DIFFERENT object", async () => {
    // The signed path carries the object id. Without that, one captured header
    // would be good for every artifact this instance holds. Replay it the way
    // an attacker actually would: same headers, different URL.
    const captured = signedRequest();
    const other = newId("art");
    const replayed = new Request(`http://localhost:3000/api/files/${other}`, {
      headers: captured.headers,
    });
    const res = await call(replayed, other);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "bad_signature" });
  });

  it("refuses a stale request", async () => {
    const stale = (Math.floor(Date.now() / 1000) - 400).toString();
    expect((await call(signedRequest({ timestamp: stale }))).status).toBe(401);
  });

  it("refuses a peer asking on behalf of another org", async () => {
    // Correctly signed for an org this instance does not own — so it passes
    // authentication and is stopped by the org comparison, which is the
    // branch that becomes real tenancy when `documents.org_id` lands.
    const res = await call(signedRequest({ org: "org_someone_else" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "org_mismatch" });
  });

  it("refuses an org header rewritten after signing", async () => {
    // The org is inside the signed string, so tampering with the header is a
    // signature failure and never reaches the org comparison at all.
    const original = signedRequest();
    const headers = new Headers(original.headers);
    headers.set("x-codefox-org", "org_someone_else");
    const res = await call(new Request(original.url, { headers }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "bad_signature" });
  });

  it("refuses an artifact whose document never completed", async () => {
    await seedDocument({ completedAt: null });
    const res = await call(signedRequest());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "not_exportable" });
  });

  it("refuses a document only its managers, or only its owner, may open, as an object that is not there", async () => {
    // Fennec shows what it fetches to every member, so it may fetch only what every member may open here.
    // `lib/suite/leak.int.test.ts` holds the rest: the event, the webhooks, and the paper Fennec's own agent drew.
    for (const visibility of ["admins", "private"]) {
      await seedDocument({ visibility });
      const res = await call(signedRequest());
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    }
  });

  it("refuses an artifact whose document is tombstoned", async () => {
    await seedDocument({ deletedAt: new Date() });
    const res = await call(signedRequest());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("refuses an object that does not exist, without saying so differently", async () => {
    const missing = newId("art");
    const res = await call(signedRequest({ id: missing }), missing);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("serves the timestamped revision too, the copy a peer is handed once the timestamp lands", async () => {
    const other = newId("art");
    const fileKey = `artifacts/${documentId}/r2-${other}.pdf`;
    const stamped = Buffer.from("%PDF-1.7 timestamped\n");
    await putObject(fileKey, stamped);
    await db.insert(artifactRevisions).values({
      id: other,
      documentId,
      revision: 2,
      kind: "timestamped",
      sha256: "b".repeat(64),
      fileKey,
    });
    const res = await call(signedRequest({ id: other }), other);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(stamped);
  });

  it("never serves a dss revision", async () => {
    const other = newId("art");
    await db.insert(artifactRevisions).values({
      id: other,
      documentId,
      revision: 3,
      kind: "dss",
      sha256: "c".repeat(64),
      fileKey: `artifacts/${documentId}/r3-${other}.pdf`,
    });
    const res = await call(signedRequest({ id: other }), other);
    expect(res.status).toBe(404);
  });

  it("answers a refusal with a code and nothing else", async () => {
    const res = await call(signedRequest({ secret: "z".repeat(40) }));
    // This body lands in the calling product's logs; prose here would be an
    // injection channel into somebody else's log aggregator.
    expect(Object.keys(await res.json())).toEqual(["error"]);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("GET /api/files/[objectId], to Vulpes Library", () => {
  const LIBRARY_SECRET = "l".repeat(40);
  const asLibrary = () => signedRequest({ app: "library", secret: LIBRARY_SECRET });

  beforeEach(async () => {
    process.env.SUITE_FILE_READERS = "";
    process.env.LIBRARY_CORSAC_SECRET = LIBRARY_SECRET;
    process.env.LIBRARY_ORIGIN = "https://library.files.test";
    await updateInstanceSettings(db, { libraryFiling: ["signed"], libraryFilingFrom: "all" });
  });

  afterEach(async () => {
    delete process.env.LIBRARY_CORSAC_SECRET;
    delete process.env.LIBRARY_ORIGIN;
    await updateInstanceSettings(db, { libraryFiling: [] });
  });

  it("serves Library what it files: a completed document's sealed PDF, under the door's pair secret", async () => {
    await seedDocument({ visibility: "org" });
    const res = await call(asLibrary());
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PDF);
  });

  it("never serves Library a private document", async () => {
    await seedDocument({ visibility: "private" });
    const res = await call(asLibrary());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "not_exportable" });
  });

  it("serves Library nothing while a manager files nothing", async () => {
    await updateInstanceSettings(db, { libraryFiling: [] });
    const res = await call(asLibrary());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "not_exportable" });
  });

  it("refuses Fennec's pair secret presented as Library", async () => {
    const res = await call(signedRequest({ app: "library", secret: SECRET }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "bad_signature" });
  });

  it("is not a reader at all without Library's origin, whatever the secret", async () => {
    delete process.env.LIBRARY_ORIGIN;
    const res = await call(asLibrary());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "not_configured" });
  });
});

afterEach(async () => {
  await db.delete(artifactRevisions).where(eq(artifactRevisions.documentId, documentId));
  await db.delete(documents).where(eq(documents.id, documentId));
});
