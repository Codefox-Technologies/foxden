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
 * Corsac files its signed documents in Vulpes Library, the suite's one document home
 * (`@codefox/shared/contracts/library-filing.ts`).
 *
 * - **A manager's choice.** Only while Library's door is paired (`LIBRARY_CORSAC_SECRET` and `LIBRARY_ORIGIN`)
 *   and the kind is filed (`instance_settings.library_filing`, Settings or the `set_library_filing` MCP tool),
 *   and only the documents the choice takes (`library_filing_from`, `./filing-from.ts`: every one, or the ones
 *   another product made for a room or a deal). A new install starts with the second (`./new-install.ts`); an
 *   earlier one keeps what it had. All of it is read when the seal enqueues and again when the job runs, so
 *   switching it off stops what is still queued.
 * - **Durable, never in the way.** Enqueued in the seal's own transaction, keyed on the document, so a
 *   re-entered seal files nothing twice; sent by the outbox, which retries while Library is down. A seal
 *   never waits on Library.
 * - **Never wider than here.** A `private` document never leaves; the rest go with their rung (`org` or
 *   `admins`), and Library files them in Corsac's own space, readable by admins.
 * - **The final copy** (`../seal/final.ts`): the seal queues the job with revision 1, the trusted timestamp adds
 *   revision 2 a moment later, and the job waits for it and files the latest revision.
 * - **Bytes by reference.** Library fetches the sealed PDF from `/api/files/<artifact>` (`../../app/api/files`),
 *   signed with the same pair secret, and the route asks {@link libraryMayHave} first.
 */

export const LIBRARY_FILE_JOB = "library.file" as const;

/** The kinds an admin chose to file, while the door is paired; empty otherwise. */
export async function filedKinds(dbx: DbOrTx): Promise<FilingKind<"corsac">[]> {
  if (!libraryFilingPeer()) return [];
  return (await getInstanceSettings(dbx)).libraryFiling;
}

/**
 * Is this document one the organisation files, while it files signed documents at all? Every document under
 * `all`; under `products`, one an agent owns: made through an agent's key, which is how a Vulpes room's document
 * and the paper Fennec draws for a deal are made.
 */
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

/** Queue the filing of a completed document's sealed PDF, in the seal's transaction. */
export async function enqueueLibraryFiling(tx: DbOrTx, documentId: string, artifact: SealedArtifact): Promise<void> {
  if (!(await filesDocument(tx, documentId))) return;
  await enqueueJob(tx, LIBRARY_FILE_JOB, { documentId, ...artifact }, { idempotencyKey: `${LIBRARY_FILE_JOB}:${documentId}` });
}

/** What happened to one job. Exported for the tests; the outbox only needs it to throw on `retry`. */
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
  // Practice documents, ones gone or no longer completed, and private ones are not filed.
  if (!doc || !doc.completedAt || doc.deletedAt || doc.testMode || rung === "private") return { status: "skipped" as const };

  const signers = await dbx
    .select({ email: recipients.email, name: recipients.name })
    .from(recipients)
    .where(and(eq(recipients.documentId, doc.id), eq(recipients.role, "signer")));
  // The latest revision, the timestamped one once it exists: the payload is what the seal made, a moment before.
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
  // Keep Library's page id so the document page can open the filed copy. Only the id: the address is rebuilt from the configured origin.
  if (result.status === "filed") await dbx.update(documents).set({ libraryPageId: result.pageId }).where(eq(documents.id, doc.id));
  return result;
}

/**
 * Library answers these while it has no organisation or manager yet: on a fresh box, until someone first signs in
 * to it. That is a wait, not a failure, so it does not spend the job's five attempts (gone in about half an hour):
 * the job queues itself again an hour later, for up to a week of waits.
 */
const LIBRARY_NOT_SET_UP = new Set(["unknown_org", "no_manager"]);
export const LIBRARY_SETUP_WAIT_MS = 60 * 60_000;
export const LIBRARY_SETUP_MAX_WAITS = 24 * 7;

/** One filing job. Exported for the tests; the worker runs it through the outbox. */
export async function runLibraryFilingJob(p: Record<string, unknown>, fetchImpl?: typeof fetch): Promise<void> {
  const payload = {
    documentId: p.documentId as string,
    artifactId: p.artifactId as string,
    sha256: p.sha256 as string,
    bytes: p.bytes as number,
  };
  // Not an attempt spent, and no idempotency key: the job behind it has run, so the next check back is a new job.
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

/** Wired by the worker entrypoint, beside the suite notification. */
export function registerLibraryFilingHandlers(): void {
  registerHandler(LIBRARY_FILE_JOB, (p) => runLibraryFilingJob(p));
}

/**
 * May Library have this sealed artifact? Only a sealed or timestamped revision of a completed document that is not deleted, not private and not practice, and is one the
 * organisation files: exactly what is filed.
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
