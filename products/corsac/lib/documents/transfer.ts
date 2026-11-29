import { and, eq, inArray, sql } from "drizzle-orm";
import { recordAdminEvent } from "@/lib/auth/agents";
import type { DbOrTx } from "@/lib/db/client";
import { documents, users } from "@/lib/db/schema";
import { deriveStatus } from "@/lib/lifecycle";

/**
 * Hand named documents to an agent (0033), for `scripts/transfer-documents.ts`.
 *
 * Exists for one moment: switching an integration from a person's key to the
 * organisation service identity's. A key reaches its creator's documents, so
 * drafts the integration made with the person's key (and still has to read
 * and send) would be stranded the moment the key is swapped. Handing them to
 * the agent first keeps them reachable.
 *
 * Only documents, never templates: a template the agent should use is shared
 * with the organisation instead, and stays its owner's to edit. The owner
 * change is not written to the document's audit chain (legal evidence about
 * the signing, `setDocumentVisibility`'s rule); one `admin_events` row per
 * document records who handed it over, from whom, to which agent.
 */

export type TransferOutcome = "moved" | "would_move" | "already_theirs" | "not_a_document" | "not_found";

export interface TransferLine {
  id: string;
  title: string | null;
  status: string | null;
  fromUserId: string | null;
  outcome: TransferOutcome;
}

export class TransferRefused extends Error {}

/** Resolve a user by id or address, case-insensitively, the way the operator types it. */
async function findUser(db: DbOrTx, ref: string) {
  const [row] = await db
    .select()
    .from(users)
    .where(ref.startsWith("usr_") ? eq(users.id, ref) : sql`lower(${users.email}) = ${ref.trim().toLowerCase()}`)
    .limit(1);
  return row ?? null;
}

/**
 * Plan the hand-over, or with `apply` make it. A dry run writes nothing. The
 * actor must be an active admin and the target an active agent; anything else
 * refuses before a document is read.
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
