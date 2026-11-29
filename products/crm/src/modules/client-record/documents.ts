import { and, desc, eq, gte, inArray, ne, sql, type SQL } from "drizzle-orm";
import { isUniqueViolation, violatedConstraint } from "@codefox/shared/http/action";
import { newId } from "@/common/ids";
import { normalizeEmail } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import {
  DOCUMENT_AUDIENCES,
  DOCUMENT_STATUSES,
  SEND_CHANNELS,
  activities,
  companies,
  contacts,
  deals,
  documentSends,
  documentVersions,
  documents,
  users,
  type CredentialFinding,
  type DocumentAudience,
  type DocumentStatus,
  type SendChannel,
} from "@/db/schema";
import { createHash } from "node:crypto";
import { recordActivity, writeAudit } from "@/modules/activities/service";
import { clientDocumentSettings, getSettings } from "@/modules/settings/registry";
import { enqueueDocumentFiling } from "@/modules/library/filing";
import { clientSpaceUrl } from "@/modules/library/pair";
import { offeredKeys, optionList } from "@/modules/settings/option-lists";
import { toSlug } from "@/common/slug";
import { prepareContent, type ContentInput, type PreparedContent } from "./content";
import { RecordError } from "./errors";
import { inferKind, offeredKind, ownKindNamed } from "./infer-kind";
import { documentStore, storeKeyFor } from "./store";
import { PROFILE_KIND } from "./vocabulary";

/**
 * Documents on a client's record: what we made, what they gave us and what we sent, on the
 * company and, when it is about one, the deal. The app's cards, its upload and
 * download routes and the MCP tools all come through here, so the rules below
 * hold on every path:
 *
 * - **Text is kept whole.** Each version's text is extracted on arrival and
 *   stored in full; a read is a window (`getDocument`'s offset and limit),
 *   never the store cut short.
 * - **Confidential is enforced here**, for the app and MCP alike: with
 *   `confidential_documents_visible_to` at `admins`, a member's list leaves
 *   confidential documents out and a read, a write or a download refuses.
 * - **Protected without being asked.** A version whose text holds something
 *   shaped like a credential makes its document confidential and internal,
 *   and says why on the version (founder).
 * - **Approving and sending are on the timeline**: one `system` entry each,
 *   `payload.source = "documents"` with the ids, on the deal when there is
 *   one, else the company (the shape `recordCorsacEvent` uses).
 */

/** Who is asking: the confidential setting reads the role. */
export interface Actor {
  userId: string;
  role: string;
}

/** Whether this person may see confidential documents on this instance. */
export async function seesConfidential(db: DbOrTx, actor: Actor): Promise<boolean> {
  const { confidentialDocumentsVisibleTo } = await getSettings(db);
  return confidentialDocumentsVisibleTo === "everyone" || actor.role === "admin";
}

const CONFIDENTIAL_REFUSAL =
  "This document is confidential, and this workspace shows confidential documents to managers only (the confidential_documents_visible_to setting).";

const isAudience = (v: string): v is DocumentAudience => (DOCUMENT_AUDIENCES as readonly string[]).includes(v);
const isStatus = (v: string): v is DocumentStatus => (DOCUMENT_STATUSES as readonly string[]).includes(v);
const isChannel = (v: string): v is SendChannel => (SEND_CHANNELS as readonly string[]).includes(v);

/** A document's row, refused when it does not exist or this person may not see it. Locked for a write, which a moved document refuses. */
async function visibleDocument(db: DbOrTx, actor: Actor, documentId: string, lock = false) {
  const query = db.select().from(documents).where(eq(documents.id, documentId)).limit(1);
  const [doc] = lock ? await query.for("update") : await query;
  if (!doc) throw new RecordError(`No document has the id ${documentId}: list_documents gives the ids.`);
  if (doc.confidential && !(await seesConfidential(db, actor))) throw new RecordError(CONFIDENTIAL_REFUSAL);
  if (lock && doc.libraryPageUrl) throw new RecordError(movedRefusal(doc.libraryPageUrl));
  return doc;
}

/**
 * Client documents in Library (phase 2, the `client_documents_in` setting):
 * a moved document is changed there, and a document that is not confidential
 * is saved there. A confidential one is still added here, since Library does
 * not know who opens one here: moving the documents takes it there, marked
 * confidential, into no client space read more widely.
 */
const movedRefusal = (url: string) => `This document moved to Vulpes (${url}): change it there.`;

async function keptInLibrary(db: DbOrTx, companyId: string): Promise<string | null> {
  const { clientDocumentsIn } = await clientDocumentSettings(db);
  if (clientDocumentsIn !== "library") return null;
  const space = clientSpaceUrl(companyId);
  return `This workspace keeps its client documents in Vulpes Library (the client_documents_in setting): save this one in the company's client space${space ? ` (${space})` : ""} with Vulpes' save_page. Only a confidential document is still added here; moving the documents to Vulpes takes it there, marked confidential.`;
}

/** The instance's document kinds, active and in order. */
async function documentKinds(db: DbOrTx): Promise<string[]> {
  return offeredKeys(db, "document_kind");
}

/** A kind as typed, as the slug this instance offers; refused off the list. */
async function offeredKindOf(db: DbOrTx, raw: string, current?: string): Promise<string> {
  const kind = toSlug(raw);
  if (current && kind === current) return kind;
  const kinds = await documentKinds(db);
  if (!kinds.includes(kind)) {
    throw new RecordError(`“${raw}” is not a document kind here. Kinds: ${kinds.join(", ")} (list_picklists document_kind).`);
  }
  return kind;
}

/** What the arrival scan did, as a result says it. */
interface Protection {
  findings: CredentialFinding[];
  /** One sentence for the person or agent who sent it. */
  reason: string;
}

function protectionOf(prepared: PreparedContent): Protection | null {
  if (prepared.findings.length === 0) return null;
  const kinds = [...new Set(prepared.findings.map((f) => f.kind))];
  const lines = prepared.findings.slice(0, 5).map((f) => f.line).join(", ");
  return {
    findings: prepared.findings,
    reason: `It holds what looks like a credential (${kinds.join(", ")}, line ${lines}), so the document was made confidential and internal.`,
  };
}

/** The deal a document is filed on: it must exist and belong to the company, when it has one. */
async function dealFor(db: DbOrTx, companyId: string, dealId: string) {
  const [deal] = await db.select({ id: deals.id, companyId: deals.companyId, title: deals.title }).from(deals).where(eq(deals.id, dealId)).limit(1);
  if (!deal) throw new RecordError(`No deal has the id ${dealId}: list_deals gives the ids.`);
  if (deal.companyId && deal.companyId !== companyId) {
    throw new RecordError(`That deal belongs to another company (${deal.companyId}). File the document on the deal's own company.`);
  }
  return deal;
}

/** A live profile already on this company, if there is one. */
async function liveProfile(db: DbOrTx, companyId: string, except?: string) {
  const [row] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.companyId, companyId),
        eq(documents.kind, PROFILE_KIND),
        ne(documents.status, "retired"),
        except ? ne(documents.id, except) : undefined,
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Said without the profile's id: with the confidential setting at admins a
 * member may not be allowed to see it, and the refusal must not hand it over
 * (the risk review).
 */
const profileTaken = () => new RecordError("This company already has a profile: add a version to that one, or retire it first.");

/** A unique violation on the one-profile index, said in words; anything else rethrown. */
function profileRace(err: unknown): never {
  if (isUniqueViolation(err) && violatedConstraint(err) === "documents_one_profile") {
    throw profileTaken();
  }
  throw err;
}

/**
 * What a timeline entry calls a document: its title, unless it is
 * confidential. The timeline is every member's, and with the setting at
 * admins a confidential document's title is not.
 */
const named = (doc: { title: string; confidential: boolean }) => (doc.confidential ? "a confidential document" : `“${doc.title}”`);

/** Where a document's timeline entry goes: its deal, else its company. */
function timelineSubject(doc: { companyId: string; dealId: string | null }) {
  return doc.dealId
    ? ({ subjectType: "deal", subjectId: doc.dealId, dealId: doc.dealId } as const)
    : ({ subjectType: "company", subjectId: doc.companyId, dealId: null } as const);
}

const approvalTitle = (doc: { title: string; confidential: boolean }, version: number) => `Approved ${named(doc)}, version ${version}`;

function sendTitle(doc: { title: string; confidential: boolean }, version: number, recipient: string, channel: SendChannel): string {
  const how = CHANNEL_WORDS[channel];
  return `Sent ${named(doc)}, version ${version}, to ${recipient}${how ? ` ${how}` : ""}`;
}

/**
 * Write again the titles of a document's own timeline entries (its approvals
 * and sends) from what it is now. Called when its title or its confidential
 * mark changes, so an entry written before it became confidential does not
 * keep naming it on a timeline every member reads.
 */
async function relabelTimeline(tx: DbOrTx, doc: { id: string; title: string; confidential: boolean }): Promise<void> {
  const entries = await tx
    .select({ id: activities.id, payload: activities.payload })
    .from(activities)
    .where(sql`${activities.payload}->>'source' = 'documents' AND ${activities.payload}->>'documentId' = ${doc.id}`);
  for (const entry of entries) {
    const payload = (entry.payload ?? {}) as { event?: string; version?: number; sendId?: string };
    let title: string | null = null;
    if (payload.event === "document.approved" && payload.version) title = approvalTitle(doc, payload.version);
    if (payload.event === "document.sent" && payload.version && payload.sendId) {
      const [send] = await tx
        .select({ recipient: documentSends.recipient, channel: documentSends.channel })
        .from(documentSends)
        .where(eq(documentSends.id, payload.sendId))
        .limit(1);
      if (send) title = sendTitle(doc, payload.version, send.recipient, send.channel);
    }
    if (title) await tx.update(activities).set({ title }).where(eq(activities.id, entry.id));
  }
}

async function writeApproval(
  tx: DbOrTx,
  actor: Actor,
  doc: { id: string; title: string; kind: string; confidential: boolean; companyId: string; dealId: string | null },
  version: { id: string; version: number },
): Promise<string> {
  return recordActivity(tx, {
    // `system`, as Corsac's lines are: a record of a person's act, not a note anybody wrote.
    kind: "system",
    ...timelineSubject(doc),
    actorUserId: actor.userId,
    title: approvalTitle(doc, version.version),
    payload: { source: "documents", event: "document.approved", documentId: doc.id, versionId: version.id, version: version.version, kind: doc.kind },
  });
}

interface AddDocumentInput extends ContentInput {
  companyId: string;
  dealId?: string | null;
  /** A kind from the document_kind list; absent, it is guessed from the file and its text. */
  kind?: string | null;
  title: string;
  audience?: string | null;
  confidential?: boolean | null;
  status?: string | null;
  note?: string | null;
  /** Where it came from: a link or a citation. */
  source?: string | null;
}

interface AddDocumentResult {
  id: string;
  versionId: string;
  version: number;
  kind: string;
  kindInferred: boolean;
  audience: DocumentAudience;
  confidential: boolean;
  status: DocumentStatus;
  extraction: PreparedContent["extraction"];
  textChars: number;
  /** The text stopped at the stored cap; the file is whole. */
  textTruncated: boolean;
  /** Why there is less text than the file holds, when there is. */
  extractionNote?: string;
  /** Present when the arrival scan made the document confidential. */
  protected?: Protection;
  activityId?: string;
  /** This content was already saved here, so nothing new was written: the existing document is returned. */
  unchanged?: true;
}

function trimmed(value: string | null | undefined, max: number, field: string): string | null {
  const text = value?.trim();
  if (!text) return null;
  if (text.length > max) throw new RecordError(`${field} is at most ${max} characters.`);
  return text;
}

/**
 * Store a version's bytes, then run `write`; if the write fails the bytes are
 * removed again, so a refused upload leaves nothing on the volume.
 */
async function withStoredFile<T>(key: string | null, bytes: Buffer | null, write: () => Promise<T>): Promise<T> {
  if (key && bytes) await documentStore.putObject(key, bytes);
  try {
    return await write();
  } catch (err) {
    if (key && bytes) await documentStore.deleteObject(key).catch(() => undefined);
    throw err;
  }
}

/** What `prepareContent` will hash, worked out before reading anything: the file's bytes, else the text as given. */
function contentSha(input: ContentInput): string | null {
  if (input.bytes && input.bytes.length > 0) return createHash("sha256").update(input.bytes).digest("hex");
  if (typeof input.text === "string" && input.text.trim()) return createHash("sha256").update(input.text, "utf8").digest("hex");
  return null;
}

/** Thrown inside a write that found its content already saved, so the file stored for it is removed again. */
class AlreadySaved<T> extends Error {
  constructor(readonly existing: T) {
    super("already saved");
  }
}

/**
 * A document on this company (and deal, or none) whose latest version holds
 * exactly this content, that this person may see. What makes `add_document`
 * safe to retry: a client that timed out and sends the same file again gets
 * the document it already made (the risk review). Matched on the
 * deal too, so one agreement filed on two of a client's deals stays two.
 */
async function sameContent(db: DbOrTx, actor: Actor, companyId: string, dealId: string | null, sha: string): Promise<AddDocumentResult | null> {
  const rows = await db
    .select({
      doc: documents,
      versionId: documentVersions.id,
      version: documentVersions.version,
      extraction: documentVersions.extraction,
      textChars: documentVersions.textChars,
      textTruncated: documentVersions.textTruncated,
    })
    .from(documents)
    .innerJoin(documentVersions, and(eq(documentVersions.documentId, documents.id), eq(documentVersions.version, documents.versionCount)))
    .where(and(eq(documents.companyId, companyId), dealId ? eq(documents.dealId, dealId) : sql`${documents.dealId} IS NULL`, eq(documentVersions.sha256, sha)))
    .orderBy(desc(documents.createdAt))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (row.doc.confidential && !(await seesConfidential(db, actor))) return null;
  return {
    id: row.doc.id,
    versionId: row.versionId,
    version: row.version,
    kind: row.doc.kind,
    kindInferred: row.doc.kindInferred,
    audience: row.doc.audience,
    confidential: row.doc.confidential,
    status: row.doc.status,
    extraction: row.extraction,
    textChars: row.textChars ?? 0,
    textTruncated: row.textTruncated,
    unchanged: true,
  };
}

/** A new document with its first version. Owns its transaction, because the file is written before it. */
export async function addDocument(db: DbOrTx, actor: Actor, input: AddDocumentInput): Promise<AddDocumentResult> {
  const title = trimmed(input.title, 200, "A title");
  if (!title) throw new RecordError("Give the document a title.");
  const audience = input.audience ?? "internal";
  if (!isAudience(audience)) throw new RecordError(`The audience is internal or client, not “${audience}”.`);
  const status = input.status ?? "draft";
  if (!isStatus(status)) throw new RecordError(`The status is one of ${DOCUMENT_STATUSES.join(", ")}.`);
  if (status === "retired") throw new RecordError("A new document cannot start retired.");
  const note = trimmed(input.note, 2000, "A note");
  const source = trimmed(input.source, 1000, "A source");

  const [company] = await db.select({ id: companies.id }).from(companies).where(eq(companies.id, input.companyId)).limit(1);
  if (!company) throw new RecordError(`No company has the id ${input.companyId}: list_companies gives the ids.`);
  if (!input.confidential) {
    const refusal = await keptInLibrary(db, company.id);
    if (refusal) throw new RecordError(refusal);
  }
  const dealId = input.dealId?.trim() || null;
  if (dealId) await dealFor(db, company.id, dealId);

  // A retry of something already saved answers before anything is read again.
  const sha = contentSha(input);
  const saved = sha ? await sameContent(db, actor, company.id, dealId, sha) : null;
  if (saved) return saved;

  const prepared = await prepareContent(input);
  let kind: string;
  let kindInferred = false;
  if (input.kind?.trim()) {
    kind = await offeredKindOf(db, input.kind);
  } else {
    const clues = { title, fileName: prepared.fileName, contentType: prepared.contentType, text: prepared.text };
    const own = (await optionList(db, "document_kind")).filter((k) => k.active);
    kind = ownKindNamed(clues, own) ?? offeredKind(inferKind(clues), await documentKinds(db));
    kindInferred = true;
  }
  if (kind === PROFILE_KIND) {
    if (dealId) throw new RecordError("A profile belongs to the company, not a deal: leave dealId out.");
    const taken = await liveProfile(db, company.id);
    if (taken) throw profileTaken();
  }

  const protection = protectionOf(prepared);
  const confidential = protection ? true : !!input.confidential;
  const finalAudience: DocumentAudience = protection ? "internal" : audience;
  const id = newId("dcm");
  const versionId = newId("dcv");
  const key = prepared.bytes ? storeKeyFor(id, versionId) : null;

  let written: { activityId?: string; textChars: number };
  try {
    written = await withStoredFile(key, prepared.bytes, () =>
      db
        .transaction(async (tx) => {
          // Two copies of one upload at once: the second waits here and finds the first.
          await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`documents:${company.id}:${prepared.sha256}`}))`);
          const raced = await sameContent(tx, actor, company.id, dealId, prepared.sha256);
          if (raced) throw new AlreadySaved(raced);
          await tx.insert(documents).values({
            id,
            companyId: company.id,
            dealId,
            kind,
            kindInferred,
            title,
            audience: finalAudience,
            confidential,
            status,
            versionCount: 1,
            source,
            createdBy: actor.userId,
          });
          const [inserted] = await tx
            .insert(documentVersions)
            .values({
              id: versionId,
              documentId: id,
              version: 1,
              contentType: prepared.contentType,
              fileName: prepared.fileName,
              storeKey: key,
              sizeBytes: prepared.sizeBytes,
              sha256: prepared.sha256,
              extraction: prepared.extraction,
              text: prepared.text,
              textTruncated: prepared.truncated,
              extractionNote: prepared.extractionNote,
              credentialFindings: protection?.findings ?? null,
              note,
              createdBy: actor.userId,
            })
            .returning({ textChars: documentVersions.textChars });
          let activityId: string | undefined;
          if (status === "approved") {
            await tx.update(documents).set({ approvedVersionId: versionId }).where(eq(documents.id, id));
            activityId = await writeApproval(tx, actor, { id, title, kind, confidential, companyId: company.id, dealId }, { id: versionId, version: 1 });
          }
          await writeAudit(tx, {
            actorUserId: actor.userId,
            action: "document.created",
            entityType: "document",
            entityId: id,
            after: { companyId: company.id, dealId, kind, kindInferred, title, audience: finalAudience, confidential, status, versionId, sha256: prepared.sha256, protected: protection ? protection.findings : undefined },
          });
          await enqueueDocumentFiling(tx, { documentId: id, versionId, confidential, protected: !!protection });
          return { activityId, textChars: inserted?.textChars ?? 0 };
        })
        .catch((err) => (err instanceof AlreadySaved ? Promise.reject(err) : profileRace(err))),
    );
  } catch (err) {
    if (err instanceof AlreadySaved) return err.existing as AddDocumentResult;
    throw err;
  }

  return {
    id,
    versionId,
    version: 1,
    kind,
    kindInferred,
    audience: finalAudience,
    confidential,
    status,
    extraction: prepared.extraction,
    textChars: written.textChars,
    textTruncated: prepared.truncated,
    ...(prepared.extractionNote ? { extractionNote: prepared.extractionNote } : {}),
    ...(protection ? { protected: protection } : {}),
    ...(written.activityId ? { activityId: written.activityId } : {}),
  };
}

interface AddVersionInput extends ContentInput {
  documentId: string;
  note?: string | null;
}

interface AddVersionResult {
  versionId: string;
  version: number;
  status: DocumentStatus;
  confidential: boolean;
  audience: DocumentAudience;
  extraction: PreparedContent["extraction"];
  textChars: number;
  textTruncated: boolean;
  extractionNote?: string;
  protected?: Protection;
  /** The latest version already holds exactly this content, so no new one was written. */
  unchanged?: true;
}

/** The document's latest version, when it holds exactly this content: a retry, answered with what is there. */
async function latestIfSame(db: DbOrTx, doc: { id: string; versionCount: number; status: DocumentStatus; confidential: boolean; audience: DocumentAudience }, sha: string): Promise<AddVersionResult | null> {
  const [latest] = await db
    .select({ id: documentVersions.id, version: documentVersions.version, sha256: documentVersions.sha256, extraction: documentVersions.extraction, textChars: documentVersions.textChars, textTruncated: documentVersions.textTruncated })
    .from(documentVersions)
    .where(and(eq(documentVersions.documentId, doc.id), eq(documentVersions.version, doc.versionCount)))
    .limit(1);
  if (!latest || latest.sha256 !== sha) return null;
  return {
    versionId: latest.id,
    version: latest.version,
    status: doc.status,
    confidential: doc.confidential,
    audience: doc.audience,
    extraction: latest.extraction,
    textChars: latest.textChars ?? 0,
    textTruncated: latest.textTruncated,
    unchanged: true,
  };
}

/**
 * A new version of a document. An approved or sent document goes back to
 * draft, since what was approved or sent was an earlier version (its
 * `approvedVersionId` still names it); a received one stays received. The
 * same content as the latest version writes nothing and says `unchanged`.
 */
export async function addDocumentVersion(db: DbOrTx, actor: Actor, input: AddVersionInput): Promise<AddVersionResult> {
  const note = trimmed(input.note, 2000, "A note");
  const current = await visibleDocument(db, actor, input.documentId);
  if (current.libraryPageUrl) throw new RecordError(movedRefusal(current.libraryPageUrl));
  if (!current.confidential) {
    const refusal = await keptInLibrary(db, current.companyId);
    if (refusal) throw new RecordError(refusal);
  }
  const sha = contentSha(input);
  const same = sha ? await latestIfSame(db, current, sha) : null;
  if (same) return same;
  const prepared = await prepareContent(input);
  const protection = protectionOf(prepared);
  const versionId = newId("dcv");
  const key = prepared.bytes ? storeKeyFor(input.documentId, versionId) : null;

  try {
    return await withStoredFile(key, prepared.bytes, () =>
      db.transaction(async (tx) => {
        // Locked, so two versions written at once are numbered one after the other.
        const doc = await visibleDocument(tx, actor, input.documentId, true);
        const raced = await latestIfSame(tx, doc, prepared.sha256);
        if (raced) throw new AlreadySaved(raced);
        const version = doc.versionCount + 1;
        const [inserted] = await tx
          .insert(documentVersions)
          .values({
            id: versionId,
            documentId: doc.id,
            version,
            contentType: prepared.contentType,
            fileName: prepared.fileName,
            storeKey: key,
            sizeBytes: prepared.sizeBytes,
            sha256: prepared.sha256,
            extraction: prepared.extraction,
            text: prepared.text,
            textTruncated: prepared.truncated,
            extractionNote: prepared.extractionNote,
            credentialFindings: protection?.findings ?? null,
            note,
            createdBy: actor.userId,
          })
          .returning({ textChars: documentVersions.textChars });
        const status: DocumentStatus = doc.status === "approved" || doc.status === "sent" ? "draft" : doc.status;
        const confidential = protection ? true : doc.confidential;
        const audience: DocumentAudience = protection ? "internal" : doc.audience;
        await tx
          .update(documents)
          .set({ versionCount: version, status, confidential, audience, updatedAt: new Date() })
          .where(eq(documents.id, doc.id));
        if (confidential && !doc.confidential) await relabelTimeline(tx, { id: doc.id, title: doc.title, confidential });
        await writeAudit(tx, {
          actorUserId: actor.userId,
          action: "document.version_added",
          entityType: "document",
          entityId: doc.id,
          before: { versionCount: doc.versionCount, status: doc.status, confidential: doc.confidential, audience: doc.audience },
          after: { versionId, version, status, confidential, audience, sha256: prepared.sha256, protected: protection ? protection.findings : undefined },
        });
        await enqueueDocumentFiling(tx, { documentId: doc.id, versionId, confidential, protected: !!protection });
        return {
          versionId,
          version,
          status,
          confidential,
          audience,
          extraction: prepared.extraction,
          textChars: inserted?.textChars ?? 0,
          textTruncated: prepared.truncated,
          ...(prepared.extractionNote ? { extractionNote: prepared.extractionNote } : {}),
          ...(protection ? { protected: protection } : {}),
        };
      }),
    );
  } catch (err) {
    if (err instanceof AlreadySaved) return err.existing as AddVersionResult;
    throw err;
  }
}

/** A version of `documentId`: the one named, else the latest. */
async function versionOf(db: DbOrTx, documentId: string, versionId?: string | null) {
  const where = versionId
    ? and(eq(documentVersions.documentId, documentId), eq(documentVersions.id, versionId))
    : eq(documentVersions.documentId, documentId);
  const [row] = await db
    .select({ id: documentVersions.id, version: documentVersions.version })
    .from(documentVersions)
    .where(where)
    .orderBy(desc(documentVersions.version))
    .limit(1);
  if (!row) {
    throw new RecordError(versionId ? `${versionId} is not a version of ${documentId}: list_documents gives each latestVersion.id.` : `${documentId} has no versions.`);
  }
  return row;
}

/**
 * A document's status. Approving names a version (the latest unless one is
 * given), sets `approvedVersionId` and writes one timeline entry naming it;
 * approving the version already approved writes nothing. Every other status
 * is set as it is: `sent` here records no send (mark_document_sent does).
 */
export async function setDocumentStatus(
  tx: DbOrTx,
  actor: Actor,
  input: { documentId: string; status: string; versionId?: string | null },
): Promise<{ id: string; status: DocumentStatus; approvedVersionId: string | null; activityId?: string }> {
  if (!isStatus(input.status)) throw new RecordError(`The status is one of ${DOCUMENT_STATUSES.join(", ")}.`);
  const status = input.status;
  const doc = await visibleDocument(tx, actor, input.documentId, true);
  const version = await versionOf(tx, doc.id, input.versionId);

  if (status === "approved" && doc.status === "approved" && doc.approvedVersionId === version.id) {
    return { id: doc.id, status, approvedVersionId: version.id };
  }
  if (doc.kind === PROFILE_KIND && doc.status === "retired" && status !== "retired") {
    const taken = await liveProfile(tx, doc.companyId, doc.id);
    if (taken) throw profileTaken();
  }
  const approvedVersionId = status === "approved" ? version.id : doc.approvedVersionId;
  await tx.update(documents).set({ status, approvedVersionId, updatedAt: new Date() }).where(eq(documents.id, doc.id));
  const activityId = status === "approved" ? await writeApproval(tx, actor, doc, version) : undefined;
  await writeAudit(tx, {
    actorUserId: actor.userId,
    action: "document.status_changed",
    entityType: "document",
    entityId: doc.id,
    before: { status: doc.status, approvedVersionId: doc.approvedVersionId },
    after: { status, approvedVersionId, versionId: version.id },
  });
  return { id: doc.id, status, approvedVersionId, ...(activityId ? { activityId } : {}) };
}

const CHANNEL_WORDS: Record<SendChannel, string> = {
  email: "by email",
  data_room: "through a data room",
  messaging: "by message",
  in_person: "in person",
  other: "",
};

/** How far ahead of now a send may be dated: a clock a little fast, never next week. */
const FUTURE_SLACK_MS = 5 * 60 * 1000;

/**
 * One version went to somebody: a contact, or an address (matched to a
 * contact when one has it). Writes the send and one timeline entry on the
 * deal, else the company, and moves a draft or approved document to sent.
 */
export async function markDocumentSent(
  tx: DbOrTx,
  actor: Actor,
  input: { versionId: string; channel: string; contactId?: string | null; email?: string | null; sentAt?: string | null },
): Promise<{ sendId: string; activityId: string; status: DocumentStatus }> {
  if (!isChannel(input.channel)) throw new RecordError(`The channel is one of ${SEND_CHANNELS.join(", ")}.`);
  const channel = input.channel;
  const [version] = await tx
    .select({ id: documentVersions.id, version: documentVersions.version, documentId: documentVersions.documentId })
    .from(documentVersions)
    .where(eq(documentVersions.id, input.versionId))
    .limit(1);
  if (!version) throw new RecordError(`No version has the id ${input.versionId}: list_documents gives each latestVersion.id.`);
  const doc = await visibleDocument(tx, actor, version.documentId, true);

  let contactId: string | null = null;
  let email: string | null = null;
  let recipient: string;
  if (input.email?.trim()) {
    email = normalizeEmail(input.email);
    if (!email) throw new RecordError(`“${input.email.trim()}” is not an email address.`);
  }
  if (input.contactId?.trim()) {
    const [contact] = await tx
      .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.normalizedEmail })
      .from(contacts)
      .where(eq(contacts.id, input.contactId.trim()))
      .limit(1);
    if (!contact) throw new RecordError(`No contact has the id ${input.contactId}: list_contacts gives the ids.`);
    contactId = contact.id;
    email ??= contact.email ?? null;
    recipient = [contact.firstName, contact.lastName].filter(Boolean).join(" ").trim() || email || contact.id;
  } else if (email) {
    const matched = await tx
      .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName })
      .from(contacts)
      .where(eq(contacts.normalizedEmail, email))
      .limit(2);
    // Only an address one contact has names them; two people sharing it name nobody.
    const only = matched.length === 1 ? matched[0]! : null;
    contactId = only?.id ?? null;
    recipient = (only && [only.firstName, only.lastName].filter(Boolean).join(" ").trim()) || email;
  } else {
    throw new RecordError("Say who it went to: a contactId or an email address.");
  }

  let sentAt = new Date();
  if (input.sentAt?.trim()) {
    sentAt = new Date(input.sentAt);
    if (Number.isNaN(sentAt.getTime())) throw new RecordError(`“${input.sentAt}” is not a date and time: send ISO 8601, e.g. 2026-10-21T09:30:00Z.`);
    if (sentAt.getTime() > Date.now() + FUTURE_SLACK_MS) throw new RecordError("sentAt is in the future: mark a document sent once it has gone.");
  }

  const sendId = newId("dcs");
  await tx.insert(documentSends).values({
    id: sendId,
    documentId: doc.id,
    versionId: version.id,
    channel,
    contactId,
    email,
    recipient: recipient.slice(0, 320),
    sentBy: actor.userId,
    sentAt,
  });
  const activityId = await recordActivity(tx, {
    kind: "system",
    ...timelineSubject(doc),
    contactId,
    actorUserId: actor.userId,
    title: sendTitle(doc, version.version, recipient.slice(0, 320), channel),
    occurredAt: sentAt,
    payload: { source: "documents", event: "document.sent", documentId: doc.id, versionId: version.id, version: version.version, sendId, channel },
  });
  await tx.update(documentSends).set({ activityId }).where(eq(documentSends.id, sendId));
  const status: DocumentStatus = doc.status === "draft" || doc.status === "approved" ? "sent" : doc.status;
  await tx.update(documents).set({ status, updatedAt: new Date() }).where(eq(documents.id, doc.id));
  await writeAudit(tx, {
    actorUserId: actor.userId,
    action: "document.sent",
    entityType: "document",
    entityId: doc.id,
    before: { status: doc.status },
    after: { status, sendId, versionId: version.id, channel, contactId, email, sentAt: sentAt.toISOString() },
  });
  return { sendId, activityId, status };
}

/**
 * Change what a document is, not what it says: its title, kind, audience,
 * confidential mark, deal or source. A version whose text holds a credential
 * keeps its document off the client audience until a clean version is added.
 */
export async function updateDocument(
  tx: DbOrTx,
  actor: Actor,
  input: {
    documentId: string;
    title?: string | null;
    kind?: string | null;
    audience?: string | null;
    confidential?: boolean | null;
    dealId?: string | null;
    source?: string | null;
  },
): Promise<{ id: string; kind: string; kindInferred: boolean; title: string; audience: DocumentAudience; confidential: boolean; dealId: string | null }> {
  const doc = await visibleDocument(tx, actor, input.documentId, true);
  const next = {
    title: doc.title,
    kind: doc.kind,
    kindInferred: doc.kindInferred,
    audience: doc.audience,
    confidential: doc.confidential,
    dealId: doc.dealId,
    source: doc.source,
  };
  if (input.title !== undefined && input.title !== null) {
    const title = trimmed(input.title, 200, "A title");
    if (!title) throw new RecordError("A document needs a title.");
    next.title = title;
  }
  if (input.kind?.trim()) {
    next.kind = await offeredKindOf(tx, input.kind, doc.kind);
    // A person naming the kind, even the one guessed, settles the guess.
    next.kindInferred = false;
  }
  if (input.audience !== undefined && input.audience !== null) {
    if (!isAudience(input.audience)) throw new RecordError(`The audience is internal or client, not “${input.audience}”.`);
    next.audience = input.audience;
  }
  if (input.confidential !== undefined && input.confidential !== null) next.confidential = input.confidential;
  if (input.dealId !== undefined) {
    const dealId = input.dealId?.trim() || null;
    if (dealId) await dealFor(tx, doc.companyId, dealId);
    next.dealId = dealId;
  }
  if (input.source !== undefined) next.source = trimmed(input.source, 1000, "A source");

  if (next.kind === PROFILE_KIND && next.dealId) throw new RecordError("A profile belongs to the company, not a deal: leave dealId out.");
  if (next.kind === PROFILE_KIND && doc.kind !== PROFILE_KIND && doc.status !== "retired") {
    const taken = await liveProfile(tx, doc.companyId, doc.id);
    if (taken) throw profileTaken();
  }
  if (next.audience === "client") {
    const [latest] = await tx
      .select({ version: documentVersions.version, findings: documentVersions.credentialFindings })
      .from(documentVersions)
      .where(eq(documentVersions.documentId, doc.id))
      .orderBy(desc(documentVersions.version))
      .limit(1);
    if (latest?.findings?.length) {
      throw new RecordError(
        `Version ${latest.version} holds what looks like a credential (${[...new Set(latest.findings.map((f) => f.kind))].join(", ")}): add a version without it before the client may see this document.`,
      );
    }
  }
  await tx
    .update(documents)
    .set({ ...next, updatedAt: new Date() })
    .where(eq(documents.id, doc.id))
    .catch((err) => profileRace(err));
  if (next.confidential !== doc.confidential || next.title !== doc.title) await relabelTimeline(tx, { id: doc.id, title: next.title, confidential: next.confidential });
  await writeAudit(tx, {
    actorUserId: actor.userId,
    action: "document.updated",
    entityType: "document",
    entityId: doc.id,
    before: { title: doc.title, kind: doc.kind, audience: doc.audience, confidential: doc.confidential, dealId: doc.dealId, source: doc.source },
    after: next,
  });
  return { id: doc.id, kind: next.kind, kindInferred: next.kindInferred, title: next.title, audience: next.audience, confidential: next.confidential, dealId: next.dealId };
}

interface ListDocumentsInput {
  companyId?: string | null;
  dealId?: string | null;
  kind?: string | null;
  audience?: string | null;
  status?: string | null;
  confidential?: boolean | null;
  updatedSince?: string | null;
  includeRetired?: boolean | null;
  limit?: number | null;
  offset?: number | null;
}

interface VersionMeta {
  id: string;
  version: number;
  contentType: string;
  fileName: string | null;
  sizeBytes: number;
  sha256: string;
  extraction: string;
  textChars: number;
  /** The text stopped at the stored cap; the file is whole. */
  textTruncated: boolean;
  /** Why there is less text than the file holds, when there is. */
  extractionNote: string | null;
  /** What the arrival scan found (kind and line), when it found anything; the values are not in the stored text. */
  credentialFindings: CredentialFinding[] | null;
  note: string | null;
  createdAt: Date;
  createdBy: string | null;
  createdByName: string | null;
  /** Whether it was made by an agent identity rather than a person. */
  createdByAgent: boolean;
}

interface DocumentRow {
  id: string;
  companyId: string;
  dealId: string | null;
  kind: string;
  kindInferred: boolean;
  title: string;
  audience: DocumentAudience;
  confidential: boolean;
  status: DocumentStatus;
  latestVersion: VersionMeta | null;
  approvedVersionId: string | null;
  /** The approved version's number, for `get_document`'s `version`; null when none is approved. */
  approvedVersion: number | null;
  sendCount: number;
  source: string | null;
  /** Its page in Library once it moved there (`client_documents_in`); it is changed there, and read here as it was. */
  movedTo: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const versionColumns = {
  id: documentVersions.id,
  documentId: documentVersions.documentId,
  version: documentVersions.version,
  contentType: documentVersions.contentType,
  fileName: documentVersions.fileName,
  sizeBytes: documentVersions.sizeBytes,
  sha256: documentVersions.sha256,
  extraction: documentVersions.extraction,
  textChars: documentVersions.textChars,
  textTruncated: documentVersions.textTruncated,
  extractionNote: documentVersions.extractionNote,
  credentialFindings: documentVersions.credentialFindings,
  note: documentVersions.note,
  createdAt: documentVersions.createdAt,
  createdBy: documentVersions.createdBy,
  createdByName: users.name,
  createdByKind: users.kind,
};

function versionMeta(row: Record<keyof typeof versionColumns, unknown>): VersionMeta {
  return {
    id: row.id as string,
    version: row.version as number,
    contentType: row.contentType as string,
    fileName: (row.fileName as string | null) ?? null,
    sizeBytes: row.sizeBytes as number,
    sha256: row.sha256 as string,
    extraction: row.extraction as string,
    textChars: (row.textChars as number | null) ?? 0,
    textTruncated: !!row.textTruncated,
    extractionNote: (row.extractionNote as string | null) ?? null,
    credentialFindings: (row.credentialFindings as CredentialFinding[] | null) ?? null,
    note: (row.note as string | null) ?? null,
    createdAt: row.createdAt as Date,
    createdBy: (row.createdBy as string | null) ?? null,
    createdByName: (row.createdByName as string | null) ?? null,
    createdByAgent: row.createdByKind === "agent",
  };
}

/** Where a list reads from: a deal's documents, a company's (its deals' included), or both at once. */
async function documentWhere(db: DbOrTx, actor: Actor, input: ListDocumentsInput): Promise<SQL | null> {
  const companyId = input.companyId?.trim();
  const dealId = input.dealId?.trim();
  if (!companyId && !dealId) throw new RecordError("Name a companyId or a dealId.");
  const conditions: Array<SQL | undefined> = [];
  if (companyId) conditions.push(eq(documents.companyId, companyId));
  if (dealId) conditions.push(eq(documents.dealId, dealId));
  if (input.kind?.trim()) conditions.push(eq(documents.kind, toSlug(input.kind)));
  if (input.audience?.trim()) {
    if (!isAudience(input.audience)) throw new RecordError(`The audience is internal or client, not “${input.audience}”.`);
    conditions.push(eq(documents.audience, input.audience));
  }
  if (input.status?.trim()) {
    if (!isStatus(input.status)) throw new RecordError(`The status is one of ${DOCUMENT_STATUSES.join(", ")}.`);
    conditions.push(eq(documents.status, input.status));
  } else if (!input.includeRetired) {
    conditions.push(ne(documents.status, "retired"));
  }
  const sees = await seesConfidential(db, actor);
  if (!sees && input.confidential === true) return null;
  if (!sees) conditions.push(eq(documents.confidential, false));
  else if (typeof input.confidential === "boolean") conditions.push(eq(documents.confidential, input.confidential));
  if (input.updatedSince?.trim()) {
    const since = new Date(input.updatedSince);
    if (Number.isNaN(since.getTime())) throw new RecordError(`“${input.updatedSince}” is not a date and time: send ISO 8601.`);
    conditions.push(gte(documents.updatedAt, since));
  }
  return and(...conditions) ?? null;
}

/**
 * A company's or a deal's documents, most recently changed first: what each
 * is and its latest version's metadata, never its text. Retired ones only
 * when asked; confidential ones only for whoever the setting lets see them.
 */
export async function listDocuments(db: DbOrTx, actor: Actor, input: ListDocumentsInput): Promise<{ rows: DocumentRow[]; total: number }> {
  const where = await documentWhere(db, actor, input);
  if (!where) return { rows: [], total: 0 };
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const offset = Math.max(input.offset ?? 0, 0);
  const [docs, [counted]] = await Promise.all([
    db.select().from(documents).where(where).orderBy(desc(documents.updatedAt), desc(documents.id)).limit(limit).offset(offset),
    db.select({ n: sql<number>`count(*)::int` }).from(documents).where(where),
  ]);
  if (docs.length === 0) return { rows: [], total: counted?.n ?? 0 };
  const ids = docs.map((d) => d.id);
  const approvedIds = docs.map((d) => d.approvedVersionId).filter((v): v is string => !!v);
  const [latest, sends, approved] = await Promise.all([
    db
      .select(versionColumns)
      .from(documentVersions)
      .innerJoin(documents, and(eq(documents.id, documentVersions.documentId), eq(documents.versionCount, documentVersions.version)))
      .leftJoin(users, eq(users.id, documentVersions.createdBy))
      .where(inArray(documentVersions.documentId, ids)),
    db
      .select({ documentId: documentSends.documentId, n: sql<number>`count(*)::int` })
      .from(documentSends)
      .where(inArray(documentSends.documentId, ids))
      .groupBy(documentSends.documentId),
    approvedIds.length === 0
      ? Promise.resolve([] as Array<{ id: string; version: number }>)
      : db.select({ id: documentVersions.id, version: documentVersions.version }).from(documentVersions).where(inArray(documentVersions.id, approvedIds)),
  ]);
  const latestBy = new Map(latest.map((v) => [v.documentId, versionMeta(v)]));
  const approvedNumber = new Map(approved.map((v) => [v.id, v.version]));
  const sendsBy = new Map(sends.map((s) => [s.documentId, s.n]));
  return {
    rows: docs.map((d) => ({
      id: d.id,
      companyId: d.companyId,
      dealId: d.dealId,
      kind: d.kind,
      kindInferred: d.kindInferred,
      title: d.title,
      audience: d.audience,
      confidential: d.confidential,
      status: d.status,
      latestVersion: latestBy.get(d.id) ?? null,
      approvedVersionId: d.approvedVersionId,
      approvedVersion: (d.approvedVersionId && approvedNumber.get(d.approvedVersionId)) || null,
      sendCount: sendsBy.get(d.id) ?? 0,
      source: d.source,
      movedTo: d.libraryPageUrl,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
    })),
    total: counted?.n ?? 0,
  };
}

/** The read window: 20,000 characters unless asked, 60,000 at most. */
const READ_DEFAULT_CHARS = 20_000;
export const READ_MAX_CHARS = 60_000;

/**
 * One version's text, a window at a time: `offset` characters in, at most
 * `limit` of them, with `more` saying whether anything is left and
 * `nextOffset` where the next window starts. The window is cut in the
 * database, so a long document never crosses the wire whole.
 */
export async function getDocument(
  db: DbOrTx,
  actor: Actor,
  input: { id: string; version?: number | null; versionId?: string | null; offset?: number | null; limit?: number | null },
) {
  const doc = await visibleDocument(db, actor, input.id);
  const offset = Math.max(Math.floor(input.offset ?? 0), 0);
  const limit = Math.min(Math.max(Math.floor(input.limit ?? READ_DEFAULT_CHARS), 1), READ_MAX_CHARS);
  // A version named by its id (approvedVersionId, a send's) reads the same as by its number.
  let number = input.version ?? doc.versionCount;
  if (input.versionId?.trim()) {
    const [named] = await db
      .select({ version: documentVersions.version })
      .from(documentVersions)
      .where(and(eq(documentVersions.id, input.versionId.trim()), eq(documentVersions.documentId, doc.id)))
      .limit(1);
    if (!named) throw new RecordError(`${input.versionId} is not a version of ${doc.id}: list_documents gives its latestVersion.id and approvedVersionId.`);
    if (input.version != null && input.version !== named.version) {
      throw new RecordError(`${input.versionId} is version ${named.version}, not ${input.version}: send one of the two.`);
    }
    number = named.version;
  }
  const [version] = await db
    .select({
      id: documentVersions.id,
      version: documentVersions.version,
      sha256: documentVersions.sha256,
      contentType: documentVersions.contentType,
      fileName: documentVersions.fileName,
      extraction: documentVersions.extraction,
      totalChars: documentVersions.textChars,
      textTruncated: documentVersions.textTruncated,
      extractionNote: documentVersions.extractionNote,
      credentialFindings: documentVersions.credentialFindings,
      createdAt: documentVersions.createdAt,
      text: sql<string>`substr(${documentVersions.text}, ${offset + 1}, ${limit})`,
    })
    .from(documentVersions)
    .where(and(eq(documentVersions.documentId, doc.id), eq(documentVersions.version, number)))
    .limit(1);
  if (!version) throw new RecordError(`${doc.id} has no version ${number}; it has ${doc.versionCount}.`);
  const totalChars = version.totalChars ?? 0;
  const more = offset + limit < totalChars;
  return {
    id: doc.id,
    title: doc.title,
    kind: doc.kind,
    audience: doc.audience,
    confidential: doc.confidential,
    status: doc.status,
    version: version.version,
    versionId: version.id,
    sha256: version.sha256,
    contentType: version.contentType,
    fileName: version.fileName,
    extraction: version.extraction,
    credentialFindings: version.credentialFindings ?? null,
    textTruncated: version.textTruncated,
    extractionNote: version.extractionNote ?? null,
    totalChars,
    offset,
    text: version.text,
    more,
    ...(more ? { nextOffset: offset + limit } : {}),
    companyId: doc.companyId,
    dealId: doc.dealId,
    approvedVersionId: doc.approvedVersionId,
    createdAt: version.createdAt,
  };
}

interface SendRow {
  id: string;
  versionId: string;
  version: number;
  channel: SendChannel;
  recipient: string;
  contactId: string | null;
  email: string | null;
  sentAt: Date;
  sentBy: string | null;
  sentByName: string | null;
}

/**
 * The Documents card: a company's or a deal's documents, retired ones
 * included (the card folds them away), each with every version's metadata
 * and every send, newest first. Three queries whatever the count.
 */
export async function documentsCard(
  db: DbOrTx,
  actor: Actor,
  subject: { companyId?: string; dealId?: string },
): Promise<Array<DocumentRow & { versions: VersionMeta[]; sends: SendRow[] }>> {
  const where = await documentWhere(db, actor, { ...subject, includeRetired: true });
  if (!where) return [];
  const docs = await db.select().from(documents).where(where).orderBy(desc(documents.updatedAt), desc(documents.id)).limit(200);
  if (docs.length === 0) return [];
  const ids = docs.map((d) => d.id);
  const [versions, sends] = await Promise.all([
    db
      .select(versionColumns)
      .from(documentVersions)
      .leftJoin(users, eq(users.id, documentVersions.createdBy))
      .where(inArray(documentVersions.documentId, ids))
      .orderBy(desc(documentVersions.version)),
    db
      .select({
        id: documentSends.id,
        documentId: documentSends.documentId,
        versionId: documentSends.versionId,
        version: documentVersions.version,
        channel: documentSends.channel,
        recipient: documentSends.recipient,
        contactId: documentSends.contactId,
        email: documentSends.email,
        sentAt: documentSends.sentAt,
        sentBy: documentSends.sentBy,
        sentByName: users.name,
      })
      .from(documentSends)
      .innerJoin(documentVersions, eq(documentVersions.id, documentSends.versionId))
      .leftJoin(users, eq(users.id, documentSends.sentBy))
      .where(inArray(documentSends.documentId, ids))
      .orderBy(desc(documentSends.sentAt)),
  ]);
  const versionsBy = new Map<string, VersionMeta[]>();
  for (const v of versions) {
    const list = versionsBy.get(v.documentId) ?? [];
    list.push(versionMeta(v));
    versionsBy.set(v.documentId, list);
  }
  const sendsBy = new Map<string, SendRow[]>();
  for (const s of sends) {
    const { documentId, ...row } = s;
    const list = sendsBy.get(documentId) ?? [];
    list.push(row);
    sendsBy.set(documentId, list);
  }
  return docs.map((d) => {
    const own = versionsBy.get(d.id) ?? [];
    return {
      id: d.id,
      companyId: d.companyId,
      dealId: d.dealId,
      kind: d.kind,
      kindInferred: d.kindInferred,
      title: d.title,
      audience: d.audience,
      confidential: d.confidential,
      status: d.status,
      latestVersion: own[0] ?? null,
      approvedVersionId: d.approvedVersionId,
      approvedVersion: own.find((v) => v.id === d.approvedVersionId)?.version ?? null,
      sendCount: (sendsBy.get(d.id) ?? []).length,
      source: d.source,
      movedTo: d.libraryPageUrl,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
      versions: own,
      sends: sendsBy.get(d.id) ?? [],
    };
  });
}

/** How much of the profile its card draws at first; the rest is a click away (`/api/client-documents/<version>/text`). */
export const PROFILE_WINDOW = 20_000;

/**
 * The company's profile as its page draws it: the live profile document's
 * latest version, its first `PROFILE_WINDOW` characters and whether there is
 * more (the risk review: the whole text was read on every view of
 * the company). Null when it has none, or when it is confidential and this
 * person may not see it.
 */
export async function companyProfile(db: DbOrTx, actor: Actor, companyId: string) {
  const [doc] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.companyId, companyId), eq(documents.kind, PROFILE_KIND), ne(documents.status, "retired")))
    .limit(1);
  if (!doc) return null;
  if (doc.confidential && !(await seesConfidential(db, actor))) return null;
  // Moved to Library, the profile is read and changed there; this copy is no longer the current one.
  if (doc.libraryPageUrl) return null;
  const [version] = await db
    .select({
      id: documentVersions.id,
      version: documentVersions.version,
      text: sql<string>`substr(${documentVersions.text}, 1, ${PROFILE_WINDOW})`,
      totalChars: documentVersions.textChars,
      createdAt: documentVersions.createdAt,
      createdByName: users.name,
    })
    .from(documentVersions)
    .leftJoin(users, eq(users.id, documentVersions.createdBy))
    .where(and(eq(documentVersions.documentId, doc.id), eq(documentVersions.version, doc.versionCount)))
    .limit(1);
  if (!version) return null;
  const totalChars = version.totalChars ?? 0;
  return {
    documentId: doc.id,
    title: doc.title,
    status: doc.status,
    confidential: doc.confidential,
    version: version.version,
    versionId: version.id,
    createdAt: version.createdAt,
    createdByName: version.createdByName ?? null,
    text: version.text,
    totalChars,
    more: totalChars > PROFILE_WINDOW,
  };
}

/** A version's file name: the one it came with, else its document's title, its number and its text's extension. */
export function versionFileName(title: string, row: { fileName: string | null; contentType: string; version: number }): string {
  const ext = row.contentType === "text/markdown" ? ".md" : row.contentType === "text/plain" ? ".txt" : "";
  return row.fileName ?? `${title.replace(/[^\w.\- ]/g, "_").slice(0, 120) || "document"} v${row.version}${ext}`;
}

/**
 * One version as a download: its stored file, or for text given inline the
 * text itself. Refused like a read when the document is confidential and
 * this person may not see it. The route serves it as an attachment, never
 * inline (a stored HTML or SVG file opened in the page would run as Fennec).
 */
export async function versionDownload(db: DbOrTx, actor: Actor, versionId: string) {
  const [row] = await db
    .select({
      documentId: documentVersions.documentId,
      version: documentVersions.version,
      contentType: documentVersions.contentType,
      fileName: documentVersions.fileName,
      storeKey: documentVersions.storeKey,
      sizeBytes: documentVersions.sizeBytes,
      extraction: documentVersions.extraction,
      credentialFindings: documentVersions.credentialFindings,
    })
    .from(documentVersions)
    .where(eq(documentVersions.id, versionId))
    .limit(1);
  if (!row) throw new RecordError(`No version has the id ${versionId}.`);
  const doc = await visibleDocument(db, actor, row.documentId);
  // The stored text has its credentials replaced; the file is as uploaded, so
  // while the scan found one only an admin takes the file away.
  if (row.storeKey && row.credentialFindings?.length && actor.role !== "admin") {
    throw new RecordError("This version's file holds what looks like a credential, so only a manager can download it. Its text, with the credential removed, reads as usual.");
  }
  const fileName = versionFileName(doc.title, row);
  if (row.storeKey) {
    return { fileName, contentType: row.contentType, sizeBytes: row.sizeBytes, bytes: null as Buffer | null, storeKey: row.storeKey };
  }
  const [text] = await db.select({ text: documentVersions.text }).from(documentVersions).where(eq(documentVersions.id, versionId)).limit(1);
  return { fileName, contentType: row.contentType, sizeBytes: row.sizeBytes, bytes: Buffer.from(text?.text ?? "", "utf8"), storeKey: null as string | null };
}

