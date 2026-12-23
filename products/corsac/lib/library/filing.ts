import { buildLibraryFiling, fileToLibrary, type FilingKind } from "@codefox/shared/contracts/library-filing.ts";
import type { ServeDecision } from "@codefox/shared/files/serve.ts";
import { and, eq, inArray } from "drizzle-orm";
import { env, libraryFilingPeer } from "@/lib/config/env";
import { db, type DbOrTx } from "@/lib/db/client";
import { artifactRevisions, documents, recipients, users } from "@/lib/db/schema";
import { visibilityOf } from "@/lib/documents/visibility";
import { registerHandler } from "@/lib/jobs/handlers";
import { enqueueJob } from "@/lib/jobs/service";
import { finalArtifact, TIMESTAMP_RECHECK_MS, timestampComing } from "@/lib/seal/final";
import { getInstanceSettings } from "@/lib/settings";
import { getObject } from "@/lib/storage";
import { instanceOrgId, type SealedArtifact } from "@/lib/suite/notify";

/**
 * Only while Library's door is paired and an admin files the kind. The choice is read when the seal enqueues
 * and again when the job runs, so switching it off stops what is still queued.
 * Enqueued in the seal's own transaction, keyed on the document; a seal never waits on Library. The job waits
 * for the timestamped revision and files the latest one.
 * A `private` document never leaves. Library fetches the bytes from `/api/files/<artifact>`, which asks {@link
 * libraryMayHave} first.
 */

const LIBRARY_FILE_JOB = "library.file" as const;

/** Empty while the door is not paired. */
async function filedKinds(dbx: DbOrTx): Promise<FilingKind<"corsac">[]> {
  if (!libraryFilingPeer()) return [];
  return (await getInstanceSettings(dbx)).libraryFiling;
}

/** Every document under `all`; under `products`, one an agent owns. */
async function filesDocument(dbx: DbOrTx, documentId: string): Promise<boolean> {
  if (!(await filedKinds(dbx)).includes("signed")) return false;
  if ((await getInstanceSettings(dbx)).libraryFilingFrom === "all") return true;
  const [row] = await dbx
    .select({ kind: users.kind })
    .from(documents)
    .innerJoin(users, eq(users.id, documents.ownerId))
    .where(eq(documents.id, documentId))
    .limit(1);
  return row?.kind === "agent";
}

/** In the seal's transaction. */
export async function enqueueLibraryFiling(tx: DbOrTx, documentId: string, artifact: SealedArtifact): Promise<void> {
  if (!(await filesDocument(tx, documentId))) return;
  await enqueueJob(tx, LIBRARY_FILE_JOB, { documentId, ...artifact }, { idempotencyKey: `${LIBRARY_FILE_JOB}:${documentId}` });
}

/** The outbox needs it to throw on `retry`. */
export async function fileSignedDocument(dbx: DbOrTx, payload: { documentId: string } & SealedArtifact, fetchImpl?: typeof fetch) {
  const peer = libraryFilingPeer();
  if (!peer || !(await filesDocument(dbx, payload.documentId))) return { status: "skipped" as const };
  const [doc] = await dbx
    .select({
      id: documents.id,
      title: documents.title,
      visibility: documents.visibility,
      completedAt: documents.completedAt,
      deletedAt: documents.deletedAt,
      testMode: documents.testMode,
      ownerEmail: users.email,
      ownerName: users.name,
    })
    .from(documents)
    .leftJoin(users, eq(users.id, documents.ownerId))
    .where(eq(documents.id, payload.documentId))
    .limit(1);
  const rung = doc ? visibilityOf(doc) : "private";
  // Practice documents, private ones, and ones gone or no longer completed are not filed.
  if (!doc || !doc.completedAt || doc.deletedAt || doc.testMode || rung === "private") return { status: "skipped" as const };

  const signers = await dbx
    .select({ email: recipients.email, name: recipients.name })
    .from(recipients)
    .where(and(eq(recipients.documentId, doc.id), eq(recipients.role, "signer")));
  // The timestamped revision once it exists; the payload is what the seal made a moment before.
  const artifact = await finalArtifact(dbx, doc.id, payload);
  if (!artifact) return { status: "skipped" as const };
  const base = env().BASE_URL.replace(/\/+$/, "");
  const orgId = instanceOrgId();
  const filing = buildLibraryFiling({
    source: "corsac",
    orgId,
    document: {
      id: doc.id,
      version: 1,
      title: doc.title.trim().slice(0, 200) || "Signed document",
      kind: "signed",
      url: `${base}/documents/${encodeURIComponent(doc.id)}`,
      createdAt: doc.completedAt.toISOString(),
      note: null,
    },
    visibility: rung,
    client: null,
    file: {
      orgId,
      app: "corsac",
      objectId: artifact.artifactId,
      filename: `${doc.title}.pdf`.replace(/[\r\n"\\/]/g, "").slice(0, 300) || "signed.pdf",
      contentType: "application/pdf",
      bytes: artifact.bytes,
      sha256: artifact.sha256,
      href: `${base}/api/files/${encodeURIComponent(artifact.artifactId)}`,
    },
    createdBy: doc.ownerEmail ? { email: doc.ownerEmail, name: doc.ownerName } : null,
    people: signers.map((s) => ({ email: s.email, name: s.name })),
  });
  const result = await fileToLibrary({ filing, origin: peer.origin, secret: peer.secret, fetchImpl });
  // Only the id: the address is rebuilt from the configured origin.
  if (result.status === "filed") await dbx.update(documents).set({ libraryPageId: result.pageId }).where(eq(documents.id, doc.id));
  return result;
}

/**
 * Library has no organisation or manager until someone first signs in to it. That is a wait, not a failure, so
 * it does not spend the job's attempts: the job queues itself again hourly, for up to a week.
 */
const LIBRARY_NOT_SET_UP = new Set(["unknown_org", "no_manager"]);
const LIBRARY_SETUP_WAIT_MS = 60 * 60_000;
export const LIBRARY_SETUP_MAX_WAITS = 24 * 7;

export async function runLibraryFilingJob(p: Record<string, unknown>, fetchImpl?: typeof fetch): Promise<void> {
  const payload = {
    documentId: p.documentId as string,
    artifactId: p.artifactId as string,
    sha256: p.sha256 as string,
    bytes: p.bytes as number,
  };
  // Not an attempt spent. No idempotency key: this job has run, so the next check back is a new one.
  if (await timestampComing(db, payload.documentId)) {
    await enqueueJob(db, LIBRARY_FILE_JOB, p, { runAt: new Date(Date.now() + TIMESTAMP_RECHECK_MS) });
    return;
  }
  const result = await fileSignedDocument(db, payload, fetchImpl);
  // Ids and codes only: a title or a body never reaches the log.
  if (result.status === "retry") {
    const waits = Number(p.setupWaits ?? 0);
    if (LIBRARY_NOT_SET_UP.has(result.reason) && waits < LIBRARY_SETUP_MAX_WAITS) {
      await enqueueJob(db, LIBRARY_FILE_JOB, { ...payload, setupWaits: waits + 1 }, {
        runAt: new Date(Date.now() + LIBRARY_SETUP_WAIT_MS),
        idempotencyKey: `${LIBRARY_FILE_JOB}:${payload.documentId}:setup-wait:${waits + 1}`,
      });
      console.info(`[library] filing of ${payload.documentId} waits for Library to be set up (${result.reason}); trying again in an hour`);
      return;
    }
    throw new Error(`library filing of ${payload.documentId} not taken yet: ${result.reason}`);
  }
  if (result.status === "refused") console.warn(`[library] filing of ${payload.documentId} refused: ${result.code}`);
  if (result.status === "filed") console.info(`[library] filed ${payload.documentId} as ${result.pageId}`);
}

export function registerLibraryFilingHandlers(): void {
  registerHandler(LIBRARY_FILE_JOB, (p) => runLibraryFilingJob(p));
}

/**
 * Exactly what is filed: a sealed or timestamped revision of a completed document that is not deleted, private
 * or practice, and that the organisation files.
 */
export async function libraryMayHave(dbx: DbOrTx, artifactId: string): Promise<ServeDecision> {
  const [row] = await dbx
    .select({
      documentId: documents.id,
      fileKey: artifactRevisions.fileKey,
      title: documents.title,
      visibility: documents.visibility,
      completedAt: documents.completedAt,
      deletedAt: documents.deletedAt,
      testMode: documents.testMode,
    })
    .from(artifactRevisions)
    .innerJoin(documents, eq(documents.id, artifactRevisions.documentId))
    .where(and(eq(artifactRevisions.id, artifactId), inArray(artifactRevisions.kind, ["sealed", "timestamped"])))
    .limit(1);
  if (!row || row.deletedAt) return { ok: false, code: "not_found" };
  if (!row.completedAt || row.testMode || visibilityOf(row) === "private" || !(await filesDocument(dbx, row.documentId))) return { ok: false, code: "not_exportable" };
  const bytes = await getObject(row.fileKey);
  return { ok: true, body: new Uint8Array(bytes), size: bytes.length, contentType: "application/pdf", filename: `${row.title}.pdf`, disposition: "inline" };
}
