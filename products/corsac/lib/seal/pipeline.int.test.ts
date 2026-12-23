import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { and, eq, sql as dsql } from "drizzle-orm";
import { appendEvent } from "@/lib/audit/log";
import {
  acceptConsent,
  completeCeremony,
  declineCeremony,
  insertField,
  loadCeremony,
  recordViewed,
} from "@/lib/ceremony/actions";
import { db } from "@/lib/db/client";
import {
  artifactRevisions,
  chainAnchors,
  documents,
  instanceSettings,
  jobOutbox,
  users,
} from "@/lib/db/schema";
import { addField, type FieldType } from "@/lib/documents/fields";
import { addRecipient, type RecipientRow } from "@/lib/documents/recipients";
import { createDocument, sendDocument, voidDocument } from "@/lib/documents/service";
import { listEvents } from "@/lib/documents/test-helpers";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { getObject } from "@/lib/storage";
import { startMockTsa } from "@/lib/test/mock-tsa";
import { getInstanceSettings } from "@/lib/settings";
import { runChainAnchor, runTerminalSeal, runTimestamp, sha256hex } from "./pipeline";
import { verifyTimestampToken } from "./tsa";

/** The mock TSA is the only timestamp source: no external network. */

/**
 * While `artIds` is non-empty, every newId("art") pops from it, so a test can force a primary key collision on
 * the revision insert: a real 23505 that is not a won seal race.
 */
const rigged = vi.hoisted(() => ({ artIds: [] as string[] }));
vi.mock("@/lib/ids", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/ids")>();
  return {
    ...mod,
    newId: (prefix: Parameters<typeof mod.newId>[0]) =>
      prefix === "art" && rigged.artIds.length > 0 ? rigged.artIds.shift()! : mod.newId(prefix),
  };
});

const meta = { ip: "203.0.113.5", userAgent: "vitest" };

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

let tsa: Awaited<ReturnType<typeof startMockTsa>>;
const DEFAULT_TSA_URLS = ["http://timestamp.digicert.com", "https://timestamp.sectigo.com"];

async function setTsaUrls(urls: string[]): Promise<void> {
  await getInstanceSettings(db);
  await db.update(instanceSettings).set({ tsaUrls: urls }).where(eq(instanceSettings.id, "default"));
}

beforeAll(async () => {
  tsa = await startMockTsa();
  await setTsaUrls([tsa.url]);
});

const ownerIds: string[] = [];
// The auth suite needs an empty users table: leave it as found.
afterAll(async () => {
  await setTsaUrls(DEFAULT_TSA_URLS);
  await tsa.close();
  for (const id of ownerIds) {
    await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, id));
    await db.delete(users).where(eq(users.id, id));
  }
});

async function makeOwner(): Promise<{ id: string; email: string }> {
  const id = newId("usr");
  const email = `owner-${id}@x.com`;
  await db.insert(users).values({ id, email, name: "Olive Owner", passwordHash: "x" });
  ownerIds.push(id);
  return { id, email };
}

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

async function makeDoc(opts: { ownerId?: string | null; testMode?: boolean } = {}): Promise<string> {
  const { id } = await createDocument(db, {
    ownerId: opts.ownerId ?? null,
    title: "Seal Pipeline NDA",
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

async function signThrough(r: RecipientRow, fieldId: string): Promise<void> {
  const token = r.signingToken!;
  await loadCeremony(db, token);
  await recordViewed(db, token, meta);
  await acceptConsent(db, token, meta);
  await insertField(db, token, { fieldId, signaturePng: PNG_1PX, signatureMode: "type" }, meta);
  await completeCeremony(db, token, meta);
}

async function completedDoc(opts: { ownerId?: string | null; testMode?: boolean } = {}): Promise<string> {
  const docId = await makeDoc(opts);
  const ada = await addSigner(docId, "Ada", `ada-${docId}@x.com`);
  const sig = await makeField(docId, ada.id, "signature");
  const txt = await makeField(docId, ada.id, "text");
  await makeField(docId, ada.id, "date");
  await sendDocument(db, docId);
  const token = ada.signingToken!;
  await loadCeremony(db, token);
  await recordViewed(db, token, meta);
  await acceptConsent(db, token, meta);
  await insertField(db, token, { fieldId: sig.id, signaturePng: PNG_1PX, signatureMode: "type" }, meta);
  await insertField(db, token, { fieldId: txt.id, value: "Ada Lovelace" }, meta);
  await completeCeremony(db, token, meta);
  return docId;
}

async function jobsFor(docId: string, kind: string) {
  return db
    .select()
    .from(jobOutbox)
    .where(dsql`${jobOutbox.kind} = ${kind} and ${jobOutbox.payload}->>'documentId' = ${docId}`);
}

async function emailJobs(docId: string, emailType: string) {
  return (await jobsFor(docId, "email.send")).filter((j) => j.payload.emailType === emailType);
}

async function revisions(docId: string) {
  return db
    .select()
    .from(artifactRevisions)
    .where(eq(artifactRevisions.documentId, docId))
    .orderBy(artifactRevisions.revision);
}

async function docRow(docId: string) {
  const [row] = await db.select().from(documents).where(eq(documents.id, docId));
  return row;
}

async function pageOneText(bytes: Buffer): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    disableFontFace: true,
    verbosity: 0,
  });
  const pdf = await task.promise;
  try {
    const tc = await (await pdf.getPage(1)).getTextContent();
    return tc.items.map((i) => ("str" in i ? i.str : "")).join("");
  } finally {
    await task.destroy();
  }
}

describe("seal pipeline", () => {
  it("1. completing the last signer enqueues exactly one seal.terminal, no completion emails", async () => {
    const owner = await makeOwner();
    const docId = await makeDoc({ ownerId: owner.id });
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    const bob = await addSigner(docId, "Bob", "bob@x.com");
    const adaSig = await makeField(docId, ada.id, "signature");
    const bobSig = await makeField(docId, bob.id, "signature");
    await sendDocument(db, docId);

    await signThrough(ada, adaSig.id);
    expect(await jobsFor(docId, "seal.terminal")).toHaveLength(0); // not last

    await signThrough(bob, bobSig.id);
    const sealJobs = await jobsFor(docId, "seal.terminal");
    expect(sealJobs).toHaveLength(1);
    expect(sealJobs[0].payload).toEqual({ documentId: docId });
    expect(sealJobs[0].idempotencyKey).toBe(`seal:${docId}`);

    expect(await emailJobs(docId, "completion")).toHaveLength(0);

    const completed = (await listEvents(db, docId)).find((e) => e.type === "completed")!;
    const anchors = await jobsFor(docId, "chain.anchor");
    expect(anchors).toHaveLength(1);
    expect(anchors[0].payload).toEqual({
      documentId: docId,
      seq: completed.seq,
      headHash: completed.eventHash,
    });
    expect(anchors[0].maxAttempts).toBe(11); // the same backoff as seal.timestamp

    // Idempotency: a duplicate transition attempt and a raw duplicate enqueue both no-op.
    expect((await completeCeremony(db, bob.signingToken!, meta)).already).toBe(true);
    expect(
      await enqueueJob(db, "seal.terminal", { documentId: docId }, { idempotencyKey: `seal:${docId}` }),
    ).toBeNull();
    expect(await jobsFor(docId, "seal.terminal")).toHaveLength(1);
  });

  it("2. runTerminalSeal on a completed doc: sealed artifact, certificate, evidence, follow-up jobs", async () => {
    const docId = await completedDoc();
    await runTerminalSeal(db, docId);

    const revs = await revisions(docId);
    expect(revs).toHaveLength(1);
    const rev = revs[0];
    expect(rev.revision).toBe(1);
    expect(rev.kind).toBe("sealed");
    const stored = await getObject(rev.fileKey);
    expect(sha256hex(stored)).toBe(rev.sha256);

    const sealed = (await listEvents(db, docId)).find((e) => e.type === "sealed")!;
    const payload = sealed.payload as { revision: number; sha256: string; kind: string; preSealSha256: string };
    expect(payload.revision).toBe(1);
    expect(payload.sha256).toBe(rev.sha256);
    expect(payload.kind).toBe("sealed");
    expect(payload.preSealSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(payload.preSealSha256).not.toBe(rev.sha256);

    const doc = await docRow(docId);
    expect(doc.verificationToken).toBeTruthy();
    expect(doc.certificateFileKey).toBeTruthy();
    const certBytes = await getObject(doc.certificateFileKey!);
    const certDoc = await PDFDocument.load(new Uint8Array(certBytes));
    expect(certDoc.getPageCount()).toBeGreaterThanOrEqual(1);

    const artifactDoc = await PDFDocument.load(new Uint8Array(stored), { updateMetadata: false });
    expect(artifactDoc.getPageCount()).toBe(1 + certDoc.getPageCount());
    // The real flows never insert an empty value, so each one renders.
    const text = await pageOneText(stored);
    expect(text).toContain("Ada Lovelace");
    expect(text).toContain(new Date().toISOString().slice(0, 10));

    const tsJobs = await jobsFor(docId, "seal.timestamp");
    expect(tsJobs).toHaveLength(1);
    expect(tsJobs[0].maxAttempts).toBe(11); // backoff spreads over about 24 to 34 h
    const ecJobs = await jobsFor(docId, "email.completion");
    expect(ecJobs).toHaveLength(1);
    expect(ecJobs[0].payload.awaitTimestamp).toBe(true);
    expect(new Date(String(ecJobs[0].payload.deadlineAt)).getTime()).toBeGreaterThan(Date.now());
  });

  it("3. re-running runTerminalSeal is idempotent: same revisions, no duplicate events or jobs", async () => {
    const docId = await completedDoc();
    await runTerminalSeal(db, docId);
    const revsBefore = await revisions(docId);
    const eventsBefore = await listEvents(db, docId);
    const jobsBefore = await db
      .select()
      .from(jobOutbox)
      .where(dsql`${jobOutbox.payload}->>'documentId' = ${docId}`);

    await runTerminalSeal(db, docId);

    expect(await revisions(docId)).toEqual(revsBefore);
    expect((await listEvents(db, docId)).length).toBe(eventsBefore.length);
    expect(
      (await db.select().from(jobOutbox).where(dsql`${jobOutbox.payload}->>'documentId' = ${docId}`))
        .length,
    ).toBe(jobsBefore.length);

    // Crash after commit: with the follow-up jobs gone, a re-run enqueues them again instead of returning on the
    // existing revision.
    await db
      .delete(jobOutbox)
      .where(dsql`${jobOutbox.kind} in ('seal.timestamp', 'email.completion')
        and ${jobOutbox.payload}->>'documentId' = ${docId}`);
    await runTerminalSeal(db, docId);
    expect(await jobsFor(docId, "seal.timestamp")).toHaveLength(1);
    expect(await jobsFor(docId, "email.completion")).toHaveLength(1);
    expect(await revisions(docId)).toEqual(revsBefore); // still one sealed revision
  });

  it("4. a declined document seals as a DECLINED artifact with no completion email", async () => {
    const docId = await makeDoc();
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    await makeField(docId, ada.id, "signature");
    await sendDocument(db, docId);
    await loadCeremony(db, ada.signingToken!);
    await declineCeremony(db, ada.signingToken!, { reason: "Terms unacceptable" }, meta);
    // A CHECK constraint refuses completed and declined together, so the seal renders one terminal outcome.

    await runTerminalSeal(db, docId);

    const [rev] = await revisions(docId);
    const text = await pageOneText(await getObject(rev.fileKey));
    expect(text).toContain("DECLINED");
    expect(text).toContain("Terms unacceptable");
    // Declined docs never get a completion email.
    expect(await jobsFor(docId, "email.completion")).toHaveLength(0);
  });

  it("5. test_mode: seals, but no seal.timestamp job and awaitTimestamp: false", async () => {
    const docId = await completedDoc({ testMode: true });
    await runTerminalSeal(db, docId);

    expect(await revisions(docId)).toHaveLength(1);
    expect(await jobsFor(docId, "seal.timestamp")).toHaveLength(0); // no timestamp in test mode
    const ecJobs = await jobsFor(docId, "email.completion");
    expect(ecJobs).toHaveLength(1);
    expect(ecJobs[0].payload.awaitTimestamp).toBe(false);
  });

  it("6. runTimestamp appends revision 2 as a strict extension of revision 1; re-run no-ops", async () => {
    const docId = await completedDoc();
    await runTerminalSeal(db, docId);
    const [rev1] = await revisions(docId);
    const r1bytes = await getObject(rev1.fileKey);

    await runTimestamp(db, docId, { attempts: 1, maxAttempts: 11 });

    const revs = await revisions(docId);
    expect(revs).toHaveLength(2);
    const rev2 = revs[1];
    expect(rev2.revision).toBe(2);
    expect(rev2.kind).toBe("timestamped");
    const r2bytes = await getObject(rev2.fileKey);
    expect(sha256hex(r2bytes)).toBe(rev2.sha256);
    // Incremental update: revision 1 is a byte-identical prefix.
    expect(r2bytes.subarray(0, r1bytes.length).equals(r1bytes)).toBe(true);
    expect(r2bytes.length).toBeGreaterThan(r1bytes.length);

    const evt = (await listEvents(db, docId)).find((e) => e.type === "timestamped")!;
    expect(evt.payload).toEqual({ revision: 2, sha256: rev2.sha256, tsaUrl: tsa.url });

    const eventsBefore = (await listEvents(db, docId)).length;
    await runTimestamp(db, docId, { attempts: 2, maxAttempts: 11 });
    expect(await revisions(docId)).toHaveLength(2);
    expect((await listEvents(db, docId)).length).toBe(eventsBefore);
  });

  it("7. exhausted timestamp attempts: timestamp_failed event + ops alert to the owner, rethrown", async () => {
    const owner = await makeOwner();
    const docId = await completedDoc({ ownerId: owner.id });
    await runTerminalSeal(db, docId);
    const dead = "http://127.0.0.1:1/";
    await setTsaUrls([dead]);
    try {
      await expect(
        runTimestamp(db, docId, { attempts: 11, maxAttempts: 11 }),
      ).rejects.toThrow(/TSA/i);
    } finally {
      await setTsaUrls([tsa.url]);
    }

    const failed = (await listEvents(db, docId)).find((e) => e.type === "timestamp_failed")!;
    const payload = failed.payload as { tsaUrls: string[]; error: string };
    expect(payload.tsaUrls).toEqual([dead]);
    expect(payload.error).toBeTruthy();

    const alerts = await emailJobs(docId, "ops_alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].payload.to).toBe(owner.email);
    expect(String(alerts[0].payload.subject)).toContain("Trusted timestamp failed");
    expect(String(alerts[0].payload.text)).toContain("sealed"); // artifact stands sealed without trusted time
    expect(await revisions(docId)).toHaveLength(1);
  });

  it("8. decline path: notices carry the chain head, chain.anchor carries the declined event", async () => {
    const owner = await makeOwner();
    const docId = await makeDoc({ ownerId: owner.id });
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    const bob = await addSigner(docId, "Bob", "bob@x.com");
    await makeField(docId, ada.id, "signature");
    await makeField(docId, bob.id, "signature");
    await sendDocument(db, docId);
    await loadCeremony(db, bob.signingToken!);
    await declineCeremony(db, bob.signingToken!, { reason: "No thanks" }, meta);

    const declined = (await listEvents(db, docId)).find((e) => e.type === "declined")!;
    const notices = await emailJobs(docId, "decline_notice");
    expect(notices.map((j) => j.payload.to).sort()).toEqual(["ada@x.com", owner.email].sort());
    for (const n of notices) {
      expect(String(n.payload.text)).toContain(`Audit trail reference: ${declined.eventHash}`);
      expect(String(n.payload.html)).toContain(declined.eventHash);
    }

    expect(await jobsFor(docId, "seal.terminal")).toHaveLength(1);
    const anchors = await jobsFor(docId, "chain.anchor");
    expect(anchors).toHaveLength(1);
    expect(anchors[0].payload).toEqual({
      documentId: docId,
      seq: declined.seq,
      headHash: declined.eventHash,
    });
    expect(anchors[0].idempotencyKey).toBe(`anchor:${docId}:${declined.seq}`);
    expect(anchors[0].maxAttempts).toBe(11); // the same backoff as seal.timestamp
  });

  it("9. void path wiring + runChainAnchor: anchor row verifies against the head hash", async () => {
    const docId = await makeDoc();
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    await makeField(docId, ada.id, "signature");
    await sendDocument(db, docId);
    await voidDocument(db, docId, { reason: "Sent in error" });

    const voided = (await listEvents(db, docId)).find((e) => e.type === "voided")!;
    const notices = await emailJobs(docId, "void_notice");
    expect(notices).toHaveLength(1);
    expect(String(notices[0].payload.text)).toContain(
      `Audit trail reference: ${voided.eventHash}`,
    );
    expect(await jobsFor(docId, "seal.terminal")).toHaveLength(1);
    const anchorJobs = await jobsFor(docId, "chain.anchor");
    expect(anchorJobs).toHaveLength(1);
    expect(anchorJobs[0].payload).toEqual({
      documentId: docId,
      seq: voided.seq,
      headHash: voided.eventHash,
    });
    expect(anchorJobs[0].maxAttempts).toBe(11); // the same backoff as seal.timestamp

    await runChainAnchor(db, { documentId: docId, seq: voided.seq, headHash: voided.eventHash });

    const rows = await db.select().from(chainAnchors).where(
      and(eq(chainAnchors.documentId, docId), eq(chainAnchors.seq, voided.seq)),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].headHash).toBe(voided.eventHash);
    expect(rows[0].tsaUrl).toBe(tsa.url);
    const digest = createHash("sha256").update(Buffer.from(voided.eventHash, "hex")).digest();
    const verdict = await verifyTimestampToken(rows[0].tst, digest);
    expect(verdict.ok).toBe(true);

    await runChainAnchor(db, { documentId: docId, seq: voided.seq, headHash: voided.eventHash });
    expect(
      await db.select().from(chainAnchors).where(eq(chainAnchors.documentId, docId)),
    ).toHaveLength(1);
  });

  it("10. a unique violation that is NOT a won revision race rethrows (row-existence re-check)", async () => {
    const docId = await completedDoc();
    await runTerminalSeal(db, docId);

    // Collide the revision-2 insert's id with another document's artifact: a genuine 23505 that does not mean
    // another worker timestamped this document.
    const otherDoc = await makeDoc();
    const collidingId = `art_collide_${otherDoc.slice(-8)}`;
    await db.insert(artifactRevisions).values({
      id: collidingId, documentId: otherDoc, revision: 1, kind: "sealed",
      sha256: "0".repeat(64), fileKey: `artifacts/${otherDoc}/seed.pdf`,
    });
    rigged.artIds.push(collidingId, collidingId);
    try {
      await expect(
        runTimestamp(db, docId, { attempts: 1, maxAttempts: 11 }),
      ).rejects.toSatisfy((e: Error) => /duplicate key|unique/i.test(`${e.message} ${e.cause ?? ""}`));
    } finally {
      rigged.artIds.length = 0;
    }
    // It must not be swallowed: the job fails loudly and retries.
    expect(await revisions(docId)).toHaveLength(1);
    expect((await listEvents(db, docId)).find((e) => e.type === "timestamped")).toBeUndefined();
  });

  it("11. concurrent runTerminalSeal race: exactly one revision — the loser is swallowed only via the existing row", async () => {
    const docId = await completedDoc();
    await Promise.all([runTerminalSeal(db, docId), runTerminalSeal(db, docId)]);

    expect(await revisions(docId)).toHaveLength(1);
    const events = await listEvents(db, docId);
    expect(events.filter((e) => e.type === "sealed")).toHaveLength(1);
    expect(await jobsFor(docId, "seal.timestamp")).toHaveLength(1);
    expect(await jobsFor(docId, "email.completion")).toHaveLength(1);
  });

  it("12. voided draft (never sent) seals: VOIDED artifact + certificate over zero parties", async () => {
    const docId = await makeDoc();
    await voidDocument(db, docId, { reason: "Created in error" });
    await runTerminalSeal(db, docId);

    const revs = await revisions(docId);
    expect(revs).toHaveLength(1);
    expect(revs[0].kind).toBe("sealed");
    const artifact = await getObject(revs[0].fileKey);
    const text = await pageOneText(artifact);
    expect(text).toContain("VOIDED");
    expect(text).toContain("Created in error");

    const doc = await docRow(docId);
    expect(doc.certificateFileKey).toBeTruthy();
    const certBytes = await getObject(doc.certificateFileKey!);
    const certDoc = await PDFDocument.load(new Uint8Array(certBytes));
    expect(certDoc.getPageCount()).toBeGreaterThanOrEqual(1);
    const artifactDoc = await PDFDocument.load(new Uint8Array(artifact), { updateMetadata: false });
    expect(artifactDoc.getPageCount()).toBe(1 + certDoc.getPageCount());
  });

  it("13. exhausted seal attempts: ops alert to the owner, error still rethrown; non-final attempts stay silent", async () => {
    const owner = await makeOwner();
    const docId = await completedDoc({ ownerId: owner.id });
    // The document points at a source object that does not exist, so getObject throws every time.
    await db
      .update(documents)
      .set({ sourceFileKey: `sources/${docId}/missing.pdf` })
      .where(eq(documents.id, docId));

    // Non-final attempt: rethrows into backoff, no alert enqueued.
    await expect(runTerminalSeal(db, docId, { attempts: 1, maxAttempts: 5 })).rejects.toThrow();
    expect(await emailJobs(docId, "ops_alert")).toHaveLength(0);

    // Final attempt: the §9 ops alert goes out AND the error still rethrows.
    await expect(runTerminalSeal(db, docId, { attempts: 5, maxAttempts: 5 })).rejects.toThrow();
    const alerts = await emailJobs(docId, "ops_alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].payload.to).toBe(owner.email);
    expect(String(alerts[0].payload.subject)).toContain("Sealing failed");
    expect(String(alerts[0].payload.subject)).toContain("Seal Pipeline NDA");
    expect(String(alerts[0].payload.text)).toContain("5 attempts");
    expect(String(alerts[0].payload.text)).toContain("No sealed document");
    expect(await revisions(docId)).toHaveLength(0);
    expect(await jobsFor(docId, "email.completion")).toHaveLength(0);

    // The hourly re-arm gives the dead seal a fresh budget; dying again must not write to the owner again.
    await expect(runTerminalSeal(db, docId, { attempts: 5, maxAttempts: 5 })).rejects.toThrow();
    expect(await emailJobs(docId, "ops_alert")).toHaveLength(1);
  });

  it("14. expired document seals: EXPIRED artifact with no reason clause, no completion email", async () => {
    const docId = await makeDoc();
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    await makeField(docId, ada.id, "signature");
    await sendDocument(db, docId);
    // Expired by expiresAt and the `expired` audit event: there is no expired timestamp column.
    await db
      .update(documents)
      .set({ expiresAt: new Date(Date.now() - 3600e3) })
      .where(eq(documents.id, docId));
    await appendEvent(db, { documentId: docId, type: "expired", payload: {} });

    await runTerminalSeal(db, docId); // the guard accepts expired

    const revs = await revisions(docId);
    expect(revs).toHaveLength(1);
    expect(revs[0].kind).toBe("sealed");
    const text = await pageOneText(await getObject(revs[0].fileKey));
    expect(text).toContain("EXPIRED");
    expect(text).not.toContain("reason"); // expiry carries no reason clause
    const doc = await docRow(docId);
    expect(doc.certificateFileKey).toBeTruthy();
    expect(await jobsFor(docId, "email.completion")).toHaveLength(0); // never a completion email
  });
});

describe("seal pipeline, choice fields", () => {
  async function allText(bytes: Buffer): Promise<string> {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = pdfjs.getDocument({
      data: new Uint8Array(bytes),
      useWorkerFetch: false,
      disableFontFace: true,
      verbosity: 0,
    });
    const pdf = await task.promise;
    try {
      let out = "";
      for (let p = 1; p <= pdf.numPages; p++) {
        const tc = await (await pdf.getPage(p)).getTextContent();
        out += tc.items.map((i) => ("str" in i ? i.str : "")).join(" ") + "\n";
      }
      return out;
    } finally {
      await task.destroy();
    }
  }

  it("draws the picked value into the sealed PDF and lists it in the certificate", async () => {
    const docId = await makeDoc();
    const ada = await addSigner(docId, "Ada", `ada-${docId}@x.com`);
    const dd = await addField(db, docId, {
      recipientId: ada.id, type: "dropdown", page: 1, x: 0.1, y: 0.1, w: 0.3, h: 0.05,
      required: true, label: "Plan", options: ["Starter", "Enterprise"],
    });
    const rg = await addField(db, docId, {
      recipientId: ada.id, type: "radio", page: 1, x: 0.1, y: 0.3, w: 0.3, h: 0.09,
      required: true, label: "Billing", options: ["Quarterly", "Yearly"],
    });
    await sendDocument(db, docId);
    const token = ada.signingToken!;
    await loadCeremony(db, token);
    await recordViewed(db, token, meta);
    await acceptConsent(db, token, meta);
    await insertField(db, token, { fieldId: dd.id, value: "Enterprise" }, meta);
    await insertField(db, token, { fieldId: rg.id, value: "Yearly" }, meta);
    await completeCeremony(db, token, meta);

    await runTerminalSeal(db, docId);
    const [rev] = await revisions(docId);
    const sealed = await getObject(rev.fileKey);
    const page = await pageOneText(sealed);
    expect(page).toContain("Enterprise");
    expect(page).toContain("Yearly");
    expect(page).not.toContain("Starter"); // the unpicked options are never drawn

    const certificate = await allText(await getObject((await docRow(docId)).certificateFileKey!));
    expect(certificate.toLowerCase()).toContain("plan");
    expect(certificate).toContain("Enterprise");
    expect(certificate.toLowerCase()).toContain("billing");
    expect(certificate).toContain("Yearly");

    const completed = (await listEvents(db, docId)).filter((e) => e.type === "field_completed");
    expect(completed.map((e) => (e.payload as { value: string }).value)).toEqual(["Enterprise", "Yearly"]);
  });
});
