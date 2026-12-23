import { and, eq } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, Tx } from "@/lib/db/client";
import { studioDrafts, type StudioDraftKind, type StudioUsedAs } from "@/lib/db/schema";

/** In the same transaction as the thing it went into: a draft is never used twice, and a failure leaves it ready. */
export async function markUsed(tx: Tx, by: Pick<User, "id">, draftId: string, usedAs: StudioUsedAs, meta: Record<string, string | number | boolean | null> = {}): Promise<typeof studioDrafts.$inferSelect> {
  const [used] = await tx.update(studioDrafts).set({ state: "used", usedAs, usedAt: new Date(), updatedAt: new Date() }).where(eq(studioDrafts.id, draftId)).returning();
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "studio.draft_used", targetType: "studio_draft", targetId: draftId, meta: { as: usedAs.kind, target: usedAs.id, ...meta } });
  return used!;
}

/**
 * It only marks, after the editor's save succeeded, and is idempotent: a draft already used, someone else's, or of
 * another kind is left as it is.
 */
export async function markUsedFromEditor(db: Db, by: Pick<User, "id">, draftId: unknown, into: StudioUsedAs, kind: StudioDraftKind): Promise<boolean> {
  if (typeof draftId !== "string" || !draftId) return false;
  return db.transaction(async (tx) => {
    const [draft] = await tx
      .select({ id: studioDrafts.id })
      .from(studioDrafts)
      .where(and(eq(studioDrafts.id, draftId), eq(studioDrafts.madeFor, by.id), eq(studioDrafts.state, "ready"), eq(studioDrafts.kind, kind)))
      .for("update")
      .limit(1);
    if (!draft) return false;
    await markUsed(tx, by, draft.id, into, { via: "editor" });
    return true;
  });
}
