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
 * `email.completion` job handler (spec §7): once a completed document is
 * sealed, mail every party — owner, signers, CCs — the final artifact and
 * its certificate of completion. When a trusted timestamp is expected
 * (`awaitTimestamp`), the job waits for the timestamped revision by
 * re-enqueueing itself every two minutes until `deadlineAt`; past the
 * deadline the sealed revision goes out (the timestamp lands in later
 * downloads regardless). Oversize artifacts fall back to the verify link.
 */

export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
const RECHECK_DELAY_MS = 2 * 60_000;

export interface CompletionEmailPayload {
  documentId: string;
  /** Wait (until deadlineAt) for the timestamped revision before sending. */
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
  // Seal must precede: the job fails and retries until revision 1 exists.
  if (!sealed) throw new Error(`document ${doc.id} has no sealed revision yet`);

  // The timestamp wait: check back every two minutes until the deadline.
  // No idempotency key on the re-enqueue — the per-party fan-out keys
  // below make delivery idempotent regardless of how many rechecks ran.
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
  // Cross-check the bytes against the revision's recorded sha256 before mailing
  // them out as the authoritative signed artifact — parity with the timestamp
  // path, which never extends bytes it hasn't re-hashed. A mismatch (corruption
  // or a substituted object) throws; the job retries and then alarms rather
  // than sending a wrong document to every party.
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

  // One transaction for the whole fan-out; the per-party idempotency keys
  // make a re-run (crash after commit, before job completion) a no-op.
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
      // A sender who also signed gets the owner's notice (it carries the document link too), not a second copy.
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
