import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { and, eq } from "drizzle-orm";
import { GET as wellKnownGET } from "@/app/.well-known/corsac-seal/route";
import { GET as artifactGET } from "@/app/verify/[vtoken]/artifact/route";
import { GET as certificateGET } from "@/app/verify/[vtoken]/certificate/route";
import { GET as chainGET } from "@/app/verify/[vtoken]/chain/route";
import {
  acceptConsent,
  completeCeremony,
  insertField,
  loadCeremony,
  recordViewed,
} from "@/lib/ceremony/actions";
import { db } from "@/lib/db/client";
import { accessLog, artifactRevisions, documents, instanceSettings, sealCertificates } from "@/lib/db/schema";
import { addField, type FieldType } from "@/lib/documents/fields";
import { getDocumentDetail, listDocumentsWithRecipients, resolveVtoken } from "@/lib/documents/queries";
import { addRecipient, type RecipientRow } from "@/lib/documents/recipients";
import { createDocument, sendDocument } from "@/lib/documents/service";
import { listEvents } from "@/lib/documents/test-helpers";
import { newId } from "@/lib/ids";
import { getInstanceSettings } from "@/lib/settings";
import { getObject } from "@/lib/storage";
import { startMockTsa } from "@/lib/test/mock-tsa";
import { runChainAnchor, runTerminalSeal, runTimestamp } from "./pipeline";
import { inlineDisposition, loadVerifyView } from "./verify";
import { verifyChainExport } from "./verify-export";

/**
 * The verify surface (spec §6/§10): the vtoken-keyed view loader, the three
 * vtoken download routes, and the well-known fingerprint publication —
 * against documents sealed through the REAL pipeline (mock TSA only).
 */

const meta = { ip: "203.0.113.5", userAgent: "vitest" };

/** 1×1 red PNG — stampFields embeds signature images for real. */
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

let tsa: Awaited<ReturnType<typeof startMockTsa>>;
const DEFAULT_TSA_URLS = ["http://timestamp.digicert.com", "https://timestamp.sectigo.com"];

async function setTsaUrls(urls: string[]): Promise<void> {
  await getInstanceSettings(db); // self-seeds the row
  await db.update(instanceSettings).set({ tsaUrls: urls }).where(eq(instanceSettings.id, "default"));
}

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

async function makeDoc(opts: { testMode?: boolean; title?: string } = {}): Promise<string> {
  const { id } = await createDocument(db, {
    ownerId: null,
    title: opts.title ?? "Verify Surface NDA",
    pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
  });
  if (opts.testMode) await db.update(documents).set({ testMode: true }).where(eq(documents.id, id));
  return id;
}

let fieldSlot = 0;
async function makeField(docId: string, recipientId: string, type: FieldType) {
  const y = 0.05 + 0.06 * (fieldSlot++ % 15);
  return addField(db, docId, {
    recipientId, type, page: 1, x: 0.1, y, w: 0.25, h: 0.05, required: true,
  });
}

async function addSigner(docId: string, name: string, email: string): Promise<RecipientRow> {
  return addRecipient(db, docId, { name, email, role: "signer" });
}

/** One-signer document driven to completed through the real ceremony. */
async function completedDoc(opts: { testMode?: boolean; title?: string } = {}): Promise<string> {
  const docId = await makeDoc(opts);
  const ada = await addSigner(docId, "Ada", `ada-${docId}@x.com`);
  const sig = await makeField(docId, ada.id, "signature");
  await sendDocument(db, docId);
  const token = ada.signingToken!;
  await loadCeremony(db, token);
  await recordViewed(db, token, meta);
  await acceptConsent(db, token, meta);
  await insertField(db, token, { fieldId: sig.id, signaturePng: PNG_1PX, signatureMode: "type" }, meta);
  await completeCeremony(db, token, meta);
  return docId;
}

async function vtokenOf(docId: string): Promise<string> {
  const [row] = await db
    .select({ vtoken: documents.verificationToken })
    .from(documents)
    .where(eq(documents.id, docId));
  return row.vtoken!;
}

async function revisions(docId: string) {
  return db
    .select()
    .from(artifactRevisions)
    .where(eq(artifactRevisions.documentId, docId))
    .orderBy(artifactRevisions.revision);
}

async function accessRows(docId: string) {
  return db.select().from(accessLog).where(eq(accessLog.documentId, docId));
}

function ctx(vtoken: string) {
  return { params: Promise.resolve({ vtoken }) };
}

// The vtoken surfaces are per-IP rate limited (§11), so every call gets its
// own caller unless the test pins one deliberately.
let callerN = 0;
function req(path: string, headers: Record<string, string> = {}) {
  return new Request(`http://localhost${path}`, {
    headers: { "x-forwarded-for": `198.51.100.${++callerN % 200}`, ...headers },
  });
}

// Primary fixture: one completed doc sealed + timestamped + chain-anchored
// through the real pipeline, shared by the read-only assertions below.
let primaryId: string;
let primaryVtoken: string;

beforeAll(async () => {
  tsa = await startMockTsa();
  await setTsaUrls([tsa.url]);
  primaryId = await completedDoc();
  await runTerminalSeal(db, primaryId);
  await runTimestamp(db, primaryId, { attempts: 1, maxAttempts: 11 });
  const completed = (await listEvents(db, primaryId)).find((e) => e.type === "completed")!;
  await runChainAnchor(db, { documentId: primaryId, seq: completed.seq, headHash: completed.eventHash });
  primaryVtoken = await vtokenOf(primaryId);
}, 120_000);

afterAll(async () => {
  await setTsaUrls(DEFAULT_TSA_URLS);
  await tsa.close();
});

describe("verify surface", () => {
  it("1. bad vtoken 404s everywhere; a good vtoken loads the full verify view", async () => {
    expect(await loadVerifyView(db, "vt_does_not_exist")).toBeNull();
    expect((await chainGET(req("/verify/x/chain"), ctx("vt_does_not_exist"))).status).toBe(404);
    expect((await artifactGET(req("/verify/x/artifact"), ctx("vt_does_not_exist"))).status).toBe(404);
    expect((await certificateGET(req("/verify/x/certificate"), ctx("vt_does_not_exist"))).status).toBe(404);

    const view = (await loadVerifyView(db, primaryVtoken))!;
    expect(view.documentId).toBe(primaryId);
    expect(view.status).toBe("completed");
    expect(view.testMode).toBe(false);
    expect(view.timestampStatus).toBe("timestamped");

    // ALL revision hashes, in revision order.
    const revs = await revisions(primaryId);
    expect(revs).toHaveLength(2);
    expect(view.revisions.map((r) => ({ revision: r.revision, kind: r.kind, sha256: r.sha256 }))).toEqual(
      revs.map((r) => ({ revision: r.revision, kind: r.kind, sha256: r.sha256 })),
    );

    // Seal identity: CN of the active-at-seal cert + its fingerprint.
    const [activeCert] = await db
      .select()
      .from(sealCertificates)
      .where(and(eq(sealCertificates.fingerprintSha256, view.seal!.fingerprintSha256)));
    expect(activeCert).toBeTruthy();
    expect(view.seal!.commonName).toBe("Codefox via Corsac Sign"); // ORG_NAME=Codefox in int-setup

    // Timeline shows actor identity but never IP/UA (spec: bytes live in the export).
    const viewed = view.events.find((e) => e.type === "viewed")!;
    expect(viewed.actorName).toBe("Ada");
    expect(JSON.stringify(view)).not.toContain(meta.ip);
    expect(JSON.stringify(view)).not.toContain(meta.userAgent);

    // Test-mode documents load with the flag up and no timestamp expectation.
    const testId = await completedDoc({ testMode: true });
    await runTerminalSeal(db, testId);
    const testView = (await loadVerifyView(db, await vtokenOf(testId)))!;
    expect(testView.testMode).toBe(true);
    expect(testView.timestampStatus).toBe("none");
  });

  it("2. every page load and download writes its access_log row (IP + UA captured)", async () => {
    const before = (await accessRows(primaryId)).length;

    await loadVerifyView(db, primaryVtoken, { ip: "203.0.113.9", userAgent: "vitest-verify" });
    let rows = await accessRows(primaryId);
    expect(rows.length).toBe(before + 1);
    const verified = rows[rows.length - 1];
    expect(verified.type).toBe("verified");
    expect(verified.ip).toBe("203.0.113.9");
    expect(verified.userAgent).toBe("vitest-verify");

    const dlHeaders = { "x-forwarded-for": "198.51.100.7, 10.0.0.1", "user-agent": "vitest-dl" };
    expect((await artifactGET(req("/v", dlHeaders), ctx(primaryVtoken))).status).toBe(200);
    expect((await certificateGET(req("/v", dlHeaders), ctx(primaryVtoken))).status).toBe(200);
    expect((await chainGET(req("/v", dlHeaders), ctx(primaryVtoken))).status).toBe(200);

    rows = await accessRows(primaryId);
    const downloaded = rows.slice(before + 1);
    expect(downloaded).toHaveLength(3);
    for (const row of downloaded) {
      expect(row.type).toBe("downloaded");
      expect(row.ip).toBe("198.51.100.7"); // first x-forwarded-for hop
      expect(row.userAgent).toBe("vitest-dl");
    }
  });

  it("3. artifact route streams the LATEST revision; certificate route streams the certificate", async () => {
    const revs = await revisions(primaryId);
    const latest = revs[revs.length - 1];
    expect(latest.revision).toBe(2);

    const artifactRes = await artifactGET(req("/v"), ctx(primaryVtoken));
    expect(artifactRes.status).toBe(200);
    expect(artifactRes.headers.get("content-type")).toBe("application/pdf");
    expect(artifactRes.headers.get("content-disposition")).toContain("attachment");
    const artifactBytes = Buffer.from(await artifactRes.arrayBuffer());
    expect(artifactBytes.equals(await getObject(latest.fileKey))).toBe(true);

    const [doc] = await db.select().from(documents).where(eq(documents.id, primaryId));
    const certRes = await certificateGET(req("/v"), ctx(primaryVtoken));
    expect(certRes.status).toBe(200);
    expect(certRes.headers.get("content-type")).toBe("application/pdf");
    expect(certRes.headers.get("content-disposition")).toContain("attachment");
    const certBytes = Buffer.from(await certRes.arrayBuffer());
    expect(certBytes.equals(await getObject(doc.certificateFileKey!))).toBe(true);
  });

  it("4. chain export verifies end-to-end from the JSON alone (third-party recompute)", async () => {
    const res = await chainGET(req("/v"), ctx(primaryVtoken));
    expect(res.status).toBe(200);
    const chain = await res.json();

    expect(chain.documentId).toBe(primaryId);
    expect(chain.chainOk).toBe(true);
    expect(chain.presentedStateOk).toBe(true);
    expect(chain.genesisHash).toBe(createHash("sha256").update(primaryId).digest("hex"));
    // The source digest ships too, so presented-state hashes are re-derivable offline.
    const [srcDoc] = await db.select().from(documents).where(eq(documents.id, primaryId));
    expect(chain.sourceSha256).toBe(srcDoc.sourceSha256);

    // A third party recomputes every event hash from the exported bytes:
    // eventHash = sha256(prevHash bytes || canonicalBytes).
    expect(chain.events.length).toBeGreaterThan(0);
    let prev = chain.genesisHash;
    for (const e of chain.events) {
      expect(e.prevHash).toBe(prev);
      const canonical = Buffer.from(e.canonicalBytes, "base64");
      const recomputed = createHash("sha256")
        .update(Buffer.concat([Buffer.from(e.prevHash, "hex"), canonical]))
        .digest("hex");
      expect(recomputed).toBe(e.eventHash);
      // The canonical bytes are the hashed record itself — parse and cross-check.
      const record = JSON.parse(canonical.toString("utf8"));
      expect(record.type).toBe(e.type);
      expect(record.seq).toBe(e.seq);
      expect(record.ts).toBe(e.ts);
      prev = e.eventHash;
    }

    // The digest recipe tells a third party how to check anchors against TSTs.
    expect(chain.digestRecipe).toBe(
      "anchor TST messageImprint = SHA-256 over the raw bytes of hex-decoded headHash",
    );

    // Anchors export with their TST bytes intact (base64).
    expect(chain.anchors.length).toBeGreaterThan(0);
    const completed = (await listEvents(db, primaryId)).find((e) => e.type === "completed")!;
    const anchor = chain.anchors.find((a: { seq: number }) => a.seq === completed.seq)!;
    expect(anchor.headHash).toBe(completed.eventHash);
    expect(anchor.tsaUrl).toBe(tsa.url);
    expect(Buffer.from(anchor.tst, "base64").length).toBeGreaterThan(100);

    // The offline verifier behind scripts/verify-export.ts agrees on the real
    // export — the CLI is tied to server output, not to a hand-built fixture.
    const offline = await verifyChainExport(chain);
    expect(offline.chain).toEqual({ ok: true });
    expect(offline.presentedState.ok).toBe(true);
    expect(offline.anchors.every((a) => a.ok)).toBe(true);
    expect(offline.ok).toBe(true);
  });

  it("5. tombstoned documents still verify via vtoken; the dashboard keeps hiding them", async () => {
    const docId = await completedDoc();
    await runTerminalSeal(db, docId);
    const vtoken = await vtokenOf(docId);
    await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, docId));

    const view = await loadVerifyView(db, vtoken);
    expect(view).not.toBeNull();
    expect(view!.documentId).toBe(docId);
    expect((await artifactGET(req("/v"), ctx(vtoken))).status).toBe(200);
    expect((await certificateGET(req("/v"), ctx(vtoken))).status).toBe(200);
    expect((await chainGET(req("/v"), ctx(vtoken))).status).toBe(200);

    // Dashboard read models keep hiding the tombstone (§10).
    expect((await listDocumentsWithRecipients(db)).map((d) => d.id)).not.toContain(docId);
    expect(await getDocumentDetail(db, docId)).toBeNull();
  });

  it("6. well-known publication: text/plain, one fingerprint per line, active first", async () => {
    // Sealing above bootstrapped the active cert; add a retired one that
    // sorts FIRST by activeFrom — the route must still lead with the active row.
    const allRows = await db.select().from(sealCertificates);
    const activeRow = allRows.find((r) => r.activeTo === null)!;
    const retiredFingerprint = createHash("sha256").update(`retired-${Date.now()}`).digest("hex");
    const retiredId = newId("crt");
    await db.insert(sealCertificates).values({
      id: retiredId,
      certificatePem: "-----BEGIN CERTIFICATE-----retired-----END CERTIFICATE-----",
      encryptedKeyPem: "x",
      fingerprintSha256: retiredFingerprint,
      source: "generated",
      activeFrom: new Date(Date.now() - 365 * 24 * 3600 * 1000),
      activeTo: new Date(Date.now() - 30 * 24 * 3600 * 1000),
    });
    try {
      const res = await wellKnownGET();
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(res.headers.get("cache-control")).toBe("no-store");
      const lines = (await res.text()).trim().split("\n");
      expect(lines[0]).toBe(activeRow.fingerprintSha256); // active first
      expect(lines).toContain(retiredFingerprint); // historical still published
      expect(new Set(lines).size).toBe(lines.length); // one per line, no dupes
    } finally {
      await db.delete(sealCertificates).where(eq(sealCertificates.id, retiredId));
    }
  });

  it("7. unsealed documents have no vtoken — nothing to resolve, 404 by definition", async () => {
    const docId = await makeDoc(); // draft, never sealed
    const [row] = await db.select().from(documents).where(eq(documents.id, docId));
    expect(row.verificationToken).toBeNull();

    expect(await resolveVtoken(db, "vt_never_minted")).toBeNull();
    expect(await loadVerifyView(db, "vt_never_minted")).toBeNull();
    expect((await artifactGET(req("/v"), ctx("vt_never_minted"))).status).toBe(404);
  });

  it("8. dashboard detail read model: revisions, verify URL, and honest timestamp status", async () => {
    // Unsealed: no revisions, no verify URL, status none.
    const draftId = await makeDoc();
    const draftDetail = (await getDocumentDetail(db, draftId))!;
    expect(draftDetail.revisions).toEqual([]);
    expect(draftDetail.verifyUrl).toBeNull();
    expect(draftDetail.timestampStatus).toBe("none");

    // Sealed with TSA configured but no revision 2 yet: pending.
    const docId = await completedDoc();
    await runTerminalSeal(db, docId);
    let detail = (await getDocumentDetail(db, docId))!;
    expect(detail.revisions.map((r) => r.revision)).toEqual([1]);
    expect(detail.verifyUrl).toBe(`http://localhost:3000/verify/${await vtokenOf(docId)}`);
    expect(detail.timestampStatus).toBe("pending");

    // Exhausted TSA attempts: timestamp_failed evidence → failed, no revision 2.
    const dead = "http://127.0.0.1:1/";
    await setTsaUrls([dead]);
    try {
      await expect(runTimestamp(db, docId, { attempts: 11, maxAttempts: 11 })).rejects.toThrow();
    } finally {
      await setTsaUrls([tsa.url]);
    }
    detail = (await getDocumentDetail(db, docId))!;
    expect(detail.timestampStatus).toBe("failed");

    // Timestamped: revision 2 present.
    const primaryDetail = (await getDocumentDetail(db, primaryId))!;
    expect(primaryDetail.timestampStatus).toBe("timestamped");
    expect(primaryDetail.revisions.map((r) => r.revision)).toEqual([1, 2]);
  });

  it("9. non-Latin-1 titles download: ASCII filename fallback + RFC 5987 filename*", async () => {
    // Node's fetch Response rejects header values with code points > 0xFF —
    // a title like this used to 500 every download route.
    const title = 'Boardpack — 契約 "v2"';
    const docId = await completedDoc({ title });
    await runTerminalSeal(db, docId);
    const vtoken = await vtokenOf(docId);

    const cases: [string, Awaited<ReturnType<typeof artifactGET>>, string][] = [
      ["artifact", await artifactGET(req("/v"), ctx(vtoken)), "(signed).pdf"],
      ["certificate", await certificateGET(req("/v"), ctx(vtoken)), "(certificate).pdf"],
    ];
    for (const [label, res, suffix] of cases) {
      expect(res.status, label).toBe(200); // header accepted by Node at all
      const cd = res.headers.get("content-disposition")!;
      // ASCII fallback: every non-ASCII code point folded to "_", quotes stripped.
      expect(cd, label).toContain(`filename="Boardpack _ __ v2 ${suffix}"`);
      // RFC 5987 parameter round-trips to the real title.
      const star = cd.match(/filename\*=UTF-8''([^;]+)/);
      expect(star, label).not.toBeNull();
      expect(decodeURIComponent(star![1]), label).toBe(`${title} ${suffix}`);
      // The single quote delimiter class must stay encoded in the value.
      expect(star![1], label).not.toMatch(/['()*]/);
      for (const ch of cd) expect(ch.codePointAt(0)!, label).toBeLessThan(0x100);
    }

    // The original-PDF route serves the same encoding with `inline` (its
    // free-text sourceFilename used to 500 the route past 0xFF).
    const inline = inlineDisposition(`${title}.pdf`);
    expect(inline).toContain('inline; filename="Boardpack _ __ v2.pdf"');
    expect(decodeURIComponent(inline.match(/filename\*=UTF-8''([^;]+)/)![1])).toBe(`${title}.pdf`);
    for (const ch of inline) expect(ch.codePointAt(0)!).toBeLessThan(0x100);
  });

  it("10. the vtoken downloads share ONE per-IP budget (30 / min), refused before any DB work", async () => {
    const caller = { "x-forwarded-for": "203.0.113.222" };
    const before = (await accessRows(primaryId)).length;

    for (let i = 0; i < 30; i++) {
      expect((await certificateGET(req("/v", caller), ctx(primaryVtoken))).status).toBe(200);
    }
    // One bucket for the whole surface: the other two routes are spent too.
    for (const [label, route] of [
      ["certificate", certificateGET],
      ["artifact", artifactGET],
      ["chain", chainGET],
    ] as const) {
      const res = await route(req("/v", caller), ctx(primaryVtoken));
      expect(res.status, label).toBe(429);
      expect((await res.json()).error, label).toMatch(/too many/i);
    }
    // Refused before the vtoken is resolved: an unknown one 429s, not 404s.
    expect((await artifactGET(req("/v", caller), ctx("vt_does_not_exist"))).status).toBe(429);
    // And the refused calls left no access-log trail — 30 served, no more.
    expect((await accessRows(primaryId)).length).toBe(before + 30);

    // A different caller is unaffected (the bucket is per IP).
    expect((await certificateGET(req("/v"), ctx(primaryVtoken))).status).toBe(200);
  });
});
