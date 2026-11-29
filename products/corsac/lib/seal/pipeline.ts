import { createHash } from "node:crypto";
import { PDFDocument } from "@cantoo/pdf-lib";
import { and, eq } from "drizzle-orm";
import { appendEvent } from "@/lib/audit/log";
import { ownerEmailOf } from "@/lib/ceremony/guards";
import { env, tsaSpkiPins } from "@/lib/config/env";
import { db, type Db, type DbOrTx } from "@/lib/db/client";
import { isUniqueViolation } from "@codefox/shared/http/action";
import { artifactRevisions, auditEvents, chainAnchors, documents, fields, recipients } from "@/lib/db/schema";
import { enqueueLibraryFiling } from "@/lib/library/filing";
import { enqueueSuiteNotification } from "@/lib/suite/notify";
import { ensureVerificationToken, getDocument } from "@/lib/documents/service";
import { opsAlert } from "@/lib/email/templates";
import { newId } from "@/lib/ids";
import { registerHandler } from "@/lib/jobs/handlers";
import { enqueueJob, type JobRow } from "@/lib/jobs/service";
import { deriveStatus, type DocumentStatus } from "@/lib/lifecycle";
import { getInstanceSettings } from "@/lib/settings";
import { getObject, putObject } from "@/lib/storage";
import { emitWebhookEvent } from "@/lib/webhooks/emit";
import { sealPdf } from "./assemble";
import { buildCertificateData, renderCertificate } from "./certificate";
import { ensureSealCertificate } from "./certs";
import { appendDocTimeStamp } from "./doctimestamp";
import { CadesSigner } from "./signer";
import { stampFields } from "./stamp";
import { requestTimestamp } from "./tsa";

/**
 * The seal pipeline (spec §6): the three job handlers behind every terminal
 * transition. `seal.terminal` stamps + certifies + CAdES-seals revision 1,
 * `seal.timestamp` appends the RFC 3161 DocTimeStamp as revision 2, and
 * `chain.anchor` timestamps an audit-chain head. Exactly-once comes from
 * the (document_id, revision) / (document_id, seq) unique indexes — objects
 * are written under nonce'd keys BEFORE their DB row commits, so a crash
 * leaves an orphan object, never a torn or wrong-hash record.
 */

const TIMESTAMP_MAX_ATTEMPTS = 11; // 2^n-minute backoff ⇒ retries spread over ≈24–34 h (§6)
const COMPLETION_EMAIL_WAIT_MS = 15 * 60_000; // §7: wait up to 15 min for the timestamped revision
const CLOCK_DRIFT_ALERT_MS = 5 * 60_000;

export function sha256hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function registerSealHandlers(): void {
  registerHandler("seal.terminal", async (p, job) => runTerminalSeal(db, p.documentId as string, job));
  registerHandler("seal.timestamp", async (p, job) => runTimestamp(db, p.documentId as string, job));
  registerHandler("chain.anchor", async (p) =>
    runChainAnchor(db, p as { documentId: string; seq: number; headHash: string }));
}

type DocRow = NonNullable<Awaited<ReturnType<typeof getDocument>>>;

async function requireDoc(dbx: DbOrTx, documentId: string): Promise<DocRow> {
  const doc = await getDocument(dbx, documentId);
  if (!doc) throw new Error(`document not found: ${documentId}`);
  return doc;
}

/**
 * The follow-up jobs of a committed revision 1. Idempotency-keyed, so
 * calling this again (crash-after-commit recovery) is a no-op when the
 * jobs already exist.
 */
async function ensureFollowUpJobs(
  dbx: DbOrTx,
  doc: DocRow,
  status: DocumentStatus,
  tsaUrls: string[],
): Promise<void> {
  const wantTimestamp = !doc.testMode && env().TSA_ENABLED && tsaUrls.length > 0;
  if (wantTimestamp) {
    await enqueueJob(dbx, "seal.timestamp", { documentId: doc.id }, {
      idempotencyKey: `seal.ts:${doc.id}`,
      maxAttempts: TIMESTAMP_MAX_ATTEMPTS,
    });
  }
  if (status === "completed") {
    await enqueueJob(dbx, "email.completion", {
      documentId: doc.id,
      awaitTimestamp: wantTimestamp,
      deadlineAt: new Date(Date.now() + COMPLETION_EMAIL_WAIT_MS).toISOString(),
    }, { idempotencyKey: `email.completion:${doc.id}` });
  }
}

async function revisionRow(dbx: DbOrTx, documentId: string, revision: number) {
  const [row] = await dbx
    .select()
    .from(artifactRevisions)
    .where(and(eq(artifactRevisions.documentId, documentId), eq(artifactRevisions.revision, revision)))
    .limit(1);
  return row;
}

/** The decline/void reason the status stamp prints (spec §6). */
async function outcomeReason(dbx: DbOrTx, doc: DocRow, status: DocumentStatus) {
  let declineReason: string | null = null;
  let voidReason: string | null = null;
  if (status === "declined") {
    const rcps = await dbx.select().from(recipients).where(eq(recipients.documentId, doc.id));
    declineReason = rcps.find((r) => r.declinedAt)?.declineReason ?? null;
  }
  if (status === "voided") {
    const [voided] = await dbx
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(and(eq(auditEvents.documentId, doc.id), eq(auditEvents.type, "voided")))
      .limit(1);
    voidReason = (voided?.payload as { reason?: string } | undefined)?.reason ?? null;
  }
  return { declineReason, voidReason };
}

/**
 * Seal a terminal document, with §9's failure alarm: a dead seal.terminal
 * job means NO artifact and NO completion email — nothing downstream ever
 * fires — so on the FINAL attempt any error enqueues an ops alert to the
 * document owner before rethrowing. The hourly re-arm (rearmUnsealedSeals)
 * gives a dead seal a fresh budget, so the alert is keyed per document: the
 * owner hears it once, not once an hour. The alert is best-effort (its own
 * failure logs and never masks the seal error); non-final failures just
 * rethrow into backoff.
 */
export async function runTerminalSeal(
  dbx: Db,
  documentId: string,
  job: Pick<JobRow, "attempts" | "maxAttempts"> = { attempts: 1, maxAttempts: 5 },
): Promise<void> {
  try {
    await sealTerminal(dbx, documentId);
  } catch (e) {
    if (job.attempts >= job.maxAttempts) {
      try {
        const doc = await getDocument(dbx, documentId);
        const owner = doc ? await ownerEmailOf(dbx, doc.ownerId) : null;
        if (doc && owner) {
          const error = e instanceof Error ? e.message : String(e);
          await enqueueJob(dbx, "email.send", {
            ...opsAlert({
              doc,
              to: owner,
              subject: `Sealing failed: ${doc.title}`,
              body:
                `Sealing "${doc.title}" failed after ${job.attempts} attempts. No sealed document ` +
                `was made and nobody was told it is complete. Corsac tries again once an hour, ` +
                `without writing again, but the cause will not go away by itself: whoever runs ` +
                `this server needs to look at it. Last error: ${error}`,
            }),
          }, { idempotencyKey: `seal-failed:${documentId}` });
        }
      } catch (alertError) {
        console.error(`[seal] failed to enqueue seal-failure ops alert for ${documentId}`, alertError);
      }
    }
    throw e;
  }
}

/**
 * Seal a terminal document as artifact revision 1: stamp the inserted
 * fields (+ DECLINED/VOIDED/EXPIRED banner, test-mode watermark), append
 * the certificate of completion, CAdES-seal, then commit the revision row,
 * the `sealed` event, and the follow-up jobs in one transaction.
 */
async function sealTerminal(dbx: Db, documentId: string): Promise<void> {
  const doc = await requireDoc(dbx, documentId);
  const status = deriveStatus(doc);
  if (status !== "completed" && status !== "declined" && status !== "voided" && status !== "expired") {
    // A race with an uncommitted terminal transition — the job retries.
    throw new Error(`document ${documentId} is ${status}, not terminal: seal retried`);
  }
  const { tsaUrls } = await getInstanceSettings(dbx);

  // Crash-after-commit recovery: revision 1 exists → only make sure the
  // follow-ups exist (idempotency-keyed no-ops when they do).
  if (await revisionRow(dbx, documentId, 1)) {
    await ensureFollowUpJobs(dbx, doc, status, tsaUrls);
    return;
  }

  const vtoken = await ensureVerificationToken(dbx, documentId);
  if (!doc.sourceFileKey) throw new Error(`document has no source file: ${documentId}`);
  const original = await getObject(doc.sourceFileKey);
  const docFields = await dbx.select().from(fields).where(eq(fields.documentId, documentId));
  const { declineReason, voidReason } = await outcomeReason(dbx, doc, status);
  const stamped = await stampFields(original, {
    doc: { status, testMode: doc.testMode, declineReason, voidReason },
    fields: docFields,
  });
  const preSealSha256 = sha256hex(stamped);

  // The certificate reads the chain BEFORE the `sealed` event, so its event
  // log is a prefix of the final chain by construction (§7).
  const seal = await ensureSealCertificate(dbx);
  const certData = await buildCertificateData(dbx, documentId, {
    vtoken,
    resultSha256: preSealSha256,
  });
  const certPdf = await renderCertificate(certData);

  const merged = await PDFDocument.load(stamped);
  const certDoc = await PDFDocument.load(new Uint8Array(certPdf));
  for (const page of await merged.copyPages(certDoc, certDoc.getPageIndices())) {
    merged.addPage(page);
  }
  const withCertificate = Buffer.from(await merged.save({ useObjectStreams: false }));

  const sealedAt = new Date();
  const sealed = await sealPdf(withCertificate, new CadesSigner(seal), { signingTime: sealedAt });
  const artifactSha = sha256hex(sealed);

  // Objects first, under nonce'd keys: a crash here orphans bytes, never
  // commits a record whose object is missing or torn.
  const artifactKey = `artifacts/${documentId}/r1-${newId("art")}.pdf`;
  const certificateKey = `certificates/${documentId}-${newId("art")}.pdf`;
  await putObject(artifactKey, sealed);
  await putObject(certificateKey, certPdf);

  const artifactId = newId("art");
  try {
    await dbx.transaction(async (tx) => {
      await tx.insert(artifactRevisions).values({
        id: artifactId,
        documentId,
        revision: 1,
        kind: "sealed",
        sha256: artifactSha,
        fileKey: artifactKey,
      });
      await appendEvent(tx, {
        documentId,
        type: "sealed",
        payload: { revision: 1, sha256: artifactSha, kind: "sealed", preSealSha256 },
      });
      await tx
        .update(documents)
        .set({ certificateFileKey: certificateKey })
        .where(eq(documents.id, documentId));
      // The artifact event carries the capability URLs (spec §8): the
      // vtoken exists from this pipeline run, so they are real, not minted
      // ahead of the artifact they point at. `status` says WHICH terminal
      // outcome got sealed — the event fires for declined/voided too.
      await emitWebhookEvent(tx, "document.sealed", doc, {
        status,
        signedPdfUrl: `${env().BASE_URL}/verify/${vtoken}/artifact`,
        certificateUrl: `${env().BASE_URL}/verify/${vtoken}/certificate`,
      });
      await ensureFollowUpJobs(tx, doc, status, tsaUrls);
      // Inside the transaction, with the artifact row it refers to: the suite
      // event is now as durable as the seal itself, and a re-entered seal
      // enqueues nothing new. Only a genuinely completed document is news —
      // this pipeline also runs for declined and voided ones.
      if (status === "completed") {
        await enqueueSuiteNotification(tx, documentId, {
          artifactId,
          sha256: artifactSha,
          bytes: sealed.length,
        });
        // Filed in Vulpes Library too, where an admin chose to (lib/library/filing.ts): queued here, sent later.
        await enqueueLibraryFiling(tx, documentId, { artifactId, sha256: artifactSha, bytes: sealed.length });
      }
    });
  } catch (e) {
    // A unique violation is a lost seal race ONLY if the winner's revision
    // row is really there. A 23505 surfacing from any other statement in
    // the transaction must stay loud (the job retries) — swallowing it
    // would complete the job with a never-sealed document.
    if (isUniqueViolation(e) && (await revisionRow(dbx, documentId, 1))) return;
    throw e;
  }
}

/**
 * Append the DocTimeStamp revision. On the FINAL attempt any failure is
 * banked as evidence — `timestamp_failed` + an ops alert to the owner —
 * before rethrowing (the artifact stands sealed without trusted time).
 */
export async function runTimestamp(
  dbx: Db,
  documentId: string,
  job: Pick<JobRow, "attempts" | "maxAttempts">,
): Promise<void> {
  if (await revisionRow(dbx, documentId, 2)) return;
  const doc = await requireDoc(dbx, documentId);
  const rev1 = await revisionRow(dbx, documentId, 1);
  if (!rev1) throw new Error(`no sealed revision to timestamp: ${documentId}`);
  const r1bytes = await getObject(rev1.fileKey);
  if (sha256hex(r1bytes) !== rev1.sha256) {
    // A corrupted store must fail loudly — never timestamp the wrong bytes.
    throw new Error(`stored revision 1 of ${documentId} does not match its recorded sha256`);
  }
  const { tsaUrls } = await getInstanceSettings(dbx);

  try {
    const { bytes, tsaUrl, genTime } = await appendDocTimeStamp(r1bytes, (digest) =>
      // Pins belong here and not in the verifier: these are OUR outbound
      // requests. lib/seal/verify-upload.ts checks third-party PDFs through
      // the same module unpinned, because rejecting a foreign document
      // timestamped by an authority we happen not to use would be a bug.
      requestTimestamp(digest, tsaUrls, { spkiPins: tsaSpkiPins() }),
    );

    const driftMs = Math.abs(genTime.getTime() - Date.now());
    if (driftMs > CLOCK_DRIFT_ALERT_MS) {
      // Flagged evidence, not blocked evidence: alert and continue.
      const owner = await ownerEmailOf(dbx, doc.ownerId);
      if (owner) {
        await enqueueJob(dbx, "email.send", {
          ...opsAlert({
            doc,
            to: owner,
            subject: `This server's clock is off: ${doc.title}`,
            body:
              `This server's clock and the timestamp service (${tsaUrl}) disagreed by ` +
              `${Math.round(driftMs / 1000)} seconds while timestamping "${doc.title}". ` +
              `Check that the server keeps its time in step (NTP).`,
          }),
        });
      }
    }

    const sha = sha256hex(bytes);
    const fileKey = `artifacts/${documentId}/r2-${newId("art")}.pdf`;
    await putObject(fileKey, bytes);
    try {
      await dbx.transaction(async (tx) => {
        await tx.insert(artifactRevisions).values({
          id: newId("art"),
          documentId,
          revision: 2,
          kind: "timestamped",
          sha256: sha,
          fileKey,
        });
        await appendEvent(tx, {
          documentId,
          type: "timestamped",
          payload: { revision: 2, sha256: sha, tsaUrl },
        });
      });
    } catch (e) {
      // Lost race only if revision 2 truly exists; any other 23505 rethrows.
      if (isUniqueViolation(e) && (await revisionRow(dbx, documentId, 2))) return;
      throw e;
    }
  } catch (e) {
    if (job.attempts >= job.maxAttempts) {
      const error = e instanceof Error ? e.message : String(e);
      await dbx.transaction(async (tx) => {
        await appendEvent(tx, { documentId, type: "timestamp_failed", payload: { tsaUrls, error } });
        const owner = await ownerEmailOf(tx, doc.ownerId);
        if (owner) {
          await enqueueJob(tx, "email.send", {
            ...opsAlert({
              doc,
              to: owner,
              subject: `Trusted timestamp failed: ${doc.title}`,
              body:
                `Every timestamp service this server is set to use (${tsaUrls.join(", ")}) failed while ` +
                `timestamping "${doc.title}". The document is sealed and can still be checked. ` +
                `It only lacks an independent record of when it was sealed. Last error: ${error}`,
            }),
          });
        }
      });
    }
    throw e; // backoff retries until the attempts budget is spent
  }
}

/** RFC 3161-anchor one audit-chain head (spec §6): TST over sha256(headHash bytes). */
export async function runChainAnchor(
  dbx: Db,
  args: { documentId: string; seq: number; headHash: string },
): Promise<void> {
  const doc = await requireDoc(dbx, args.documentId);
  const { tsaUrls } = await getInstanceSettings(dbx);
  if (doc.testMode || !env().TSA_ENABLED || tsaUrls.length === 0) {
    console.log(`[seal] chain anchor skipped for ${args.documentId} seq ${args.seq} (TSA off or test mode)`);
    return;
  }
  const digest = createHash("sha256").update(Buffer.from(args.headHash, "hex")).digest();
  const { tst, tsaUrl } = await requestTimestamp(digest, tsaUrls, { spkiPins: tsaSpkiPins() });
  await dbx
    .insert(chainAnchors)
    .values({
      id: newId("anc"),
      documentId: args.documentId,
      seq: args.seq,
      headHash: args.headHash,
      tsaUrl,
      tst,
    })
    .onConflictDoNothing({ target: [chainAnchors.documentId, chainAnchors.seq] });
}
