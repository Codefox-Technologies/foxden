import { createHash } from "node:crypto";
import { asc, desc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { isUniqueViolation } from "@codefox/shared/http/action";
import { auditEvents } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { canonicalize, type JsonValue } from "./canonical";
import { eventPayloadSchemas, type EventType } from "./events";

/** Who an event is attributed to. Every field maps to an audit_events column. */
export interface EventActor {
  name?: string;
  email?: string;
  authMethod?: string;
  ip?: string;
  userAgent?: string;
}

export interface AppendEventInput {
  documentId: string;
  type: EventType;
  payload: Record<string, unknown>;
  actor?: EventActor;
  presentedStateHash?: string;
}

export function genesisHash(documentId: string): string {
  return createHash("sha256").update(documentId).digest("hex");
}

/** Exported so an offline verifier reuses this rule instead of restating it. */
export function canonicalEventBytes(x: {
  documentId: string; seq: number; type: string; ts: string;
  actorName: string | null; actorEmail: string | null; authMethod: string | null;
  ip: string | null; userAgent: string | null; presentedStateHash: string | null;
  payload: Record<string, unknown>;
}): Buffer {
  return Buffer.from(canonicalize(x as unknown as JsonValue), "utf8");
}

/** Exported so an offline verifier reuses this rule instead of restating it. */
export function hashEvent(prevHashHex: string, canonicalBytes: Buffer): string {
  return createHash("sha256")
    .update(Buffer.concat([Buffer.from(prevHashHex, "hex"), canonicalBytes]))
    .digest("hex");
}

export async function chainHead(dbx: DbOrTx, documentId: string) {
  const [row] = await dbx.select({ seq: auditEvents.seq, eventHash: auditEvents.eventHash })
    .from(auditEvents).where(eq(auditEvents.documentId, documentId))
    .orderBy(desc(auditEvents.seq)).limit(1);
  return row ?? null;
}

// Works inside a caller's transaction (DbOrTx) — never opens one of its own.
// Per-document serialization comes from the (document_id, seq) unique index:
// a losing concurrent insert retries against the new head.
export async function appendEvent(dbx: DbOrTx, input: AppendEventInput) {
  // Project the payload onto its JSON image before validation and hashing —
  // exactly what jsonb storage keeps (the driver serializes via JSON.stringify).
  // Drops undefined-valued keys at every depth, so the canonical bytes are
  // always valid JSON and can never diverge from the stored jsonb.
  const payload = JSON.parse(JSON.stringify(input.payload)) as Record<string, unknown>;
  eventPayloadSchemas[input.type].parse(payload);
  for (let attempt = 0; attempt < 3; attempt++) {
    const head = await chainHead(dbx, input.documentId);
    const seq = (head?.seq ?? 0) + 1;
    const prevHash = head?.eventHash ?? genesisHash(input.documentId);
    const ts = new Date();
    const record = {
      documentId: input.documentId, seq, type: input.type,
      ts: ts.toISOString(),
      actorName: input.actor?.name ?? null, actorEmail: input.actor?.email ?? null,
      authMethod: input.actor?.authMethod ?? null,
      ip: input.actor?.ip ?? null, userAgent: input.actor?.userAgent ?? null,
      presentedStateHash: input.presentedStateHash ?? null,
      payload,
    };
    const canonicalBytes = canonicalEventBytes(record);
    const eventHash = hashEvent(prevHash, canonicalBytes);
    try {
      const id = newId("evt");
      // Wrap the insert in a SAVEPOINT (nested transaction). Callers pass a Tx,
      // where a 23505 on (document_id, seq) would otherwise abort the whole
      // outer transaction — the next attempt's chainHead read then fails with
      // 25P02 and the retry throws, so the "retries against the new head"
      // promise was dead. The savepoint contains the violation; only this
      // attempt rolls back, and the loop re-reads the head and tries again.
      return await dbx.transaction(async (sp) => {
        await sp.insert(auditEvents).values({
          id, documentId: input.documentId, seq, type: input.type,
          payload, canonicalBytes,
          actorName: record.actorName, actorEmail: record.actorEmail,
          authMethod: record.authMethod, ip: record.ip, userAgent: record.userAgent,
          presentedStateHash: record.presentedStateHash,
          prevHash, eventHash, createdAt: ts, // createdAt === hashed ts, byte-for-byte reconstructible
        });
        return { id, seq, eventHash };
      });
    } catch (e) {
      if (attempt === 2 || !isUniqueViolation(e)) throw e;
    }
  }
  throw new Error("unreachable");
}

export async function verifyChain(dbx: DbOrTx, documentId: string) {
  const rows = await dbx.select().from(auditEvents)
    .where(eq(auditEvents.documentId, documentId)).orderBy(asc(auditEvents.seq));
  let prev = genesisHash(documentId);
  for (const row of rows) {
    const expected = hashEvent(prev, row.canonicalBytes);
    if (row.prevHash !== prev || row.eventHash !== expected)
      return { ok: false as const, brokenAtSeq: row.seq };
    prev = row.eventHash;
  }
  return { ok: true as const };
}
