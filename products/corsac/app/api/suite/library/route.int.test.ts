import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { buildLibraryToCorsac, signLibraryToCorsac } from "@codefox/shared/contracts/library-corsac.ts";
import { fetchFile } from "@codefox/shared/contracts/files.ts";
import {
  buildOutsiderDeliveryRequest,
  readOutsiderDeliveryAnswer,
  type OutsiderDeliveryAnswer,
} from "@codefox/shared/contracts/outsider-delivery.ts";
import { db } from "@/lib/db/client";
import { adminEvents, artifactRevisions, documents, libraryFileGrants, recipients } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { updateInstanceSettings } from "@/lib/settings";
import { putObject } from "@/lib/storage";

/**
 * Vulpes Library's door, end to end against a real Postgres and the real
 * object store: a message signed as Library signs it, the decision, and the
 * grant spent on the files route through the shared `fetchFile`, exactly as
 * Library will fetch it (pinned origin, the pair's signature, the hash checked).
 *
 * Every refusal is its own case: of the message (signature, window, replay,
 * organisation, body), of the decision (each denial, each setting, a hash that
 * moved), and of the grant (another product, another document, spent, lapsed,
 * no longer deliverable).
 */

const SECRET = "l".repeat(40);
const ORG = "org_codefox_ai";
const RECIPIENT = "willem@apex.example";
const ORIGIN = "http://localhost:3000";

process.env.LIBRARY_CORSAC_SECRET = SECRET;
process.env.ALLOWED_EMAIL_DOMAINS = "codefox.ai";

const created: string[] = [];

interface Signed {
  id: string;
  sha256: string;
  bytes: Buffer;
}

async function seed(over: Partial<typeof documents.$inferInsert> = {}, opts: { revision?: boolean } = {}): Promise<Signed> {
  const id = newId("doc");
  const bytes = Buffer.from(`%PDF-1.7 sealed ${id}\n`);
  await db.insert(documents).values({
    id,
    kind: "document",
    title: `Apex mutual NDA ${id}`,
    visibility: "admins",
    sentAt: new Date(Date.now() - 86_400_000),
    completedAt: new Date(),
    ...over,
  });
  created.push(id);
  await db.insert(recipients).values({ id: newId("rcp"), documentId: id, name: "Willem", email: "Willem@Apex.example", role: "signer" });
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (opts.revision !== false) {
    const art = newId("art");
    const fileKey = `artifacts/${id}/r1-${art}.pdf`;
    await putObject(fileKey, bytes);
    await db.insert(artifactRevisions).values({ id: art, documentId: id, revision: 1, kind: "sealed", sha256, fileKey });
  }
  return { id, sha256, bytes };
}

function delivery(d: { id: string; sha256: string }, outsider: { email?: string; verified?: boolean } = {}) {
  return buildOutsiderDeliveryRequest({
    purpose: "view",
    item: { app: "corsac", type: "signed-document", documentId: d.id, sha256: d.sha256 },
    outsider: { email: outsider.email ?? RECIPIENT, verified: outsider.verified ?? true },
    room: { id: "rom_apex", name: "Apex data room" },
  });
}

function message(body: unknown, opts: { id?: string; orgId?: string; secret?: string; at?: Date } = {}) {
  const raw = JSON.stringify(buildLibraryToCorsac({ orgId: opts.orgId ?? ORG, id: opts.id ?? newId("evt"), delivery: body }));
  const headers = signLibraryToCorsac(raw, opts.secret ?? SECRET, opts.at ? () => opts.at! : undefined);
  return () => new Request(`${ORIGIN}/api/suite/library`, { method: "POST", headers, body: raw });
}

async function door(request: Request): Promise<Response> {
  vi.resetModules(); // env() caches
  const { POST } = await import("./route");
  return POST(request);
}

/** The door's answer to one delivery, as Library reads it. */
async function askRaw(body: unknown): Promise<OutsiderDeliveryAnswer> {
  const res = await door(message(body)());
  expect(res.status).toBe(200);
  return readOutsiderDeliveryAnswer(await res.json());
}

const ask = (d: { id: string; sha256: string }, outsider: { email?: string; verified?: boolean } = {}) => askRaw(delivery(d, outsider));

/** Library's fetch of an allowed URL: the shared `fetchFile`, answered by the files route. */
async function fetchAllowed(url: string, sha256: string, opts: { secret?: string; app?: "library" | "fennec"; orgId?: string } = {}) {
  vi.resetModules();
  const { GET } = await import("./files/[documentId]/route");
  const documentId = decodeURIComponent(new URL(url).pathname.split("/").pop()!);
  return fetchFile({
    ref: { orgId: opts.orgId ?? ORG, app: "corsac", objectId: documentId, filename: "signed.pdf", contentType: "application/pdf", bytes: 0, sha256, href: url },
    app: opts.app ?? "library",
    secret: opts.secret ?? SECRET,
    origin: ORIGIN,
    fetchImpl: (async (input: string, init: RequestInit) => GET(new Request(input, init), { params: Promise.resolve({ documentId }) })) as unknown as typeof fetch,
  });
}

const setDelivery = (libraryRoomDelivery: "recipients" | "any_verified" | "never") => updateInstanceSettings(db, { libraryRoomDelivery });

beforeAll(async () => {
  await setDelivery("recipients");
});

beforeEach(() => {
  process.env.LIBRARY_CORSAC_SECRET = SECRET;
});

afterAll(async () => {
  await setDelivery("recipients");
  await db.delete(artifactRevisions).where(inArray(artifactRevisions.documentId, created));
  await db.delete(documents).where(inArray(documents.id, created));
  await db.delete(adminEvents).where(eq(adminEvents.action, "library_room_delivery.set"));
});

describe("the door: the message itself", () => {
  it("is off until LIBRARY_CORSAC_SECRET is set", async () => {
    delete process.env.LIBRARY_CORSAC_SECRET;
    const res = await door(message(delivery(await seed()))());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "not_configured" });
  });

  it("refuses a bad signature, before anything is parsed", async () => {
    const res = await door(message("anything", { secret: "x".repeat(40) })());
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "bad_signature" });
  });

  it("refuses a message signed outside the window", async () => {
    const res = await door(message(delivery(await seed()), { at: new Date(Date.now() - 10 * 60_000) })());
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "stale_request" });
  });

  it("answers a message once: the same signed bytes again are a replay", async () => {
    const send = message(delivery(await seed()));
    expect((await door(send())).status).toBe(200);
    const replay = await door(send());
    expect(replay.status).toBe(401);
    expect(await replay.json()).toEqual({ error: "stale_request" });
  });

  it("refuses another organisation's message, and a body it cannot read", async () => {
    const other = await door(message(delivery(await seed()), { orgId: "org_elsewhere_example" })());
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({ error: "unknown_org" });

    const raw = JSON.stringify({ v: 1, source: "library", type: "library.something.else" });
    const garbled = await door(new Request(`${ORIGIN}/api/suite/library`, { method: "POST", headers: signLibraryToCorsac(raw, SECRET), body: raw }));
    expect(garbled.status).toBe(400);
    expect(await garbled.json()).toEqual({ error: "invalid_body" });
  });
});

describe("the door: the decision", () => {
  it("allows a completed document to its own verified recipient, as a short grant on the files route", async () => {
    const d = await seed();
    const answer = await ask(d);
    expect(answer).toMatchObject({ allow: true });
    if (!("allow" in answer)) throw new Error("expected an allow");
    expect(answer.url).toMatch(new RegExp(`^${ORIGIN}/api/suite/library/files/${d.id}\\?grant=[0-9A-Za-z]{32}$`));
    const ttl = Date.parse(answer.expiresAt) - Date.now();
    expect(ttl).toBeGreaterThan(60_000);
    expect(ttl).toBeLessThanOrEqual(120_000);
    // Only the grant's hash is kept.
    const [grant] = await db.select().from(libraryFileGrants).where(eq(libraryFileGrants.documentId, d.id));
    expect(grant!.tokenHash).not.toContain(new URL(answer.url).searchParams.get("grant")!);
  });

  it("answers a delivery it cannot read with a deny", async () => {
    expect(await askRaw({ purpose: "view" })).toEqual({ deny: true, reason: "unreadable" });
  });

  it("decides only views of its own signed documents", async () => {
    const signing = buildOutsiderDeliveryRequest({
      purpose: "signing",
      item: { app: "fennec", type: "deal-document", dealId: "dl_apex", kind: "nda" },
      outsider: { email: RECIPIENT, verified: true },
      room: { id: "rom_apex", name: "Apex data room" },
    });
    expect(await askRaw(signing)).toEqual({ deny: true, reason: "not_configured" });
  });

  it("refuses a document that does not exist, is deleted or is a template", async () => {
    expect(await ask({ id: "doc_nothere00000000", sha256: "a".repeat(64) })).toEqual({ deny: true, reason: "not_found" });
    expect(await ask(await seed({ deletedAt: new Date() }))).toEqual({ deny: true, reason: "not_found" });
    expect(await ask(await seed({ kind: "template" }))).toEqual({ deny: true, reason: "not_found" });
  });

  it("refuses a document that is not completed, is voided or declined, or is private", async () => {
    for (const over of [
      { completedAt: null },
      { completedAt: null, sentAt: null },
      { voidedAt: new Date(), completedAt: null },
      { declinedAt: new Date(), completedAt: null },
      { visibility: "private" },
    ]) {
      expect(await ask(await seed(over)), JSON.stringify(over)).toEqual({ deny: true, reason: "not_deliverable" });
    }
  });

  it("says a completed document whose seal has not landed yet is unavailable", async () => {
    expect(await ask(await seed({}, { revision: false }))).toEqual({ deny: true, reason: "unavailable" });
  });

  it("refuses a pinned hash that is not the latest sealed revision's", async () => {
    const d = await seed();
    expect(await ask({ ...d, sha256: "b".repeat(64) })).toEqual({ deny: true, reason: "changed" });
    // A later revision (the timestamp) moves the hash on.
    const art = newId("art");
    await putObject(`artifacts/${d.id}/r2-${art}.pdf`, Buffer.from("%PDF-1.7 timestamped"));
    await db.insert(artifactRevisions).values({ id: art, documentId: d.id, revision: 2, kind: "timestamped", sha256: "c".repeat(64), fileKey: `artifacts/${d.id}/r2-${art}.pdf` });
    expect(await ask(d)).toEqual({ deny: true, reason: "changed" });
    expect(await ask({ ...d, sha256: "c".repeat(64) })).toMatchObject({ allow: true });
  });

  it("by default (its recipients) refuses an unverified visitor and a verified one who is not a recipient", async () => {
    const d = await seed();
    expect(await ask(d, { verified: false })).toEqual({ deny: true, reason: "unverified" });
    expect(await ask(d, { email: "someone@else.example" })).toEqual({ deny: true, reason: "not_recipient" });
    expect(await ask(d, { email: "WILLEM@apex.example" })).toMatchObject({ allow: true });
  });

  it("with any verified visitor, allows a verified stranger and still refuses an unverified one", async () => {
    await setDelivery("any_verified");
    try {
      const d = await seed();
      expect(await ask(d, { email: "someone@else.example" })).toMatchObject({ allow: true });
      expect(await ask(d, { email: "someone@else.example", verified: false })).toEqual({ deny: true, reason: "unverified" });
    } finally {
      await setDelivery("recipients");
    }
  });

  it("with never, refuses even the document's own recipient", async () => {
    await setDelivery("never");
    try {
      expect(await ask(await seed())).toEqual({ deny: true, reason: "not_configured" });
    } finally {
      await setDelivery("recipients");
    }
  });
});

describe("the grant, on the files route", () => {
  async function allowed(d: Signed): Promise<string> {
    const answer = await ask(d);
    if (!("allow" in answer)) throw new Error(`expected an allow, got ${JSON.stringify(answer)}`);
    return answer.url;
  }

  it("serves the sealed PDF once, to Library, and its bytes hash to the pin", async () => {
    const d = await seed();
    const url = await allowed(d);
    const first = await fetchAllowed(url, d.sha256);
    expect(first.ok).toBe(true);
    expect(first.ok && Buffer.from(first.bytes).equals(d.bytes)).toBe(true);
    expect(await fetchAllowed(url, d.sha256)).toEqual({ ok: false, code: "not_found" });
  });

  it("refuses a grant past its time", async () => {
    const d = await seed();
    const url = await allowed(d);
    await db.update(libraryFileGrants).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(libraryFileGrants.documentId, d.id));
    expect(await fetchAllowed(url, d.sha256)).toEqual({ ok: false, code: "not_found" });
  });

  it("serves only Library: another product, another secret or another organisation is refused, and the grant survives", async () => {
    const d = await seed();
    const url = await allowed(d);
    expect(await fetchAllowed(url, d.sha256, { app: "fennec" })).toEqual({ ok: false, code: "unknown_app" });
    expect(await fetchAllowed(url, d.sha256, { secret: "x".repeat(40) })).toEqual({ ok: false, code: "bad_signature" });
    expect(await fetchAllowed(url, d.sha256, { orgId: "org_elsewhere_example" })).toEqual({ ok: false, code: "org_mismatch" });
    // None of those spent it.
    expect((await fetchAllowed(url, d.sha256)).ok).toBe(true);
  });

  it("serves only the document the grant was made for", async () => {
    const [a, b] = [await seed(), await seed()];
    const url = (await allowed(a)).replace(a.id, b.id);
    expect(await fetchAllowed(url, b.sha256)).toEqual({ ok: false, code: "not_found" });
  });

  it("refuses a grant with no grant at all", async () => {
    const d = await seed();
    expect(await fetchAllowed(`${ORIGIN}/api/suite/library/files/${d.id}`, d.sha256)).toEqual({ ok: false, code: "not_found" });
  });

  it("refuses a document made private, or deleted, after the grant", async () => {
    const d = await seed();
    const url = await allowed(d);
    await db.update(documents).set({ visibility: "private" }).where(eq(documents.id, d.id));
    expect(await fetchAllowed(url, d.sha256)).toEqual({ ok: false, code: "not_exportable" });

    const e = await seed();
    const later = await allowed(e);
    await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, e.id));
    expect(await fetchAllowed(later, e.sha256)).toEqual({ ok: false, code: "not_found" });
  });

  it("is off until LIBRARY_CORSAC_SECRET is set", async () => {
    const d = await seed();
    const url = await allowed(d);
    delete process.env.LIBRARY_CORSAC_SECRET;
    expect(await fetchAllowed(url, d.sha256)).toEqual({ ok: false, code: "not_configured" });
  });
});
