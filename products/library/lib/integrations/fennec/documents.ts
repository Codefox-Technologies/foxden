/**
 * Fennec's documents, moved in (design §14: "switching offers to move the existing documents in with
 * their versions"). Fennec sends one document and every version of it as a `fennec.document.move`
 * (`@codefox/shared/contracts/library-fennec.ts`); Library answers in the same request, so it sends
 * nothing back to Fennec afterwards (lib/outbox/handlers/fennec.ts stays empty until deal rooms).
 *
 * - **Bytes first, through `fetchFile` only**: pinned to Fennec's origin, signed with the pair's secret,
 *   checked against each version's SHA-256, and stored (`storeBlob`, unreferenced) before any row. A
 *   version that cannot be fetched just now answers 502 and nothing is written, so Fennec tries the
 *   whole document again later; a version whose bytes are wrong refuses the document for good.
 * - **Then one transaction**: the company's client space (linked, adopted or made, as its `created`
 *   event would), a file page at the top of it (`import_key = fennec:<document id>`, the document's
 *   deal, kind and audience in `client_meta`, its time Fennec's), one version per Fennec version in the
 *   same order on the `import` channel, each with its own time, file name and note, credited to the
 *   member with its author's address or marked as imported under their name, and the ledger row
 *   (`fennec_documents`).
 * - **Asked again, answered again**: a document in the ledger gets its page back and nothing is written,
 *   so a rerun of Fennec's move, or a retry after a lost answer, moves nothing twice.
 * - **A confidential document never reaches more readers than in Fennec** (phase 2, item 2). Its
 *   page is marked confidential (0059), so no room takes it. Library restricts a space, not a page, and a
 *   confidential page is read like any other there, by people and agents alike; so one Fennec shows its admins
 *   only (`visibleTo`) goes only into a client space that nobody but this Vulpes' admins reads: not on the `org`
 *   rung, and with no member who is not an admin (an agent identity never is). Any other is refused
 *   `space_too_wide`, saying who else reads it, and Fennec moves it again on its next run, once a manager has
 *   narrowed the space. The bytes fetched before that are left unreferenced for the sweeper, as for every
 *   refusal made in the transaction.
 */
import { fetchFile, type FetchFileResult } from "@codefox/shared/contracts/files.ts";
import { libraryMoveAnswerSchema, type FennecDocumentMove, type LibraryFennecError, type LibraryMoveAnswer, type LibraryMoveRefusal } from "@codefox/shared/contracts/library-fennec.ts";
import { effectiveVisibility } from "@codefox/shared/access";
import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { env, fennecPeer } from "@/lib/config/env";
import type { Db, Tx } from "@/lib/db/client";
import { audit, fennecDocuments, pages, spaceMembers, spaces, users, type ClientMeta } from "@/lib/db/schema";
import { withPageLock } from "@/lib/doc/log";
import { holdBlob, storeBlob, type StoredBlob } from "@/lib/files/blobs";
import { blobStore, StoreRefusal, type BlobStore } from "@/lib/files/store";
import { maxFileBytes, safeFileName } from "@/lib/files/upload";
import { newId } from "@/lib/ids";
import { insertPage } from "@/lib/pages/write";
import { classificationOf } from "@/lib/pages/classification";
import { insertVersion } from "@/lib/write/versions";
import { markUntrusted } from "@/lib/write/untrusted";
import { ensureClientSpace } from "./client-spaces";

export interface MoveDeps {
  /** Fennec, as `fetchFile` reaches it; the network's fetch unless a test stands one in. */
  fetchImpl?: typeof fetch;
  store?: BlobStore;
}

export type MoveResult = { ok: true; answer: LibraryMoveAnswer } | { ok: false; status: 400 | 502 | 503; error: LibraryFennecError };

const pageUrl = (pageId: string) => new URL(`/p/${pageId}`, env().BASE_URL).toString();

const moved = (pageId: string, versions: number): MoveResult => ({ ok: true, answer: libraryMoveAnswerSchema.parse({ status: "moved", pageId, url: pageUrl(pageId), versions }) });

const refused = (code: LibraryMoveRefusal, message: string): MoveResult => ({ ok: true, answer: libraryMoveAnswerSchema.parse({ status: "refused", code, message }) });

const REFUSAL_WORDS: Record<Exclude<LibraryMoveRefusal, "space_too_wide">, string> = {
  hash_mismatch: "A version's file is not the file Fennec described (its SHA-256 does not match), so nothing of this document was moved.",
  too_large: "A version's file is larger than Vulpes takes for one file, so nothing of this document was moved.",
  not_found: "Fennec no longer has one of this document's files, so nothing of it was moved.",
  not_exportable: "Fennec would not hand over one of this document's files, so nothing of it was moved.",
  space_unavailable: "The company this document belongs to has ended in Fennec, so it has no space to move into.",
};

/** `space_unavailable` when no space type here is linked to Fennec companies (0043): said so the admin can link one. */
export const NO_LINKED_TYPE =
  "No space type in this Vulpes is linked to Fennec companies, so the document has no space to move into. A manager links one under Settings, Space types, then moves it again.";

/** `space_unavailable` when two spaces of that type are named like the company (lib/integrations/fennec/client-spaces.ts). */
export const TWO_SPACES_MATCH =
  "More than one space in this Vulpes is named like this company, so it was not guessed which is the company's. A manager links the right one to it in that space's settings (Settings, Fennec lists them), then moves the document again.";

/** `space_unavailable` when the company's client space is archived or deleted (0094). */
export const CLOSED_SPACE =
  "This company's client space in this Vulpes is archived or deleted, so nothing is filed into it. A manager of the space restores it, then moves the document again.";

/** `space_too_wide`: who reads the space beyond its admins (`readBeyondAdmins`), and what lifts it. */
export const tooWide = (who: string) =>
  `This document is confidential and Fennec shows it to its managers only, but its client space here is read by ${who}. ` +
  "A manager of the space narrows it to managers, with only managers added to it, then a manager moves the documents again.";

/**
 * Who reads the space besides this Vulpes' admins, in words, or null when nobody does. On the `org` rung every
 * member reads it; on `admins` or `private` its members do, and an agent identity is never an admin. A type never
 * grants reading (lib/spaces/types.ts), so the rung and the members are all of it.
 */
export async function readBeyondAdmins(tx: Tx, spaceId: string): Promise<string | null> {
  const [space] = await tx.select({ visibility: spaces.visibility }).from(spaces).where(eq(spaces.id, spaceId));
  if (effectiveVisibility(space?.visibility, "private") === "org") return "every member";
  const others = await tx
    .select({ name: users.name })
    .from(spaceMembers)
    .innerJoin(users, eq(users.id, spaceMembers.userId))
    .where(and(eq(spaceMembers.spaceId, spaceId), isNull(users.deactivatedAt), or(ne(users.kind, "person"), ne(users.role, "admin"))))
    .orderBy(asc(users.name));
  if (!others.length) return null;
  const named = others.slice(0, 3).map((u) => u.name.slice(0, 60)).join(", ");
  return `${named}${others.length > 3 ? ` and ${others.length - 3} more` : ""}, not ${others.length === 1 ? "a manager" : "managers"}`;
}

/** What a failed fetch means for the move: a refusal for good, a request that was wrong, or a try again later. */
function afterFetch(code: Exclude<FetchFileResult, { ok: true }>["code"]): MoveResult {
  switch (code) {
    case "hash_mismatch":
    case "too_large":
    case "not_found":
    case "not_exportable":
      return refused(code, REFUSAL_WORDS[code]);
    case "origin_mismatch":
      return { ok: false, status: 400, error: "invalid_body" };
    default:
      return { ok: false, status: 502, error: "fetch_failed" };
  }
}

export const once = (bytes: Uint8Array): AsyncIterable<Uint8Array> => ({
  async *[Symbol.asyncIterator]() {
    yield bytes;
  },
});

/** The page a document already became, from the ledger. */
async function ledgered(db: Db | Tx, organisationId: string, documentId: string) {
  const [row] = await db
    .select({ pageId: fennecDocuments.pageId, versions: fennecDocuments.versions })
    .from(fennecDocuments)
    .where(and(eq(fennecDocuments.organisationId, organisationId), eq(fennecDocuments.documentId, documentId)));
  return row ?? null;
}

/** Active people here by address (lower case), for crediting versions and the move. */
export async function peopleByEmail(db: Db, organisationId: string, emails: Array<string | null | undefined>): Promise<Map<string, string>> {
  const wanted = [...new Set(emails.filter((e): e is string => !!e).map((e) => e.trim().toLowerCase()))];
  if (!wanted.length) return new Map();
  const rows = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(and(eq(users.organisationId, organisationId), eq(users.kind, "person"), isNull(users.deactivatedAt), inArray(users.email, wanted)));
  return new Map(rows.map((r) => [r.email, r.id]));
}

export const notAfterNow = (iso: string) => {
  const at = new Date(iso);
  return at.getTime() > Date.now() ? new Date() : at;
};

/** One document moved in, or refused, or put off: see the header. */
export async function receiveDocumentMove(db: Db, move: FennecDocumentMove, d: MoveDeps = {}): Promise<MoveResult> {
  const peer = fennecPeer();
  if (!peer) return { ok: false, status: 503, error: "not_configured" };
  const org = move.orgId;
  const doc = move.document;

  const known = await ledgered(db, org, doc.id);
  if (known) return moved(known.pageId, known.versions);

  // Every reference is Fennec's, for this organisation; anything else is a request built wrong.
  if (move.versions.some((v) => v.file.app !== "fennec" || v.file.orgId !== org)) return { ok: false, status: 400, error: "invalid_body" };
  if (move.versions.some((v) => v.file.bytes > maxFileBytes())) return refused("too_large", REFUSAL_WORDS.too_large);

  const store = d.store ?? blobStore();
  const blobs: StoredBlob[] = [];
  for (const v of move.versions) {
    const got = await fetchFile({ ref: v.file, app: "library", secret: peer.secret, origin: peer.origin, requestedBy: move.movedBy?.email ?? null, fetchImpl: d.fetchImpl });
    if (!got.ok) return afterFetch(got.code);
    try {
      blobs.push(await storeBlob(db, store, once(got.bytes), { maxBytes: maxFileBytes(), expectHash: v.file.sha256 }));
    } catch (e) {
      if (!(e instanceof StoreRefusal)) throw e;
      // An empty file is one Library keeps no page version of.
      if (e.reason === "empty") return refused("not_exportable", "One of this document's versions is an empty file, which Vulpes does not keep, so nothing of it was moved.");
      return refused(e.reason === "hash-mismatch" ? "hash_mismatch" : "too_large", REFUSAL_WORDS[e.reason === "hash-mismatch" ? "hash_mismatch" : "too_large"]);
    }
  }

  const people = await peopleByEmail(db, org, [move.movedBy?.email, ...move.versions.map((v) => v.author?.email)]);
  const by = (email: string | null | undefined) => (email ? (people.get(email.trim().toLowerCase()) ?? null) : null);
  const movedBy = by(move.movedBy?.email);
  const meta: ClientMeta = { fennecDealId: doc.dealId, kind: doc.kind, audience: doc.audience, confidential: doc.confidential };
  // Who opens it in Fennec; a sender that does not say keeps a confidential one to admins.
  const adminsOnly = doc.visibleTo === "admins" || (doc.confidential && doc.visibleTo === undefined);

  return db.transaction(async (tx): Promise<MoveResult> => {
    // Two moves of one document at once (a retry beside the first): the second finds the first's page.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`fennec:document:${org}:${doc.id}`}))`);
    const raced = await ledgered(tx, org, doc.id);
    if (raced) return moved(raced.pageId, raced.versions);

    const space = await ensureClientSpace(tx, org, move.company, new Date(move.emittedAt));
    if (!space.spaceId) return refused("space_unavailable", space.unlinked ? NO_LINKED_TYPE : space.ambiguous ? TWO_SPACES_MATCH : REFUSAL_WORDS.space_unavailable);
    // 0094: nothing is filed into a client space while it is archived or deleted; moved again after a restore, it lands.
    const [closed] = await tx.select({ archivedAt: spaces.archivedAt, deletedAt: spaces.deletedAt }).from(spaces).where(eq(spaces.id, space.spaceId));
    if (closed?.archivedAt || closed?.deletedAt) return refused("space_unavailable", CLOSED_SPACE);
    if (adminsOnly) {
      const wider = await readBeyondAdmins(tx, space.spaceId);
      if (wider) return refused("space_too_wide", tooWide(wider));
    }

    const pageId = await insertPage(tx, { organisationId: org, spaceId: space.spaceId, parentId: null, title: doc.title, kind: "file" });
    await tx.update(pages).set({ importKey: `fennec:${doc.id}`, clientMeta: meta, ...classificationOf(meta), createdAt: notAfterNow(doc.createdAt) }).where(eq(pages.id, pageId));
    await withPageLock(tx, pageId, async (ptx) => {
      for (const [i, v] of move.versions.entries()) {
        const blob = blobs[i]!;
        await holdBlob(ptx, store, blob);
        const author = by(v.author?.email);
        const made = await insertVersion(ptx, {
          organisationId: org,
          pageId,
          file: { hash: blob.hash, name: safeFileName(v.file.filename) },
          // Credited to its author where they are a member here; otherwise shown under their name, marked as imported.
          authorIds: author ? [author] : [],
          imported: { by: movedBy, author: author ? null : (v.author?.name?.trim() || v.author?.email || "Fennec").slice(0, 200) },
          channel: "import",
          note: v.note,
          kept: { createdAt: notAfterNow(v.createdAt) },
        });
        // A client's document from Fennec: its text is data to an agent (lib/write/untrusted.ts).
        await markUntrusted(ptx, { organisationId: org, versionId: made.id }, "document");
      }
    });
    await tx.insert(fennecDocuments).values({ organisationId: org, documentId: doc.id, pageId, versions: move.versions.length, movedBy });
    await tx.insert(audit).values({
      id: newId("aud"),
      organisationId: org,
      actorId: movedBy,
      action: "fennec.document_moved",
      subjectKind: "page",
      subjectId: pageId,
      detail: { documentId: doc.id, companyId: move.company.id, versions: move.versions.length, space: space.outcome },
    });
    return moved(pageId, move.versions.length);
  });
}
