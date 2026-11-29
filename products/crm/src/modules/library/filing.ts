import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { fennecDocumentFilePath } from "@codefox/shared/contracts/library-fennec.ts";
import { buildLibraryFiling, fileToLibrary } from "@codefox/shared/contracts/library-filing.ts";
import { env, features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { companies, documentVersions, documents, users } from "@/db/schema";
import { versionFileName } from "@/modules/client-record/documents";
import { enqueueJob } from "@/modules/jobs/service";
import { clientDocumentSettings } from "@/modules/settings/registry";
import { libraryOrgId, libraryPairIssue } from "./pair";

/**
 * Fennec files a copy of each new document version in Vulpes Library, the suite's one document home
 * (`@codefox/shared/contracts/library-filing.ts`).
 *
 * This is for an instance that keeps its client documents here (`client_documents_in` is `fennec`): the
 * document stays here and Library holds a copy, in the company's client space, with a link back. An
 * instance that keeps them in Library saves them there in the first place, and `move_documents_to_library`
 * moves the old ones; Library files both on the same page (`fennec:<document>`).
 *
 * - **Opt-in.** Only with the documents module on, Library paired (`LIBRARY_FENNEC_SECRET`, `LIBRARY_ORIGIN`,
 *   a sign-in domain) and `file_documents_in_library` set by an admin. All of it is read again when the job
 *   runs, so switching it off stops what is still queued.
 * - **Durable.** Enqueued in the transaction that writes the version, keyed on it; the outbox retries while
 *   Library is down, and a save never waits on Library.
 * - **Never wider than here.** A confidential document is never filed, nor a version the arrival scan found a
 *   credential in. The rest are readable by every member here, so they go at the `org` rung. (A confidential
 *   one reaches Library only by the move, which says who opens it here and lets Library refuse a space read
 *   more widely; a filed copy carries no such word, and the file route refuses it while documents live here.)
 * - **Bytes by reference.** Library fetches the version from `/api/files/<version>`, which already serves it
 *   only what may leave (`app/api/files/[objectId]/route.ts`).
 */

const LIBRARY_FILE_JOB = "library.file" as const;

/** Whether new versions are filed now: every switch above, read in one place. */
async function filesDocuments(dbx: DbOrTx): Promise<boolean> {
  if (!features.module("documents") || libraryPairIssue()) return false;
  const s = await clientDocumentSettings(dbx);
  return s.clientDocumentsIn === "fennec" && s.fileDocumentsInLibrary;
}

/** Queue one version's filing, in the transaction that wrote it. A confidential or flagged one is not queued. */
export async function enqueueDocumentFiling(
  tx: DbOrTx,
  version: { documentId: string; versionId: string; confidential: boolean; protected: boolean },
): Promise<void> {
  if (version.confidential || version.protected || !(await filesDocuments(tx))) return;
  await enqueueJob(tx, LIBRARY_FILE_JOB, { documentId: version.documentId, versionId: version.versionId }, { idempotencyKey: `${LIBRARY_FILE_JOB}:${version.versionId}` });
}

/** The worker's half: one version, as it is now. Throws to be tried again; a refusal is final. */
export async function fileDocumentVersion(payload: Record<string, unknown>, dbx: DbOrTx, fetchImpl?: typeof fetch): Promise<string> {
  const orgId = libraryOrgId();
  const { LIBRARY_ORIGIN, LIBRARY_FENNEC_SECRET } = env();
  if (!orgId || !LIBRARY_ORIGIN || !LIBRARY_FENNEC_SECRET || !(await filesDocuments(dbx))) return "skipped: filing is off";
  const [row] = await dbx
    .select({
      documentId: documents.id,
      companyId: documents.companyId,
      dealId: documents.dealId,
      title: documents.title,
      confidential: documents.confidential,
      status: documents.status,
      libraryPageId: documents.libraryPageId,
      versionId: documentVersions.id,
      version: documentVersions.version,
      contentType: documentVersions.contentType,
      fileName: documentVersions.fileName,
      storeKey: documentVersions.storeKey,
      sizeBytes: documentVersions.sizeBytes,
      sha256: documentVersions.sha256,
      text: documentVersions.text,
      note: documentVersions.note,
      credentialFindings: documentVersions.credentialFindings,
      createdAt: documentVersions.createdAt,
      authorEmail: users.email,
      authorName: users.name,
    })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .leftJoin(users, eq(users.id, documentVersions.createdBy))
    .where(eq(documentVersions.id, String(payload.versionId ?? "")))
    .limit(1);
  if (!row || row.documentId !== String(payload.documentId ?? "")) return "skipped: the version is gone";
  // Made confidential or retired since, or moved into Library, which then holds it already.
  if (row.confidential || row.credentialFindings?.length || row.status === "retired" || row.libraryPageId) return "skipped: it may not be filed";
  const [company] = await dbx.select({ id: companies.id, name: companies.name }).from(companies).where(eq(companies.id, row.companyId)).limit(1);
  if (!company) return "skipped: its company is gone";

  const origin = env().APP_ORIGIN.replace(/\/+$/, "");
  // A text-only version is served as its stored text, so that is what its hash and size are of.
  const text = row.storeKey ? null : Buffer.from(row.text, "utf8");
  const page = row.dealId ? `/deals/${encodeURIComponent(row.dealId)}` : `/companies/${encodeURIComponent(company.id)}`;
  const author = row.authorEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.authorEmail) ? { email: row.authorEmail, name: row.authorName } : null;
  const filing = buildLibraryFiling({
    source: "fennec",
    orgId,
    document: {
      id: row.documentId,
      version: row.version,
      title: row.title.slice(0, 200),
      kind: "document",
      url: `${origin}${page}#documents`,
      createdAt: row.createdAt.toISOString(),
      note: row.note?.slice(0, 2000) ?? null,
    },
    visibility: "org",
    client: { id: company.id, name: company.name.slice(0, 200) },
    file: {
      orgId,
      app: "fennec",
      objectId: row.versionId,
      filename: versionFileName(row.title, row).slice(0, 300),
      contentType: row.contentType,
      bytes: text ? text.byteLength : row.sizeBytes,
      sha256: text ? createHash("sha256").update(text).digest("hex") : row.sha256,
      href: `${origin}${fennecDocumentFilePath(row.versionId)}`,
    },
    createdBy: author,
    people: [],
  });
  const answer = await fileToLibrary({ filing, origin: LIBRARY_ORIGIN, secret: LIBRARY_FENNEC_SECRET, fetchImpl });
  if (answer.status === "retry") throw new Error(`Vulpes has not taken it yet (${answer.reason})`);
  return answer.status === "filed" ? `filed: ${answer.pageId} v${answer.version}` : `refused: ${answer.code}`;
}
