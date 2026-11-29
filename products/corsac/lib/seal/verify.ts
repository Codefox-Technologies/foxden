import "reflect-metadata"; // @peculiar/x509 (tsyringe) needs a Reflect polyfill loaded first
import { asc, desc, eq } from "drizzle-orm";
import * as x509 from "@peculiar/x509";
import { genesisHash, verifyChain } from "@/lib/audit/log";
import type { DbOrTx } from "@/lib/db/client";
import { accessLog, artifactRevisions, auditEvents, chainAnchors, documents } from "@/lib/db/schema";
import {
  type ArtifactRevisionRow,
  listRevisions,
  resolveVtoken,
  type TimestampStatus,
  timestampStatusOf,
} from "@/lib/documents/queries";
import { verifyPresentedState } from "@/lib/documents/presented-state";
import { newId } from "@/lib/ids";
import { deriveStatus, type DocumentStatus } from "@/lib/lifecycle";
import { rateLimit } from "@codefox/shared/http/rate-limit";
import { listSealCertificates, type SealCertRow } from "./certs";

/**
 * The public verify surface (spec §6/§10): the vtoken page's data loader,
 * the machine-verifiable chain export, and the access_log trail every
 * page load and download leaves behind.
 */

export interface AccessMeta {
  ip?: string;
  userAgent?: string;
}

/**
 * One per-IP budget across the whole public vtoken surface — the page and
 * its three download routes share the bucket (spec §11). Callers check it
 * BEFORE resolving the token, so a grinder never reaches the database.
 */
export function vtokenRateLimited(ip: string | undefined): boolean {
  return !rateLimit("vtoken-ip", ip ?? "unknown", { max: 30, windowMs: 60_000 });
}

/** Every verify-surface page load and download leaves an access_log row. */
export async function recordAccess(
  dbx: DbOrTx,
  documentId: string,
  type: "downloaded" | "verified",
  meta: AccessMeta = {},
): Promise<void> {
  await dbx.insert(accessLog).values({
    id: newId("acc"),
    documentId,
    type,
    ip: meta.ip ?? null,
    userAgent: meta.userAgent ?? null,
  });
}

/** Highest-numbered artifact revision — what a verifier should download. */
export async function latestRevision(
  dbx: DbOrTx,
  documentId: string,
): Promise<ArtifactRevisionRow | null> {
  const [row] = await dbx
    .select()
    .from(artifactRevisions)
    .where(eq(artifactRevisions.documentId, documentId))
    .orderBy(desc(artifactRevisions.revision))
    .limit(1);
  return row ?? null;
}

export interface VerifyView {
  documentId: string;
  title: string;
  status: DocumentStatus;
  outcomeReason: string | null; // decline/void reason
  testMode: boolean;
  revisions: ArtifactRevisionRow[];
  seal: { commonName: string; fingerprintSha256: string } | null;
  timestampStatus: TimestampStatus;
  chainOk: boolean;
  presentedStateOk: boolean;
  hasCertificate: boolean;
  events: { seq: number; type: string; ts: Date; actorName: string | null; actorEmail: string | null; eventHash: string }[];
}

function commonNameOf(pem: string): string {
  try {
    const cert = new x509.X509Certificate(pem);
    return cert.subjectName.getField("CN")[0] ?? cert.subject;
  } catch {
    return "(unparseable certificate)";
  }
}

/**
 * The certificate a seal at `sealedAt` was signed with: the row whose
 * active window covers the seal time (rows come oldest-first). Falls back
 * to the active row so the page never goes blank over bookkeeping drift.
 */
function certAtSeal(rows: SealCertRow[], sealedAt: Date | null): SealCertRow | null {
  if (rows.length === 0) return null;
  const active = rows.find((r) => r.activeTo === null) ?? rows[rows.length - 1];
  if (!sealedAt) return active;
  const covering = rows.filter(
    (r) => r.activeFrom <= sealedAt && (r.activeTo === null || r.activeTo >= sealedAt),
  );
  return covering[covering.length - 1] ?? active;
}

/**
 * Everything the public verify page shows for a vtoken, or null (→ 404).
 * Records the `verified` access_log row — one page load, one row. The
 * view carries actor identity but never IP/UA (spec: the full bytes live
 * in the chain export, which the entitled holder can download).
 */
export async function loadVerifyView(
  dbx: DbOrTx,
  vtoken: string,
  meta: AccessMeta = {},
): Promise<VerifyView | null> {
  const doc = await resolveVtoken(dbx, vtoken);
  if (!doc) return null;
  await recordAccess(dbx, doc.id, "verified", meta);

  const revisions = await listRevisions(dbx, doc.id);
  const events = await dbx
    .select({
      seq: auditEvents.seq,
      type: auditEvents.type,
      ts: auditEvents.createdAt,
      actorName: auditEvents.actorName,
      actorEmail: auditEvents.actorEmail,
      eventHash: auditEvents.eventHash,
      payload: auditEvents.payload,
    })
    .from(auditEvents)
    .where(eq(auditEvents.documentId, doc.id))
    .orderBy(asc(auditEvents.seq));

  const status = deriveStatus(doc);
  let outcomeReason: string | null = null;
  if (status === "declined" || status === "voided") {
    const terminal = events.find((e) => e.type === status);
    outcomeReason = (terminal?.payload as { reason?: string } | undefined)?.reason ?? null;
  }

  const sealedAt = revisions.find((r) => r.revision === 1)?.createdAt ?? null;
  const sealRow = certAtSeal(await listSealCertificates(dbx), sealedAt);
  const chain = await verifyChain(dbx, doc.id);
  const presented = await verifyPresentedState(dbx, doc.id);

  return {
    documentId: doc.id,
    title: doc.title,
    status,
    outcomeReason,
    testMode: doc.testMode,
    revisions,
    seal: sealRow
      ? { commonName: commonNameOf(sealRow.certificatePem), fingerprintSha256: sealRow.fingerprintSha256 }
      : null,
    timestampStatus: await timestampStatusOf(dbx, doc, revisions),
    chainOk: chain.ok,
    presentedStateOk: presented.ok,
    hasCertificate: doc.certificateFileKey !== null,
    events: events.map(({ payload: _payload, ...e }) => e),
  };
}

export interface ChainExport {
  documentId: string;
  genesisHash: string;
  sourceSha256: string | null; // source PDF digest — the first half of every presented-state hash
  digestRecipe: string; // how a third party recomputes each anchor's TST imprint
  chainOk: boolean;
  presentedStateOk: boolean;
  events: {
    seq: number;
    type: string;
    ts: string;
    actorName: string | null;
    actorEmail: string | null;
    canonicalBytes: string; // base64 — the exact hashed bytes
    prevHash: string;
    eventHash: string;
  }[];
  anchors: { seq: number; headHash: string; tsaUrl: string; tst: string; createdAt: string }[];
}

/**
 * The machine-verifiable evidence export (spec §7): every event's exact
 * canonical bytes (base64) plus the hash chain, so a third party can
 * recompute eventHash = sha256(prevHash bytes || canonicalBytes) with no
 * access to this system. Anchors carry their full RFC 3161 tokens.
 *
 * `sourceSha256` rides along because presentedStateHash (spec §12.4) is
 * sha256("<sourceSha256>:<canonicalized values>") — without it a third party
 * can only echo `presentedStateOk` instead of re-deriving it.
 */
export async function buildChainExport(dbx: DbOrTx, documentId: string): Promise<ChainExport> {
  const events = await dbx
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.documentId, documentId))
    .orderBy(asc(auditEvents.seq));
  const anchors = await dbx
    .select()
    .from(chainAnchors)
    .where(eq(chainAnchors.documentId, documentId))
    .orderBy(asc(chainAnchors.seq));
  const chain = await verifyChain(dbx, documentId);
  const presented = await verifyPresentedState(dbx, documentId);
  const [doc] = await dbx
    .select({ sourceSha256: documents.sourceSha256 })
    .from(documents)
    .where(eq(documents.id, documentId));
  return {
    documentId,
    genesisHash: genesisHash(documentId),
    sourceSha256: doc?.sourceSha256 ?? null,
    digestRecipe: "anchor TST messageImprint = SHA-256 over the raw bytes of hex-decoded headHash",
    chainOk: chain.ok,
    presentedStateOk: presented.ok,
    events: events.map((e) => ({
      seq: e.seq,
      type: e.type,
      ts: e.createdAt.toISOString(),
      actorName: e.actorName,
      actorEmail: e.actorEmail,
      canonicalBytes: Buffer.from(e.canonicalBytes).toString("base64"),
      prevHash: e.prevHash,
      eventHash: e.eventHash,
    })),
    anchors: anchors.map((a) => ({
      seq: a.seq,
      headHash: a.headHash,
      tsaUrl: a.tsaUrl,
      tst: Buffer.from(a.tst).toString("base64"),
      createdAt: a.createdAt.toISOString(),
    })),
  };
}

/**
 * A complete content-disposition value for a free-text filename. Node's
 * fetch Response rejects header values with code points > 0xFF, so the
 * quoted `filename` is ASCII-folded (non-ASCII and control chars → "_",
 * quotes/backslashes stripped) and the real name rides in an RFC 5987
 * `filename*=UTF-8''…` parameter every modern client prefers.
 */
function contentDisposition(type: "attachment" | "inline", filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "");
  // RFC 5987 value-chars: encodeURIComponent, then also escape ' ( ) *
  // (legal in URIs but not attr-chars; ' delimits the production itself).
  const utf8 = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

export function attachmentDisposition(filename: string): string {
  return contentDisposition("attachment", filename);
}

/** Same header-safe encoding with `inline` — for in-browser preview routes. */
export function inlineDisposition(filename: string): string {
  return contentDisposition("inline", filename);
}
