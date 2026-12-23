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

interface AccessMeta {
  ip?: string;
  userAgent?: string;
}

/**
 * The page and its download routes share one bucket. Check it before resolving the token, so a grinder never
 * reaches the database.
 */
export function vtokenRateLimited(ip: string | undefined): boolean {
  return !rateLimit("vtoken-ip", ip ?? "unknown", { max: 30, windowMs: 60_000 });
}

/** Call it on every verify-surface page load and download. */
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
  outcomeReason: string | null;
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

/** The row whose active window covers the seal time (rows come oldest first), else the active one. */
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
 * Null is a 404. Records one `verified` access_log row a load. The view shows who acted but never IP or user
 * agent: those are in the chain export.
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
  sourceSha256: string | null; // source PDF digest: the first half of every presented-state hash
  digestRecipe: string; // how a third party recomputes each anchor's imprint
  chainOk: boolean;
  presentedStateOk: boolean;
  events: {
    seq: number;
    type: string;
    ts: string;
    actorName: string | null;
    actorEmail: string | null;
    canonicalBytes: string; // base64: the exact hashed bytes
    prevHash: string;
    eventHash: string;
  }[];
  anchors: { seq: number; headHash: string; tsaUrl: string; tst: string; createdAt: string }[];
}

/**
 * Exact canonical bytes, so a third party can recompute eventHash = sha256(prevHash bytes || canonicalBytes)
 * without this system. `sourceSha256` is there because presentedStateHash is
 * sha256("<sourceSha256>:<canonicalized values>").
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

