import { buildDocumentCompleted, deliverEvent, type FileRef } from "@codefox/shared/contracts";
import { db } from "@/lib/db/client";
import { enqueueJob } from "@/lib/jobs/service";
import { registerHandler } from "@/lib/jobs/handlers";
import { orgIdForDomain } from "@codefox/shared/tenancy";
import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { documents, recipients } from "@/lib/db/schema";
import { allowedEmailDomains, env, suiteEventDestination } from "@/lib/config/env";
import { finalArtifact, TIMESTAMP_RECHECK_MS, timestampComing } from "@/lib/seal/final";
import { fennecMayHave } from "./may-leave";

/**
 * Not the `webhooks` table on purpose: those payloads are Corsac's public API, this is the suite's shared
 * contract. The sealed PDF travels as a reference, never as bytes: Fennec fetches it from here, under this
 * instance's rules.
 */

/**
 * One instance, one organisation: there is no per-document tenancy column. Derived from `env()`, never from
 * `process.env`, or this instance could stamp refs with an organisation its own file endpoint then refuses.
 */
export function instanceOrgId(): string {
  return orgIdForDomain(allowedEmailDomains()[0] ?? "codefox.ai");
}

export interface SealedArtifact {
  artifactId: string;
  sha256: string;
  bytes: number;
}

/** Runs inside the seal pipeline, so a peer that is down must never fail a seal. */
/**
 * In the caller's transaction, so a crash cannot lose it, and keyed on the document, so a re-entered seal
 * enqueues nothing new. Only for a document Fennec may have (`./may-leave.ts`); the job asks again when it
 * runs.
 */
export async function enqueueSuiteNotification(
  tx: DbOrTx,
  documentId: string,
  artifact: SealedArtifact,
): Promise<void> {
  if (!suiteEventDestination() || !(await fennecMayHave(tx, documentId))) return;
  await enqueueJob(
    tx,
    "suite.notify",
    { documentId, ...artifact },
    { idempotencyKey: `suite.notify:${documentId}` },
  );
}

/**
 * The seal told Fennec nothing of a document that was not shared then. The same job key as the seal's, so
 * nothing is told twice.
 */
export async function announceNowShared(tx: DbOrTx, documentId: string): Promise<void> {
  if (!suiteEventDestination()) return;
  const [doc] = await tx
    .select({ completedAt: documents.completedAt, testMode: documents.testMode })
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1);
  if (!doc?.completedAt) return;
  const artifact = await finalArtifact(tx, documentId);
  if (!artifact) return;
  await enqueueSuiteNotification(tx, documentId, artifact);
}

export function registerSuiteHandlers(): void {
  registerHandler("suite.notify", async (p) => {
    const documentId = p.documentId as string;
    const [doc] = await db
      .select({
        id: documents.id,
        title: documents.title,
        completedAt: documents.completedAt,
        verificationToken: documents.verificationToken,
        templateId: documents.templateId,
        testMode: documents.testMode,
      })
      .from(documents)
      .where(eq(documents.id, documentId))
      .limit(1);
    if (!doc) throw new Error(`document not found: ${documentId}`);
    // Asked again: its owner may have narrowed it since the seal queued this.
    if (!(await fennecMayHave(db, documentId))) return;
    // Wait for the trusted timestamp, then hand on the latest revision (lib/seal/final.ts). The check back is a
    // new job with no key: this one has run.
    if (await timestampComing(db, documentId)) {
      await enqueueJob(db, "suite.notify", p, { runAt: new Date(Date.now() + TIMESTAMP_RECHECK_MS) });
      return;
    }
    const artifact = await finalArtifact(db, documentId, {
      artifactId: p.artifactId as string,
      sha256: p.sha256 as string,
      bytes: p.bytes as number,
    });

    await notifySuiteDocumentCompleted(db, doc, artifact, doc.verificationToken);
  });
}

async function notifySuiteDocumentCompleted(
  dbx: DbOrTx,
  doc: { id: string; title: string; completedAt: Date | null; templateId?: string | null; testMode?: boolean },
  artifact: SealedArtifact | null,
  verificationToken: string | null,
): Promise<void> {
  const destination = suiteEventDestination();
  // The seal pipeline also fires for declined and voided documents, which are not news.
  if (!destination || !doc.completedAt) return;

  const base = env().BASE_URL.replace(/\/+$/, "");
  const signed = await dbx
    .select({
      name: recipients.name,
      email: recipients.email,
      role: recipients.role,
      // A recipient's own `completed_at` is when they finished; the document's is when the last one did.
      signedAt: recipients.completedAt,
    })
    .from(recipients)
    .where(eq(recipients.documentId, doc.id));

  const sealed: FileRef | null = artifact
    ? {
        orgId: instanceOrgId(),
        app: "corsac",
        objectId: artifact.artifactId,
        filename: `${doc.title}.pdf`.replace(/[\r\n"\\]/g, ""),
        contentType: "application/pdf",
        bytes: artifact.bytes,
        sha256: artifact.sha256,
        href: `${base}/api/files/${encodeURIComponent(artifact.artifactId)}`,
      }
    : null;

  let event;
  try {
    event = buildDocumentCompleted({
      orgId: instanceOrgId(),
      documentId: doc.id,
      title: doc.title,
      sourceUrl: `${base}/documents/${encodeURIComponent(doc.id)}`,
      signers: signed
        // CC rows never sign; a signer without `completed_at` did not finish.
        .filter((r): r is typeof r & { signedAt: Date } =>
          r.role === "signer" && r.signedAt !== null,
        )
        .map((r) => ({ name: r.name, email: r.email, signedAt: r.signedAt.toISOString() })),
      completedAt: doc.completedAt.toISOString(),
      sealed,
      verifyUrl: verificationToken ? `${base}/verify/${verificationToken}` : null,
      // So a receiver can tell an SOW from an NDA without reading the title, and see that it was practice.
      templateId: doc.templateId ?? null,
      testMode: doc.testMode === true,
      emittedAt: new Date().toISOString(),
    });
  } catch (err) {
    // A bug in this mapping must not take a seal down. Only the document id is logged.
    console.error(`[suite] could not build document.completed for ${doc.id}:`, err);
    return;
  }

  const result = await deliverEvent({
    event,
    resolveDestination: () => destination,
    onError: ({ eventId, reason }) => {
      console.error(`[suite] document.completed delivery failed for ${eventId}: ${reason}`);
    },
  });

  // Throws on failure, on purpose: swallowing it would mark the job done and lose the event. The outbox retries.
  if (result.status === "failed") {
    throw new Error(`suite delivery failed: ${result.reason}`);
  }
}
