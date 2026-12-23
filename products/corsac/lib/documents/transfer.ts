import { and, eq, inArray, sql } from "drizzle-orm";
import { recordAdminEvent } from "@/lib/auth/agents";
import type { DbOrTx } from "@/lib/db/client";
import { documents, users } from "@/lib/db/schema";
import { deriveStatus } from "@/lib/lifecycle";

/**
 * For switching an integration from a person's key to an agent's: a key reaches only its creator's documents,
 * so the drafts the old key made would be stranded. Documents only, never templates. The owner change is not
 * written to the audit chain; one `admin_events` row per document records it.
 */

type TransferOutcome = "moved" | "would_move" | "already_theirs" | "not_a_document" | "not_found";

interface TransferLine {
  id: string;
  title: string | null;
  status: string | null;
  fromUserId: string | null;
  outcome: TransferOutcome;
}

export class TransferRefused extends Error {}

/** By id or address, case-insensitively. */
async function findUser(db: DbOrTx, ref: string) {
  const [row] = await db
    .select()
    .from(users)
    .where(ref.startsWith("usr_") ? eq(users.id, ref) : sql`lower(${users.email}) = ${ref.trim().toLowerCase()}`)
    .limit(1);
  return row ?? null;
}

/**
 * A dry run unless `apply`. The actor must be an active admin and the target an active agent, checked before a
 * document is read.
 */
export async function transferDocumentsToAgent(
  db: DbOrTx,
  input: { to: string; by: string; documentIds: string[]; apply: boolean },
): Promise<{ agentId: string; lines: TransferLine[] }> {
  return db.transaction(async (tx) => {
    const actor = await findUser(tx, input.by);
    if (!actor || actor.role !== "admin" || actor.kind !== "person" || actor.deactivatedAt) {
      throw new TransferRefused(`${input.by} is not an active manager`);
    }
    const agent = await findUser(tx, input.to);
    if (!agent || agent.kind !== "agent" || agent.deactivatedAt) {
      throw new TransferRefused(`${input.to} is not an active agent: documents are handed only to an agent`);
    }
    const ids = [...new Set(input.documentIds)];
    const rows = ids.length ? await tx.select().from(documents).where(inArray(documents.id, ids)) : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const lines: TransferLine[] = [];
    for (const id of ids) {
      const doc = byId.get(id);
      if (!doc || doc.deletedAt) {
        lines.push({ id, title: null, status: null, fromUserId: null, outcome: "not_found" });
        continue;
      }
      const line = { id, title: doc.title, status: deriveStatus(doc), fromUserId: doc.ownerId };
      if (doc.kind !== "document") lines.push({ ...line, outcome: "not_a_document" });
      else if (doc.ownerId === agent.id) lines.push({ ...line, outcome: "already_theirs" });
      else if (!input.apply) lines.push({ ...line, outcome: "would_move" });
      else {
        await tx
          .update(documents)
          .set({ ownerId: agent.id })
          .where(and(eq(documents.id, id), eq(documents.kind, "document")));
        await recordAdminEvent(tx, {
          actorUserId: actor.id,
          action: "document.transferred_to_agent",
          subjectId: id,
          detail: { fromUserId: doc.ownerId, toUserId: agent.id },
        });
        lines.push({ ...line, outcome: "moved" });
      }
    }
    return { agentId: agent.id, lines };
  });
}

/** Sent, and not completed, declined, voided or deleted. */
const outForSignature = (ownerId: string) =>
  and(
    eq(documents.ownerId, ownerId),
    eq(documents.kind, "document"),
    sql`${documents.sentAt} is not null and ${documents.completedAt} is null and ${documents.declinedAt} is null and ${documents.voidedAt} is null and ${documents.deletedAt} is null`,
  );

export async function documentsOutFor(db: DbOrTx, ownerId: string): Promise<{ count: number; private: number }> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int`, private: sql<number>`(count(*) filter (where ${documents.visibility} = 'private'))::int` })
    .from(documents)
    .where(outForSignature(ownerId));
  return row ?? { count: 0, private: 0 };
}

/**
 * Documents only. The owner change stays out of the audit chain; one `admin_events` row per document records
 * it (`by` is null when Admin did it). A private document stays with its author. Nothing is sent to a signer.
 */
export async function handOverDocuments(db: DbOrTx, input: { from: string; to: string; by: string | null }): Promise<{ moved: number; private: number }> {
  return db.transaction(async (tx) => {
    const rows = await tx.select({ id: documents.id, visibility: documents.visibility }).from(documents).where(outForSignature(input.from)).for("update");
    const open = rows.filter((row) => row.visibility !== "private");
    for (const doc of open) {
      await tx.update(documents).set({ ownerId: input.to }).where(eq(documents.id, doc.id));
      await recordAdminEvent(tx, { actorUserId: input.by, action: "document.handed_over", subjectId: doc.id, detail: { fromUserId: input.from, toUserId: input.to } });
    }
    return { moved: open.length, private: rows.length - open.length };
  });
}
