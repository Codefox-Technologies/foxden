import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { ownerEmailOf } from "@/lib/ceremony/guards";
import { env } from "@/lib/config/env";
import { db, type Db } from "@/lib/db/client";
import { artifactRevisions, recipients } from "@/lib/db/schema";
import { getDocument } from "@/lib/documents/service";
import { registerHandler } from "@/lib/jobs/handlers";
import { enqueueJob, type JobRow } from "@/lib/jobs/service";
import { ensureSealCertificate } from "@/lib/seal/certs";
import { getObject } from "@/lib/storage";
import { completionNotice } from "./templates";
import { getBranding } from "@/lib/branding";

/**
 * With `awaitTimestamp` the job re-enqueues itself every two minutes until the timestamped revision exists or
 * `deadlineAt` passes, then sends the sealed one. An oversize artifact goes as the verify link.
 */

export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
const RECHECK_DELAY_MS = 2 * 60_000;

interface CompletionEmailPayload {
  documentId: string;
  /** Until deadlineAt. */
  awaitTimestamp: boolean;
  deadlineAt: string;
}

export function registerCompletionEmailHandler(): void {
  registerHandler("email.completion", async (payload, job) =>
    runCompletionEmail(db, payload as unknown as CompletionEmailPayload, job));
}

export async function runCompletionEmail(
  dbx: Db,
  payload: CompletionEmailPayload,
  _job?: JobRow,
): Promise<void> {
  const doc = await getDocument(dbx, payload.documentId);
  if (!doc) throw new Error(`document not found: ${payload.documentId}`);

  const revs = await dbx
    .select()
    .from(artifactRevisions)
    .where(eq(artifactRevisions.documentId, doc.id))
    .orderBy(artifactRevisions.revision);
  const sealed = revs.find((r) => r.kind === "sealed");
  const timestamped = revs.find((r) => r.kind === "timestamped");
  // The job fails and retries until revision 1 exists.
  if (!sealed) throw new Error(`document ${doc.id} has no sealed revision yet`);

  // No idempotency key on the re-enqueue: the per-party keys below keep delivery idempotent however many
  // rechecks ran.
  if (payload.awaitTimestamp && !timestamped && Date.now() < new Date(payload.deadlineAt).getTime()) {
    await enqueueJob(dbx, "email.completion", { ...payload }, {
      runAt: new Date(Date.now() + RECHECK_DELAY_MS),
    });
    return;
  }

  const best = timestamped ?? sealed;
  if (!doc.certificateFileKey || !doc.verificationToken) {
    throw new Error(`document ${doc.id} is sealed but has no certificate/verification token`);
  }

  const artifact = await getObject(best.fileKey);
  // Check the bytes against the revision's recorded sha256 before mailing them as the signed artifact. A
  // mismatch throws, so the job retries and alarms rather than send a wrong document.
  const artifactSha = createHash("sha256").update(artifact).digest("hex");
  if (artifactSha !== best.sha256) {
    throw new Error(
      `artifact ${best.fileKey} bytes do not match recorded sha256 (${best.sha256}): refusing to mail`,
    );
  }
  const certificate = await getObject(doc.certificateFileKey);
  const linkOnly = artifact.length + certificate.length > MAX_ATTACHMENT_BYTES;
  const attachmentKeys = linkOnly
    ? undefined
    : [
        { filename: `${doc.title} (signed).pdf`, fileKey: best.fileKey },
        { filename: `${doc.title} (certificate).pdf`, fileKey: doc.certificateFileKey },
      ];

  const seal = await ensureSealCertificate(dbx);
  const common = {
    doc,
    verifyUrl: `${env().BASE_URL}/verify/${doc.verificationToken}`,
    sealFingerprint: seal.fingerprintSha256,
    attachmentKeys,
    linkOnly,
    branding: await getBranding(dbx),
  };

  const parties = await dbx.select().from(recipients).where(eq(recipients.documentId, doc.id));
  const ownerEmail = await ownerEmailOf(dbx, doc.ownerId);

  // One transaction for the whole fan-out; the per-party idempotency keys make a re-run a no-op.
  await dbx.transaction(async (tx) => {
    if (ownerEmail) {
      await enqueueJob(
        tx,
        "email.send",
        { ...completionNotice({ ...common, to: ownerEmail, audience: "owner" }) },
        { idempotencyKey: `completion-email:${doc.id}:owner` },
      );
    }
    for (const r of parties) {
      // A sender who also signed gets the owner's notice, not a second copy.
      if (ownerEmail && r.email.toLowerCase() === ownerEmail.toLowerCase()) continue;
      await enqueueJob(
        tx,
        "email.send",
        { ...completionNotice({ ...common, to: r.email, audience: "recipient", recipientId: r.id }) },
        { idempotencyKey: `completion-email:${doc.id}:${r.id}` },
      );
    }
  });
}
