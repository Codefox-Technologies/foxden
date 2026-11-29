/**
 * The suite's documents, filed here: what `/api/suite/documents` does
 * with a `suite.document.filed` once the route has checked its signature under the source's own pair secret.
 * Parsed with the shared contract (`libraryFilingSchema`, never a schema of Library's own).
 *
 * - **Asked again, answered again.** A version in the ledger (`suite_filings`), or one a Fennec move already
 *   brought (`fennec_documents`), gets its page back and nothing is written.
 * - **Bytes first, through `fetchFile` only**: pinned to the source's origin, signed with the pair's secret,
 *   checked against the SHA-256 the filing named, and stored before any row. A file that cannot be fetched just
 *   now answers 502 and nothing is written, so the source's outbox tries again; a file that is not what the
 *   filing described refuses that version for good.
 * - **Then one transaction**: the page for (source, document), found by `import_key` `<source>:<id>` or made,
 *   and its next version on the `import` channel, credited to the member with its author's address or marked
 *   as filed under their name, with a note that links back to the record in the source; then the ledger row.
 * - **A closed space takes nothing** (0094). Where the page a version belongs on sits in an archived or deleted space
 *   (its client's space, or wherever people have moved the page), the version is refused `space_unavailable`, final
 *   for that version as every refusal is, and nothing is written.
 * - **Where it lands, never wider than the source.** An `org` document with a client goes to that client's
 *   space (made or linked as a Fennec company event would); everything else goes to the product's own space,
 *   readable by admins, into the folder its kind names ("Signed documents"). The first filing makes both. The
 *   product's space is a shared space of the type that answers to `team` (Team spaces, 0043), else the first type.
 */
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import { fetchFile, type FetchFileResult } from "@codefox/shared/contracts/files.ts";
import {
  filingFolder,
  libraryFilingAnswerSchema,
  libraryFilingSchema,
  type FilingSource,
  type LibraryFiling,
  type LibraryFilingAnswer,
  type LibraryFilingError,
  type LibraryFilingRefusal,
} from "@codefox/shared/contracts/library-filing.ts";
import { violatedConstraint } from "@codefox/shared/http/action.ts";
import { and, eq, sql } from "drizzle-orm";
import { env, filingPeer } from "@/lib/config/env";
import type { Db, Tx } from "@/lib/db/client";
import { audit, fennecDocuments, organisations, pages, spaceMembers, spaces, suiteFilings } from "@/lib/db/schema";
import { withPageLock } from "@/lib/doc/log";
import { holdBlob, storeBlob, type StoredBlob } from "@/lib/files/blobs";
import { blobStore, StoreRefusal, type BlobStore } from "@/lib/files/store";
import { maxFileBytes, safeFileName } from "@/lib/files/upload";
import { newId } from "@/lib/ids";
import { insertPage } from "@/lib/pages/write";
import { slugify, uniqueSlug } from "@/lib/spaces/slug";
import { listSpaceTypes, spaceTypeBy } from "@/lib/spaces/types";
import { MAX_SPACE_NAME } from "@/lib/spaces/write";
import { SpaceClosedError } from "@/lib/write/access";
import { insertVersion } from "@/lib/write/versions";
import { markUntrusted } from "@/lib/write/untrusted";
import { defaultManager, ensureClientSpace, NoManagerError } from "../fennec/client-spaces";
import { notAfterNow, once, peopleByEmail } from "../fennec/documents";

export interface FilingDeps {
  /** The source, as `fetchFile` reaches it; the network's fetch unless a test stands one in. */
  fetchImpl?: typeof fetch;
  store?: BlobStore;
}

export type FilingOutcome = { ok: true; answer: LibraryFilingAnswer } | { ok: false; status: 400 | 403 | 502 | 503; error: LibraryFilingError };

const pageUrl = (pageId: string) => new URL(`/p/${pageId}`, env().BASE_URL).toString();

const filed = (pageId: string, version: number): FilingOutcome => ({ ok: true, answer: libraryFilingAnswerSchema.parse({ status: "filed", pageId, url: pageUrl(pageId), version }) });

const WORDS: Record<LibraryFilingRefusal, string> = {
  hash_mismatch: "The file is not the one the product described (its SHA-256 does not match), so this version was not filed.",
  too_large: "The file is larger than Vulpes takes for one file, so this version was not filed.",
  not_found: "The product no longer has this file, so this version was not filed.",
  not_exportable: "The product would not hand this file over, so this version was not filed.",
  empty: "The file is empty, which Vulpes does not keep, so this version was not filed.",
  space_unavailable: "The space this document belongs in is archived or deleted in Vulpes, so nothing is filed into it. A manager of the space restores it, and the document's next version is filed as usual.",
};

const refused = (code: LibraryFilingRefusal): FilingOutcome => ({ ok: true, answer: libraryFilingAnswerSchema.parse({ status: "refused", code, message: WORDS[code] }) });

function afterFetch(code: Exclude<FetchFileResult, { ok: true }>["code"]): FilingOutcome {
  switch (code) {
    case "hash_mismatch":
    case "too_large":
    case "not_found":
    case "not_exportable":
      return refused(code);
    case "origin_mismatch":
      return { ok: false, status: 400, error: "invalid_body" };
    default:
      return { ok: false, status: 502, error: "fetch_failed" };
  }
}

/** The product's name as the suite writes it ("Corsac"). */
const productName = (source: FilingSource) => SUITE_APPS.find((a) => a.id === source)?.name ?? source;

/** A version already here: filed before, or brought by a Fennec move. */
async function alreadyFiled(db: Db | Tx, f: LibraryFiling): Promise<{ pageId: string } | null> {
  const [row] = await db
    .select({ pageId: suiteFilings.pageId })
    .from(suiteFilings)
    .where(and(eq(suiteFilings.organisationId, f.orgId), eq(suiteFilings.source, f.source), eq(suiteFilings.documentId, f.document.id), eq(suiteFilings.version, f.document.version)));
  if (row) return row;
  if (f.source !== "fennec") return null;
  const [moved] = await db
    .select({ pageId: fennecDocuments.pageId, versions: fennecDocuments.versions })
    .from(fennecDocuments)
    .where(and(eq(fennecDocuments.organisationId, f.orgId), eq(fennecDocuments.documentId, f.document.id)));
  return moved && moved.versions >= f.document.version ? { pageId: moved.pageId } : null;
}

/** The product's own space, linked or made: a Team spaces space readable by admins, managed by the default manager. */
async function productSpace(tx: Tx, organisationId: string, source: FilingSource): Promise<string> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`suite:space:${organisationId}:${source}`}))`);
  const [linked] = await tx.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, organisationId), eq(spaces.suiteApp, source)));
  if (linked) return linked.id;
  const manager = await defaultManager(tx, organisationId);
  if (!manager) throw new NoManagerError();
  const type = (await spaceTypeBy(tx, organisationId, { legacyKind: "team" })) ?? (await listSpaceTypes(tx, organisationId))[0];
  if (!type) throw new Error("This organisation has no space types, so a product's documents have no space to go to.");
  const name = productName(source).slice(0, MAX_SPACE_NAME);
  const id = newId("spc");
  try {
    await tx.transaction(async (sp) => {
      await sp.insert(spaces).values({ id, organisationId, kind: "shared", typeId: type.id, slug: await uniqueSlug(sp, organisationId, `${slugify(name)}-documents`), name, visibility: "admins", createdBy: null, createdChannel: "suite", suiteApp: source });
      await sp.insert(spaceMembers).values({ organisationId, spaceId: id, userId: manager.id, spaceRight: "manage" });
    });
  } catch (err) {
    if (violatedConstraint(err) !== "spaces_suite_app_idx") throw err;
    const [raced] = await tx.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, organisationId), eq(spaces.suiteApp, source)));
    return raced!.id;
  }
  await tx.insert(audit).values({ id: newId("aud"), organisationId, actorId: null, action: "suite.space_created", subjectKind: "space", subjectId: id, detail: { source, managerId: manager.id } });
  return id;
}

/** The kind's folder in the product's space, found by its import key wherever its managers moved it, or made. */
async function kindFolder(tx: Tx, organisationId: string, spaceId: string, f: LibraryFiling): Promise<string> {
  const importKey = `${f.source}:dir:${f.document.kind}`;
  const [found] = await tx.select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, organisationId), eq(pages.importKey, importKey)));
  if (found) return found.id;
  const id = await insertPage(tx, { organisationId, spaceId, parentId: null, title: filingFolder(f.source, f.document.kind)!, kind: "doc", madeAsFolder: true });
  await tx.update(pages).set({ importKey }).where(eq(pages.id, id));
  return id;
}

/** Where a new page for this filing goes: its client's space, else its product's space and kind folder. */
async function placeFor(tx: Tx, f: LibraryFiling): Promise<{ spaceId: string; parentId: string | null }> {
  if (f.visibility === "org" && f.client) {
    const client = await ensureClientSpace(tx, f.orgId, f.client, new Date(f.emittedAt));
    if (client.spaceId) return { spaceId: client.spaceId, parentId: null };
  }
  const spaceId = await productSpace(tx, f.orgId, f.source);
  return { spaceId, parentId: await kindFolder(tx, f.orgId, spaceId, f) };
}

/** One version filed, or refused, or put off: see the header. */
export async function receiveFiling(db: Db, body: unknown, d: FilingDeps = {}): Promise<FilingOutcome> {
  const parsed = libraryFilingSchema.safeParse(body);
  if (!parsed.success) return { ok: false, status: 400, error: "invalid_body" };
  const f = parsed.data;
  const peer = filingPeer(f.source);
  if (!peer) return { ok: false, status: 503, error: "not_configured" };
  const [org] = await db.select({ id: organisations.id }).from(organisations).where(eq(organisations.id, f.orgId));
  if (!org) return { ok: false, status: 403, error: "unknown_org" };

  const known = await alreadyFiled(db, f);
  if (known) return filed(known.pageId, f.document.version);
  if (f.file.bytes > maxFileBytes()) return refused("too_large");

  const store = d.store ?? blobStore();
  const got = await fetchFile({ ref: f.file, app: "library", secret: peer.secret, origin: peer.origin, requestedBy: f.createdBy?.email ?? null, fetchImpl: d.fetchImpl });
  if (!got.ok) return afterFetch(got.code);
  let blob: StoredBlob;
  try {
    blob = await storeBlob(db, store, once(got.bytes), { maxBytes: maxFileBytes(), expectHash: f.file.sha256 });
  } catch (e) {
    if (!(e instanceof StoreRefusal)) throw e;
    return refused(e.reason === "empty" ? "empty" : e.reason === "hash-mismatch" ? "hash_mismatch" : "too_large");
  }

  const people = await peopleByEmail(db, f.orgId, [f.createdBy?.email]);
  const author = f.createdBy?.email ? (people.get(f.createdBy.email.trim().toLowerCase()) ?? null) : null;
  const name = productName(f.source);
  const credited = f.people.map((p) => p.name?.trim() || p.email).filter(Boolean);
  const note = [f.document.note, credited.length ? `Signed by ${credited.join(", ")}.` : null, `From ${name}: ${f.document.url}`].filter(Boolean).join("\n").slice(0, 2000);

  try {
    return await db.transaction(async (tx): Promise<FilingOutcome> => {
      // Two filings of one document at once (a retry beside the first): the second waits, then finds the first's.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`suite:document:${f.orgId}:${f.source}:${f.document.id}`}))`);
      const raced = await alreadyFiled(tx, f);
      if (raced) return filed(raced.pageId, f.document.version);

      const importKey = `${f.source}:${f.document.id}`;
      // A later file of the same record is its page's next version, wherever people have since moved or renamed it.
      let [page] = await tx.select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, f.orgId), eq(pages.importKey, importKey)));
      if (!page) {
        const place = await placeFor(tx, f);
        const id = await insertPage(tx, { organisationId: f.orgId, spaceId: place.spaceId, parentId: place.parentId, title: f.document.title, kind: "file" });
        await tx.update(pages).set({ importKey, clientMeta: { kind: f.document.kind }, createdAt: notAfterNow(f.document.createdAt) }).where(eq(pages.id, id));
        page = { id };
      }
      await withPageLock(tx, page.id, async (ptx) => {
        await holdBlob(ptx, store, blob);
        const made = await insertVersion(ptx, {
          organisationId: f.orgId,
          pageId: page.id,
          file: { hash: blob.hash, name: safeFileName(f.file.filename) },
          authorIds: author ? [author] : [],
          imported: { by: null, author: author ? null : (f.createdBy?.name?.trim() || f.createdBy?.email || name).slice(0, 200) },
          channel: "import",
          note,
          kept: { createdAt: notAfterNow(f.document.createdAt) },
        });
        // A document another product made or received: its text is data to an agent (lib/write/untrusted.ts).
        await markUntrusted(ptx, { organisationId: f.orgId, versionId: made.id }, "document");
      });
      await tx.insert(suiteFilings).values({ organisationId: f.orgId, source: f.source, documentId: f.document.id, version: f.document.version, pageId: page.id });
      await tx.insert(audit).values({
        id: newId("aud"),
        organisationId: f.orgId,
        actorId: author,
        action: "suite.document_filed",
        subjectKind: "page",
        subjectId: page.id,
        detail: { source: f.source, documentId: f.document.id, version: f.document.version, kind: f.document.kind, url: f.document.url },
      });
      return filed(page.id, f.document.version);
    });
  } catch (err) {
    // Nobody to manage the space it needs: an admin's setting, or the first admin, puts that right, and the source tries again.
    if (err instanceof NoManagerError) return { ok: false, status: 503, error: "no_manager" };
    // The space it belongs in (its client's, or wherever people moved the page it adds a version to) is archived or
    // deleted (0094): `requireOpenSpace` stopped the page or the version, the transaction wrote nothing, and the source
    // is told so in the words Fennec's own move is (`space_unavailable`), never with a 500 its outbox would retry for ever.
    if (err instanceof SpaceClosedError) return refused("space_unavailable");
    throw err;
  }
}
