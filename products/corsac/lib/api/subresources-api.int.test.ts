import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq } from "drizzle-orm";
import { GET as auditLogGET } from "@/app/api/v1/documents/[id]/audit-log/route";
import { GET as certificateGET } from "@/app/api/v1/documents/[id]/certificate/route";
import { GET as downloadGET } from "@/app/api/v1/documents/[id]/download/route";
import { POST as fieldsPOST } from "@/app/api/v1/documents/[id]/fields/route";
import { POST as recipientsPOST } from "@/app/api/v1/documents/[id]/recipients/route";
import { PATCH as recipientPATCH } from "@/app/api/v1/recipients/[id]/route";
import { GET as signingUrlGET } from "@/app/api/v1/recipients/[id]/signing-url/route";
import { GET as chainGET } from "@/app/verify/[vtoken]/chain/route";
import { createApiKey } from "@/lib/api/keys";
import {
  acceptConsent,
  completeCeremony,
  insertField,
  loadCeremony,
  recordViewed,
} from "@/lib/ceremony/actions";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import {
  accessLog,
  apiKeys,
  artifactRevisions,
  documents,
  instanceSettings,
  recipients,
  users,
} from "@/lib/db/schema";
import { addField, type FieldRow } from "@/lib/documents/fields";
import { addRecipient, type RecipientRow } from "@/lib/documents/recipients";
import { createDocument, sendDocument } from "@/lib/documents/service";
import { listEvents } from "@/lib/documents/test-helpers";
import { newId } from "@/lib/ids";
import { runChainAnchor, runTerminalSeal, runTimestamp } from "@/lib/seal/pipeline";
import { getInstanceSettings } from "@/lib/settings";
import { getObject } from "@/lib/storage";
import { startMockTsa } from "@/lib/test/mock-tsa";

/**
 * /api/v1 document sub-resources (spec §5/§7/§8) — recipients, fields,
 * downloads, audit log, signing-url. Route handlers called directly against
 * the real services and scratch DB. Every JSON response body is captured so
 * the final leak sweep can assert signing tokens escape NOWHERE except the
 * signing-url endpoint.
 */

const BASE = "http://localhost/api/v1";
const meta = { ip: "203.0.113.5", userAgent: "vitest" };

/** 1×1 red PNG — insertField embeds signature images for real. */
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

let apiKey: string;
let keyUserId: string;

// Leak-sweep bookkeeping: every JSON body from tasks 2–3 routes (except the
// sanctioned signing-url response) lands in `captured`; every signing token
// this suite ever mints lands in `seededTokens`.
const captured: string[] = [];
const seededTokens: string[] = [];

async function jread<T = Record<string, unknown>>(res: Response): Promise<T> {
  const text = await res.text();
  captured.push(text);
  return JSON.parse(text) as T;
}

beforeAll(async () => {
  keyUserId = newId("usr");
  await db.insert(users).values({
    id: keyUserId,
    email: `subres-api-${keyUserId}@test.local`,
    name: "Subresources API",
    passwordHash: "x",
  });
  ({ key: apiKey } = await createApiKey(db, { label: "subres-api", createdBy: keyUserId }));
});

// Leave `users` the way we found it (the auth suite bootstraps first-boot
// against an empty table; file order is sequencer-dependent).
afterAll(async () => {
  await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, keyUserId));
  await db.delete(apiKeys).where(eq(apiKeys.createdBy, keyUserId));
  await db.delete(users).where(eq(users.id, keyUserId));
});

const auth = () => ({ authorization: `Bearer ${apiKey}` });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonReq = (path: string, method: string, body: unknown) =>
  new Request(`${BASE}${path}`, {
    method,
    headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

/** Draft with signers (plus a signature field each), through the real services. */
async function seedDraft(
  title: string,
  opts: { signers?: number; fields?: boolean } = {},
): Promise<{ id: string; signers: RecipientRow[]; fields: FieldRow[] }> {
  const { id } = await createDocument(db, {
    ownerId: keyUserId, // /api/v1 is owner-scoped: an unowned seed is a 404
    title,
    pdf: { bytes: await pdfBytes(), filename: "seed.pdf" },
  });
  const signers: RecipientRow[] = [];
  const flds: FieldRow[] = [];
  for (let i = 0; i < (opts.signers ?? 0); i++) {
    const s = await addRecipient(db, id, {
      name: `Signer ${i + 1}`,
      email: `signer${i + 1}-${id}@test.local`,
      role: "signer",
    });
    signers.push(s);
    seededTokens.push(s.signingToken!);
    if (opts.fields !== false)
      flds.push(
        await addField(db, id, {
          recipientId: s.id,
          type: "signature",
          page: 1,
          x: 0.1,
          y: 0.1 + i * 0.1,
          w: 0.25,
          h: 0.05,
          required: true,
        }),
      );
  }
  return { id, signers, fields: flds };
}

async function tokenOf(recipientId: string): Promise<string> {
  const [row] = await db
    .select({ signingToken: recipients.signingToken })
    .from(recipients)
    .where(eq(recipients.id, recipientId));
  return row.signingToken!;
}

describe("POST /api/v1/documents/{id}/recipients", () => {
  it("1. adds to a draft with 201; refuses a pending doc with 409; unknown keys → loud 422", async () => {
    const { id } = await seedDraft("Recipients Draft");
    const res = await recipientsPOST(
      jsonReq(`/documents/${id}/recipients`, "POST", {
        name: "Nia",
        email: "nia@test.local",
        role: "signer",
      }),
      ctx(id),
    );
    expect(res.status).toBe(201);
    const body = await jread(res);
    expect(body.id).toMatch(/^rcp_/);
    expect(body.email).toBe("nia@test.local");
    expect(body.role).toBe("signer");
    seededTokens.push(await tokenOf(body.id as string));

    const strict = await recipientsPOST(
      jsonReq(`/documents/${id}/recipients`, "POST", {
        name: "Sneaky",
        email: "sneaky@test.local",
        role: "signer",
        order_index: 1,
      }),
      ctx(id),
    );
    expect(strict.status).toBe(422);
    const strictBody = await jread<{ title: string; detail: string }>(strict);
    expect(strictBody.title).toBe("Validation failed");
    expect(strictBody.detail).toContain("order_index");

    const pending = await seedDraft("Recipients Pending", { signers: 1 });
    await sendDocument(db, pending.id);
    const refused = await recipientsPOST(
      jsonReq(`/documents/${pending.id}/recipients`, "POST", {
        name: "Late",
        email: "late@test.local",
        role: "signer",
      }),
      ctx(pending.id),
    );
    expect(refused.status).toBe(409);
    expect(refused.headers.get("content-type")).toBe("application/problem+json");
    expect((await jread<{ detail: string }>(refused)).detail).toMatch(/void and reissue/);
  });
});

describe("PATCH /api/v1/recipients/{id}", () => {
  it("2. pending-unviewed edit rotates the token + re-sends (evidence in the chain); viewed → 409", async () => {
    const { id, signers } = await seedDraft("Patch Target", { signers: 1 });
    await sendDocument(db, id);
    const tokenBefore = signers[0].signingToken!;

    const res = await recipientPATCH(
      jsonReq(`/recipients/${signers[0].id}`, "PATCH", {
        name: "Renamed Signer",
        email: `renamed-${id}@test.local`,
      }),
      ctx(signers[0].id),
    );
    expect(res.status).toBe(200);
    const body = await jread(res);
    expect(body.name).toBe("Renamed Signer");
    expect(body.email).toBe(`renamed-${id}@test.local`);

    // §5 evidence: token rotated, old link dead — and the chain says so.
    const tokenAfter = await tokenOf(signers[0].id);
    expect(tokenAfter).not.toBe(tokenBefore);
    seededTokens.push(tokenAfter);
    const events = await listEvents(db, id);
    const types = events.map((e) => e.type);
    expect(types).toContain("recipient_updated");
    const sent = events.filter((e) => e.type === "sent");
    expect(sent).toHaveLength(2); // original invite + fresh invite to the new address
    expect((sent[1].payload as { email: string }).email).toBe(`renamed-${id}@test.local`);
    expect(types.indexOf("recipient_updated")).toBeLessThan(types.lastIndexOf("sent"));

    // Once viewed, the recipient is immutable — void and reissue (spec §5).
    await db
      .update(recipients)
      .set({ viewedAt: new Date() })
      .where(eq(recipients.id, signers[0].id));
    const refused = await recipientPATCH(
      jsonReq(`/recipients/${signers[0].id}`, "PATCH", { name: "Too Late" }),
      ctx(signers[0].id),
    );
    expect(refused.status).toBe(409);
    expect((await jread<{ detail: string }>(refused)).detail).toMatch(/void and reissue/);
  });
});

describe("POST /api/v1/documents/{id}/fields", () => {
  it("3. places an in-bounds field with 201; out-of-range fractions → 422 with the geometry message", async () => {
    const { id, signers } = await seedDraft("Fields Draft", { signers: 1, fields: false });
    const good = await fieldsPOST(
      jsonReq(`/documents/${id}/fields`, "POST", {
        recipientId: signers[0].id,
        type: "signature",
        page: 1,
        x: 0.1,
        y: 0.1,
        w: 0.25,
        h: 0.05,
        required: true,
      }),
      ctx(id),
    );
    expect(good.status).toBe(201);
    const body = await jread(good);
    expect(body.id).toMatch(/^fld_/);
    expect(body).toMatchObject({ recipientId: signers[0].id, type: "signature", page: 1 });

    const bad = await fieldsPOST(
      jsonReq(`/documents/${id}/fields`, "POST", {
        recipientId: signers[0].id,
        type: "signature",
        page: 1,
        x: 0.9,
        y: 0.1,
        w: 0.3, // x + w > 1
        h: 0.05,
      }),
      ctx(id),
    );
    expect(bad.status).toBe(422);
    expect(bad.headers.get("content-type")).toBe("application/problem+json");
    expect((await jread<{ detail: string }>(bad)).detail).toMatch(/out of page bounds/);
  });
});

describe("POST /api/v1/documents/{id}/fields, choice fields", () => {
  it("places a dropdown with options (201, echoed), and refuses a bad or missing list with 422", async () => {
    const { id, signers } = await seedDraft("Choice Draft", { signers: 1, fields: false });
    const base = { recipientId: signers[0].id, page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.04 };
    const good = await fieldsPOST(
      jsonReq(`/documents/${id}/fields`, "POST", { ...base, type: "dropdown", options: ["Yes", "No"] }),
      ctx(id),
    );
    expect(good.status).toBe(201);
    expect(await jread(good)).toMatchObject({ type: "dropdown", options: ["Yes", "No"] });

    for (const options of [undefined, [], ["a", "a"], ["x".repeat(101)]]) {
      const res = await fieldsPOST(
        jsonReq(`/documents/${id}/fields`, "POST", { ...base, y: 0.3, type: "radio", options }),
        ctx(id),
      );
      expect(res.status).toBe(422);
    }
    const onText = await fieldsPOST(
      jsonReq(`/documents/${id}/fields`, "POST", { ...base, y: 0.5, type: "text", options: ["a"] }),
      ctx(id),
    );
    expect(onText.status).toBe(422);
  });
});

describe("GET /api/v1/recipients/{id}/signing-url", () => {
  it("4. pending signer → the sanctioned URL; CC → 404; draft → 409", async () => {
    const { id, signers } = await seedDraft("Signing URL Doc", { signers: 1 });
    const cc = await addRecipient(db, id, { name: "Copy Cat", email: `cc-${id}@test.local`, role: "cc" });
    await sendDocument(db, id);

    const res = await signingUrlGET(
      new Request(`${BASE}/recipients/${signers[0].id}/signing-url`, { headers: auth() }),
      ctx(signers[0].id),
    );
    expect(res.status).toBe(200);
    // Deliberately NOT captured: this is the one sanctioned token egress.
    const body = (await res.json()) as { url: string };
    expect(body.url).toBe(`${env().BASE_URL}/sign/${await tokenOf(signers[0].id)}`);

    const ccRes = await signingUrlGET(
      new Request(`${BASE}/recipients/${cc.id}/signing-url`, { headers: auth() }),
      ctx(cc.id),
    );
    expect(ccRes.status).toBe(404);
    expect((await jread<{ detail: string }>(ccRes)).detail).toMatch(/CC/);

    const draft = await seedDraft("Signing URL Draft", { signers: 1 });
    const draftRes = await signingUrlGET(
      new Request(`${BASE}/recipients/${draft.signers[0].id}/signing-url`, { headers: auth() }),
      ctx(draft.signers[0].id),
    );
    expect(draftRes.status).toBe(409);
    expect((await jread<{ detail: string }>(draftRes)).detail).toMatch(/draft/);
  });
});

describe("downloads + audit log", () => {
  let tsa: Awaited<ReturnType<typeof startMockTsa>>;
  let sealedId: string;
  const DEFAULT_TSA_URLS = ["http://timestamp.digicert.com", "https://timestamp.sectigo.com"];

  // One completed doc sealed + timestamped + chain-anchored through the REAL
  // pipeline (mock TSA only), shared by the download and audit-log tests.
  beforeAll(async () => {
    tsa = await startMockTsa();
    await getInstanceSettings(db); // self-seeds the row
    await db.update(instanceSettings).set({ tsaUrls: [tsa.url] }).where(eq(instanceSettings.id, "default"));

    const { id, signers, fields } = await seedDraft("Sealed Download Doc", { signers: 1 });
    await sendDocument(db, id);
    const token = signers[0].signingToken!;
    await loadCeremony(db, token);
    await recordViewed(db, token, meta);
    await acceptConsent(db, token, meta);
    await insertField(db, token, { fieldId: fields[0].id, signaturePng: PNG_1PX, signatureMode: "type" }, meta);
    await completeCeremony(db, token, meta);
    await runTerminalSeal(db, id);
    await runTimestamp(db, id, { attempts: 1, maxAttempts: 11 });
    const completed = (await listEvents(db, id)).find((e) => e.type === "completed")!;
    await runChainAnchor(db, { documentId: id, seq: completed.seq, headHash: completed.eventHash });
    sealedId = id;
  }, 120_000);

  afterAll(async () => {
    await db
      .update(instanceSettings)
      .set({ tsaUrls: DEFAULT_TSA_URLS })
      .where(eq(instanceSettings.id, "default"));
    await tsa.close();
  });

  async function accessRows(docId: string) {
    return db.select().from(accessLog).where(eq(accessLog.documentId, docId));
  }

  it("5. sealed → latest-revision PDF + certificate (access_log rows written); unsealed → 409", async () => {
    const unsealed = await seedDraft("Unsealed Doc", { signers: 1 });
    await sendDocument(db, unsealed.id);
    const noArtifact = await downloadGET(
      new Request(`${BASE}/documents/${unsealed.id}/download`, { headers: auth() }),
      ctx(unsealed.id),
    );
    expect(noArtifact.status).toBe(409);
    expect((await jread<{ detail: string }>(noArtifact)).detail).toMatch(/not yet sealed/);
    const noCert = await certificateGET(
      new Request(`${BASE}/documents/${unsealed.id}/certificate`, { headers: auth() }),
      ctx(unsealed.id),
    );
    expect(noCert.status).toBe(409);
    expect((await jread<{ detail: string }>(noCert)).detail).toMatch(/not yet sealed/);

    const revs = await db
      .select()
      .from(artifactRevisions)
      .where(eq(artifactRevisions.documentId, sealedId))
      .orderBy(artifactRevisions.revision);
    expect(revs).toHaveLength(2); // seal + timestamp — LATEST must win
    const before = (await accessRows(sealedId)).length;

    const dlHeaders = { ...auth(), "x-forwarded-for": "198.51.100.7, 10.0.0.1", "user-agent": "vitest-dl" };
    const dl = await downloadGET(
      new Request(`${BASE}/documents/${sealedId}/download`, { headers: dlHeaders }),
      ctx(sealedId),
    );
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-type")).toBe("application/pdf");
    expect(dl.headers.get("content-disposition")).toContain("(signed)");
    const got = Buffer.from(await dl.arrayBuffer());
    expect(got.equals(await getObject(revs[1].fileKey))).toBe(true);

    const cert = await certificateGET(
      new Request(`${BASE}/documents/${sealedId}/certificate`, { headers: dlHeaders }),
      ctx(sealedId),
    );
    expect(cert.status).toBe(200);
    expect(cert.headers.get("content-type")).toBe("application/pdf");
    expect(cert.headers.get("content-disposition")).toContain("(certificate)");

    const rows = (await accessRows(sealedId)).slice(before);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.type).toBe("downloaded");
      expect(row.ip).toBe("198.51.100.7"); // first x-forwarded-for hop
      expect(row.userAgent).toBe("vitest-dl");
    }
  });

  it("6. audit-log IS the chain export — key-for-key with the vtoken chain route", async () => {
    const res = await auditLogGET(
      new Request(`${BASE}/documents/${sealedId}/audit-log`, { headers: auth() }),
      ctx(sealedId),
    );
    expect(res.status).toBe(200);
    const body = await jread<{
      documentId: string;
      genesisHash: string;
      sourceSha256: string | null;
      digestRecipe: string;
      chainOk: boolean;
      presentedStateOk: boolean;
      events: Record<string, unknown>[];
      anchors: Record<string, unknown>[];
    }>(res);
    expect(body.documentId).toBe(sealedId);
    expect(body.chainOk).toBe(true);
    expect(body.digestRecipe).toContain("SHA-256");
    expect(body.sourceSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(body.events.length).toBeGreaterThan(0);
    for (const e of body.events) {
      expect(Object.keys(e).sort()).toEqual(
        ["actorEmail", "actorName", "canonicalBytes", "eventHash", "prevHash", "seq", "ts", "type"],
      );
      // canonicalBytes is real base64 — the exact hashed bytes, recomputable.
      const bytes = e.canonicalBytes as string;
      expect(Buffer.from(bytes, "base64").toString("base64")).toBe(bytes);
    }
    expect(body.anchors).toHaveLength(1);
    expect(Object.keys(body.anchors[0]).sort()).toEqual(["createdAt", "headHash", "seq", "tst", "tsaUrl"].sort());

    // Byte-parity with the vtoken chain export: both must let a third party
    // recompute the chain with no access to this system.
    const [row] = await db
      .select({ vtoken: documents.verificationToken })
      .from(documents)
      .where(eq(documents.id, sealedId));
    const chainRes = await chainGET(
      new Request(`http://localhost/verify/${row.vtoken}/chain`),
      { params: Promise.resolve({ vtoken: row.vtoken! }) },
    );
    expect(chainRes.status).toBe(200);
    expect(body).toEqual(await chainRes.json());

    const missing = await auditLogGET(
      new Request(`${BASE}/documents/doc_missing/audit-log`, { headers: auth() }),
      ctx("doc_missing"),
    );
    expect(missing.status).toBe(404);
  });
});

describe("leak sweep", () => {
  it("7. signing tokens appear NOWHERE except the signing-url response", () => {
    expect(captured.length).toBeGreaterThan(5);
    expect(seededTokens.length).toBeGreaterThanOrEqual(5);
    const all = captured.join("\n");
    expect(all).not.toContain("sgn_");
    expect(all).not.toContain("signingToken");
    for (const token of seededTokens) expect(all).not.toContain(token);
  });
});
