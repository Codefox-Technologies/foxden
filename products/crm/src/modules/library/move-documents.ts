import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import {
  buildFennecDocumentMove,
  fennecDocumentFilePath,
  LIBRARY_MOVE_RETRYABLE,
  type FennecMovedVersion,
  type FennecPerson,
  type LibraryMoveRefusal,
} from "@codefox/shared/contracts/library-fennec.ts";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { companies, documentVersions, documents, jobOutbox, users } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { versionFileName } from "@/modules/client-record/documents";
import { RecordError } from "@/modules/client-record/errors";
import { enqueueJob } from "@/modules/jobs/service";
import { clientDocumentSettings, getSettings } from "@/modules/settings/registry";
import { libraryOrgId, libraryPairIssue } from "./pair";
import { sendDocumentMove } from "./send";

/**
 * Moving the existing documents into Library (phase 2): an admin's action, on Settings and as `move_documents_to_library`.
 *
 * - **What moves:** every document that is not retired, has versions, and
 *   none of whose versions the arrival scan found a credential in. A flagged
 *   one stays here, on the client record beside the space link, since only an
 *   admin may take its file away; so does a retired one, since Library has no
 *   retired state and it would read as current there.
 * - **A confidential one moves too** (phase 2, item 2, until then
 *   it stayed here), marked confidential, with who opens it here (`visibleTo`,
 *   the `confidential_documents_visible_to` setting): Library takes one shown
 *   to admins only into no client space read more widely, and refuses it
 *   `space_too_wide` until a manager narrows the space.
 * - **A refusal a person lifts in Library** (`LIBRARY_MOVE_RETRYABLE`: a space
 *   too wide, or none to move into) is tried again by the next run; every other
 *   refusal is final for its document.
 * - **One job per document**, so a run that fails partway resumes: each job is
 *   retried by the outbox, a moved document is never queued again, and one
 *   waiting is not queued twice. Running the action again reports progress.
 * - **The job sends the document as it is when it runs** (`deliverDocumentMove`):
 *   every version oldest first, each a reference to its file on this origin,
 *   which Library fetches from `/api/files/<version>` and checks by hash. Its
 *   answer is recorded on the document: the page it is now, or the refusal
 *   that stops it (a version whose bytes no longer match, say).
 */

const DOCUMENT_MOVE_JOB = "library.document_move" as const;

const WAITING = ["pending", "running", "failed"] as const;

interface MoveReport {
  /** Queued by this run. */
  queued: number;
  /** Queued before and not finished yet. */
  waiting: number;
  moved: number;
  refused: number;
  /** What stays here, and why. */
  keptInFennec: { retired: number; credentialFound: number };
  /** The refusals, each with its document, at most 20. */
  refusals: Array<{ documentId: string; title: string; code: string; message: string }>;
}

/** A version the arrival scan found something shaped like a credential in. */
const flaggedVersion = sql`EXISTS (SELECT 1 FROM document_versions v WHERE v.document_id = ${documents.id} AND jsonb_array_length(COALESCE(v.credential_findings, '[]'::jsonb)) > 0)`;

/** The documents this instance waits on Library for. */
async function waitingDocuments(dbx: DbOrTx): Promise<Set<string>> {
  const rows = await dbx
    .select({ documentId: sql<string>`${jobOutbox.payload}->>'documentId'` })
    .from(jobOutbox)
    .where(and(eq(jobOutbox.kind, DOCUMENT_MOVE_JOB), inArray(jobOutbox.status, [...WAITING])));
  return new Set(rows.map((r) => r.documentId));
}

/** Queue every document that may move and has not, and say where the move stands. Admins only. */
export async function moveDocumentsToLibrary(dbx: DbOrTx, actor: { userId: string; role: string }): Promise<MoveReport> {
  if (actor.role !== "admin") throw new RecordError("Only a manager moves the documents to Vulpes.");
  const issue = libraryPairIssue();
  if (issue) throw new RecordError(issue);
  const { clientDocumentsIn } = await clientDocumentSettings(dbx);
  if (clientDocumentsIn !== "library") {
    throw new RecordError("Client documents are kept in Fennec (the client_documents_in setting): set it to library first, then move them.");
  }
  const kept = await dbx
    .select({
      retired: sql<number>`count(*) FILTER (WHERE ${documents.status} = 'retired')::int`,
      credentialFound: sql<number>`count(*) FILTER (WHERE ${documents.status} <> 'retired' AND ${flaggedVersion})::int`,
      moved: sql<number>`count(*) FILTER (WHERE ${documents.libraryPageId} IS NOT NULL)::int`,
      refused: sql<number>`count(*) FILTER (WHERE ${documents.libraryRefusalCode} IS NOT NULL)::int`,
    })
    .from(documents);
  const candidates = await dbx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        ne(documents.status, "retired"),
        sql`${documents.versionCount} > 0`,
        isNull(documents.libraryPageId),
        or(isNull(documents.libraryRefusalCode), inArray(documents.libraryRefusalCode, [...LIBRARY_MOVE_RETRYABLE])),
        sql`NOT ${flaggedVersion}`,
      ),
    )
    .orderBy(asc(documents.createdAt), asc(documents.id));
  const waiting = await waitingDocuments(dbx);
  let queued = 0;
  for (const { id } of candidates) {
    if (waiting.has(id)) continue;
    await enqueueJob(dbx, DOCUMENT_MOVE_JOB, { documentId: id, movedBy: actor.userId });
    queued++;
  }
  const refusals = await dbx
    .select({ documentId: documents.id, title: documents.title, code: documents.libraryRefusalCode, message: documents.libraryRefusal })
    .from(documents)
    .where(sql`${documents.libraryRefusalCode} IS NOT NULL`)
    .orderBy(asc(documents.title))
    .limit(20);
  const counts = kept[0]!;
  return {
    queued,
    waiting: candidates.filter((c) => waiting.has(c.id)).length,
    moved: counts.moved,
    refused: counts.refused,
    keptInFennec: { retired: counts.retired, credentialFound: counts.credentialFound },
    refusals: refusals.map((r) => ({ documentId: r.documentId, title: r.title, code: r.code ?? "", message: r.message ?? "" })),
  };
}

/** A person as Library credits them: an address only when it is one. */
function personOf(row: { email: string | null; name: string | null } | undefined): FennecPerson | null {
  if (!row || (!row.email && !row.name)) return null;
  const email = row.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email) ? row.email.slice(0, 320) : null;
  return { email, name: row.name?.slice(0, 200) ?? null };
}

/**
 * The worker's half: one document, sent as it is now, and Library's answer
 * recorded. Skipped when it may no longer move (retired since, moved, refused
 * for good, or documents back in Fennec). Throws to be tried again.
 */
export async function deliverDocumentMove(payload: Record<string, unknown>, dbx: DbOrTx, fetchImpl: typeof fetch = fetch): Promise<string> {
  const documentId = String(payload.documentId ?? "");
  const { clientDocumentsIn } = await clientDocumentSettings(dbx);
  if (clientDocumentsIn !== "library") return "skipped: client documents are kept in Fennec now";
  const orgId = libraryOrgId();
  if (!orgId) throw new Error("This Fennec has no sign-in domain, so it has no organisation to name to Vulpes");
  const [doc] = await dbx.select().from(documents).where(eq(documents.id, documentId)).limit(1);
  if (!doc) return "skipped: the document is gone";
  // A refusal a person lifts in Library is sent again; any other stands.
  const refusedForGood = doc.libraryRefusalCode !== null && !LIBRARY_MOVE_RETRYABLE.includes(doc.libraryRefusalCode as LibraryMoveRefusal);
  if (doc.status === "retired" || doc.libraryPageId || refusedForGood) return "skipped: it may not move, or has";
  const [company] = await dbx.select({ id: companies.id, name: companies.name }).from(companies).where(eq(companies.id, doc.companyId)).limit(1);
  if (!company) return "skipped: its company is gone";
  const rows = await dbx
    .select({
      id: documentVersions.id,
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
    .leftJoin(users, eq(users.id, documentVersions.createdBy))
    .where(eq(documentVersions.documentId, doc.id))
    .orderBy(asc(documentVersions.version));
  if (rows.length === 0) return "skipped: it has no versions";
  if (rows.some((r) => r.credentialFindings?.length)) return "skipped: a version holds what looks like a credential";

  const origin = env().APP_ORIGIN.replace(/\/+$/, "");
  const versions: FennecMovedVersion[] = rows.map((r) => {
    // A text-only version is served as its stored text, so that is what its hash and size are of.
    const text = r.storeKey ? null : Buffer.from(r.text, "utf8");
    return {
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      author: personOf({ email: r.authorEmail, name: r.authorName }),
      note: r.note,
      file: {
        orgId,
        app: "fennec",
        objectId: r.id,
        filename: versionFileName(doc.title, r).slice(0, 300),
        contentType: r.contentType,
        bytes: text ? text.byteLength : r.sizeBytes,
        sha256: text ? createHash("sha256").update(text).digest("hex") : r.sha256,
        href: `${origin}${fennecDocumentFilePath(r.id)}`,
      },
    };
  });
  // Who opens it here, as it is now: every member, or admins only for a confidential one.
  const { confidentialDocumentsVisibleTo } = await getSettings(dbx);
  const [mover] = payload.movedBy
    ? await dbx.select({ email: users.email, name: users.name }).from(users).where(eq(users.id, String(payload.movedBy))).limit(1)
    : [];
  const move = buildFennecDocumentMove({
    orgId,
    id: `document.move:${doc.id}`,
    company,
    document: {
      id: doc.id,
      title: doc.title,
      kind: doc.kind,
      audience: doc.audience,
      confidential: doc.confidential,
      visibleTo: doc.confidential ? confidentialDocumentsVisibleTo : "everyone",
      dealId: doc.dealId,
      createdAt: doc.createdAt.toISOString(),
    },
    versions,
    movedBy: personOf(mover),
  });

  const answer = await sendDocumentMove(move, fetchImpl);
  const actorUserId = payload.movedBy ? String(payload.movedBy) : null;
  if (answer.status === "moved") {
    // Only a page on Library's own origin is ever drawn as the document's link.
    const libraryOrigin = env().LIBRARY_ORIGIN;
    if (!libraryOrigin || new URL(answer.url).origin !== new URL(libraryOrigin).origin) throw new Error("Vulpes answered with a page on another origin");
    await dbx.transaction(async (tx) => {
      await tx
        .update(documents)
        .set({ libraryPageId: answer.pageId, libraryPageUrl: answer.url, libraryMovedAt: new Date(), libraryRefusalCode: null, libraryRefusal: null })
        .where(eq(documents.id, doc.id));
      await writeAudit(tx, { actorUserId, action: "document.moved_to_library", entityType: "document", entityId: doc.id, after: { pageId: answer.pageId, url: answer.url, versions: answer.versions } });
    });
    return `moved: ${answer.versions} versions`;
  }
  await dbx.transaction(async (tx) => {
    await tx.update(documents).set({ libraryRefusalCode: answer.code, libraryRefusal: answer.message }).where(eq(documents.id, doc.id));
    await writeAudit(tx, { actorUserId, action: "document.library_refused", entityType: "document", entityId: doc.id, after: { code: answer.code, message: answer.message } });
  });
  return `refused: ${answer.code}`;
}
