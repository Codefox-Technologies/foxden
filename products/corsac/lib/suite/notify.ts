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
 * Corsac → the suite: "the document came back signed".
 *
 * **The one cross-product fact this estate most cares about and has never had
 * a channel for.** A signed SOW is what turns a deal into work, and until now
 * that news travelled by a human telling somebody. This is the same mechanism
 * Arctic uses to tell Fennec about a meeting — `@codefox/shared/contracts`,
 * one schema on both ends, HMAC over the raw body, per-org destination.
 *
 * **Deliberately not the `webhooks` table.** That system is the customer-facing
 * one: its payload shapes are a public API for self-hosters and its events are
 * Corsac's own vocabulary (`document.sealed` carries verify-token URLs). This
 * is the suite's shared contract, a different audience with a different
 * compatibility promise, and mixing them would make one a hostage of the other.
 *
 * **The sealed PDF travels as a reference, never as bytes.** `FileRef` names
 * where it lives and what it hashes to; Fennec fetches it from this instance,
 * under this instance's rules, only if somebody actually opens it. Corsac keeps
 * its write-once local store and Fennec never learns it exists.
 */

/**
 * The tenant this instance's documents belong to.
 *
 * Corsac has no per-document tenancy column yet, which is exactly why `corsac`
 * is still in `HOME_ORG_ONLY_APPS` — one instance, one org. The instance's own
 * org is therefore the honest answer, and it is the same one its sign-in policy
 * derives. When `documents.org_id` lands, this becomes a column read and
 * nothing else about the bridge changes.
 *
 * **Derived from this product's own `env()`, not from `process.env`.**
 * `policyFromEnv()` reads `ALLOWED_EMAIL_DOMAINS` raw and falls back to the
 * literal `"codefox.ai"`; `lib/config/env.ts` independently defaults the same
 * variable to the same literal. Two hardcoded copies of one fact that must
 * agree is one copy too many — the first time they disagree, this instance
 * stamps refs with an org its own file endpoint then refuses. One source.
 */
export function instanceOrgId(): string {
  return orgIdForDomain(allowedEmailDomains()[0] ?? "codefox.ai");
}

export interface SealedArtifact {
  /** `artifact_revisions.id` — the object id a peer asks for. */
  artifactId: string;
  sha256: string;
  bytes: number;
}

/**
 * Emit `document.completed` for a document whose terminal artifact now exists.
 *
 * Best-effort, and it must stay that way: this runs inside the seal pipeline,
 * and a peer that is down must never be able to fail a seal. `deliverEvent`
 * never throws.
 */
/**
 * Enqueue the notification, inside the caller's transaction.
 *
 * **Durable, not fire-and-forget.** The first cut of this called `deliverEvent`
 * directly after the seal committed, and lost the event two ways: the seal
 * pipeline's lost-race path returns before reaching it, and a crash between the
 * commit and the call left nothing to retry. Corsac's *own* `document.sealed`
 * has always ridden the outbox; the event that tells the CRM the SOW came back
 * signed was strictly less reliable than it, which is backwards.
 *
 * Idempotency-keyed on the document, so a re-entered seal (crash-after-commit
 * recovery) enqueues nothing new — the same shape `ensureFollowUpJobs` uses.
 *
 * **Only a document Fennec may have** (`./may-leave.ts`): one shared with the
 * whole organisation, or the paper Fennec's own agent drew. Fennec shows what
 * it is told to every member, so a private document, or one only managers
 * open, queues nothing; the job asks again when it runs.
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
 * A completed document its owner has just shared with the whole organisation:
 * Fennec is told now, since the seal told it nothing. The same job key as the
 * seal's, so a document Fennec was already told of is not told again.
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

/** Wired by the worker entrypoint, alongside the seal and webhook handlers. */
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
    // Asked again here: its owner may have narrowed it since the seal queued this.
    if (!(await fennecMayHave(db, documentId))) return;
    // The final copy (lib/seal/final.ts): wait for the trusted timestamp, then hand on the latest revision. The
    // check back is a new job, with no key: this one has run.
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

export async function notifySuiteDocumentCompleted(
  dbx: DbOrTx,
  doc: { id: string; title: string; completedAt: Date | null; templateId?: string | null; testMode?: boolean },
  artifact: SealedArtifact | null,
  verificationToken: string | null,
): Promise<void> {
  const destination = suiteEventDestination();
  // Only a genuinely completed document is news. A sealed *declined* or
  // *voided* document is a terminal artifact too, and it is not "the SOW came
  // back signed" — the seal pipeline fires for all three.
  if (!destination || !doc.completedAt) return;

  const base = env().BASE_URL.replace(/\/+$/, "");
  const signed = await dbx
    .select({
      name: recipients.name,
      email: recipients.email,
      role: recipients.role,
      // A recipient's own `completed_at` is when THEY finished signing — the
      // document's is when the last one did.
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
        // CC rows never sign; a signer with no `completed_at` did not finish.
        .filter((r): r is typeof r & { signedAt: Date } =>
          r.role === "signer" && r.signedAt !== null,
        )
        .map((r) => ({ name: r.name, email: r.email, signedAt: r.signedAt.toISOString() })),
      completedAt: doc.completedAt.toISOString(),
      sealed,
      verifyUrl: verificationToken ? `${base}/verify/${verificationToken}` : null,
      // What kind of document this is, for a receiver that must tell an SOW
      // from an NDA without reading its title, and whether it was practice.
      templateId: doc.templateId ?? null,
      testMode: doc.testMode === true,
      emittedAt: new Date().toISOString(),
    });
  } catch (err) {
    // A build failure is a bug in this mapping, not a delivery problem — and it
    // must not take a seal down with it. Only the document id is logged.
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

  // **Throws on failure, on purpose.** `deliverEvent` never throws so that an
  // export cannot fail the operation that triggered it — correct when this ran
  // inline in the seal pipeline, and wrong now that it runs as its own job.
  // Swallowing here would mark the job done and lose the event; throwing hands
  // it back to the outbox, which retries and eventually dead-letters it where
  // an operator can see it.
  if (result.status === "failed") {
    throw new Error(`suite delivery failed: ${result.reason}`);
  }
}
