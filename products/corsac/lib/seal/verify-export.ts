import { createHash } from "node:crypto";
import { canonicalEventBytes, genesisHash, hashEvent } from "@/lib/audit/log";
import { eventPayloadSchemas, type EventType } from "@/lib/audit/events";
import { presentedStateHash } from "@/lib/documents/presented-state";
import { verifyTimestampToken } from "@/lib/seal/tsa";
import type { ChainExport } from "@/lib/seal/verify";

/**
 * No database and no network: every import above is pure or type-only, so this runs on a machine that has
 * never seen a Corsac instance. The hash rules come from `lib/audit/log.ts`: a verifier that restated them
 * would verify its own copy. It does not check the CAdES seal on the PDF.
 */

interface HashedRecord {
  documentId: string;
  seq: number;
  type: string;
  ts: string;
  actorName: string | null;
  actorEmail: string | null;
  authMethod: string | null;
  ip: string | null;
  userAgent: string | null;
  presentedStateHash: string | null;
  payload: Record<string, unknown>;
}

interface ExportVerification {
  ok: boolean;
  documentId: string;
  eventCount: number;
  chain: { ok: true } | { ok: false; seq: number | null; reason: string };
  presentedState:
    | { ok: true; checked: number }
    | { ok: false; seq: number | null; reason: string };
  anchors: { seq: number; ok: boolean; genTime: string; failures: string[] }[];
}

function decodeRecord(canonicalBytes: Buffer): HashedRecord {
  const record = JSON.parse(canonicalBytes.toString("utf8")) as HashedRecord;
  if (!record || typeof record !== "object") throw new Error("canonicalBytes is not a JSON object");
  return record;
}

/**
 * Each event three ways: the exported columns match the hashed bytes, the bytes re-canonicalize to themselves
 * (RFC 8785), and the hash chains. Reports the first bad `seq`.
 */
function verifyEvents(x: ChainExport): ExportVerification["chain"] {
  if (genesisHash(x.documentId) !== x.genesisHash)
    return { ok: false, seq: null, reason: "genesisHash is not sha256(documentId)" };
  let prev = x.genesisHash;
  let expectedSeq = 1;
  for (const e of x.events) {
    const bytes = Buffer.from(e.canonicalBytes, "base64");
    let record: HashedRecord;
    try {
      record = decodeRecord(bytes);
    } catch (err) {
      return { ok: false, seq: e.seq, reason: `canonicalBytes: ${(err as Error).message}` };
    }
    if (e.seq !== expectedSeq)
      return { ok: false, seq: e.seq, reason: `seq gap: expected ${expectedSeq}` };
    if (
      record.documentId !== x.documentId ||
      record.seq !== e.seq ||
      record.type !== e.type ||
      record.ts !== e.ts ||
      record.actorName !== e.actorName ||
      record.actorEmail !== e.actorEmail
    )
      return { ok: false, seq: e.seq, reason: "exported columns disagree with the hashed bytes" };
    if (!canonicalEventBytes(record).equals(bytes))
      return { ok: false, seq: e.seq, reason: "canonicalBytes are not RFC 8785 canonical" };
    const schema = eventPayloadSchemas[record.type as EventType];
    if (!schema) return { ok: false, seq: e.seq, reason: `unknown event type ${record.type}` };
    const parsed = schema.safeParse(record.payload);
    if (!parsed.success)
      return { ok: false, seq: e.seq, reason: `payload: ${parsed.error.issues[0]?.message}` };
    if (e.prevHash !== prev)
      return { ok: false, seq: e.seq, reason: "prevHash does not match the previous eventHash" };
    if (hashEvent(e.prevHash, bytes) !== e.eventHash)
      return { ok: false, seq: e.seq, reason: "eventHash is not sha256(prevHash || canonicalBytes)" };
    prev = e.eventHash;
    expectedSeq++;
  }
  return { ok: true };
}

/** Must follow the same rule as `recomputeFromLog`. */
function verifyPresented(x: ChainExport): ExportVerification["presentedState"] {
  const records = x.events.map((e) => ({
    seq: e.seq,
    record: decodeRecord(Buffer.from(e.canonicalBytes, "base64")),
  }));
  if (records.every((e) => e.record.presentedStateHash === null)) return { ok: true, checked: 0 };
  if (x.sourceSha256 === null)
    return { ok: false, seq: null, reason: "export carries no sourceSha256" };

  const values: Record<string, string> = {};
  let checked = 0;
  for (const e of records) {
    const { record } = e;
    if (record.type === "field_completed") {
      const { fieldId, value } = record.payload as { fieldId: string; value?: string };
      if (typeof value !== "string")
        return { ok: false, seq: e.seq, reason: "field_completed has no value" };
      values[fieldId] = value;
    } else if (record.type === "field_cleared") {
      delete values[(record.payload as { fieldId: string }).fieldId];
    }
    if (record.presentedStateHash === null) continue;
    if (presentedStateHash(x.sourceSha256, values) !== record.presentedStateHash)
      return { ok: false, seq: e.seq, reason: "recomputed presented state does not match" };
    checked++;
  }
  return { ok: true, checked };
}

/** Per the export's own `digestRecipe`: SHA-256 over the hex-decoded headHash. */
async function verifyAnchors(x: ChainExport): Promise<ExportVerification["anchors"]> {
  const heads = new Map(x.events.map((e) => [e.seq, e.eventHash]));
  const out: ExportVerification["anchors"] = [];
  for (const a of x.anchors) {
    if (heads.get(a.seq) !== a.headHash) {
      out.push({
        seq: a.seq,
        ok: false,
        genTime: "",
        failures: [`headHash does not match the event at seq ${a.seq}`],
      });
      continue;
    }
    const digest = createHash("sha256").update(Buffer.from(a.headHash, "hex")).digest();
    const r = await verifyTimestampToken(Buffer.from(a.tst, "base64"), digest);
    out.push({ seq: a.seq, ok: r.ok, genTime: r.genTime.toISOString(), failures: r.failures });
  }
  return out;
}

export async function verifyChainExport(x: ChainExport): Promise<ExportVerification> {
  const chain = verifyEvents(x);
  const presentedState = chain.ok
    ? verifyPresented(x)
    : ({ ok: false, seq: null, reason: "not checked: the chain is broken" } as const);
  const anchors = await verifyAnchors(x);
  return {
    ok: chain.ok && presentedState.ok && anchors.every((a) => a.ok),
    documentId: x.documentId,
    eventCount: x.events.length,
    chain,
    presentedState,
    anchors,
  };
}
