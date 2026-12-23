import { eq } from "drizzle-orm";
import type { HandOverAnswer, Holdings } from "@codefox/shared/contracts/hand-over.ts";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { documentsOutFor, handOverDocuments } from "@/lib/documents/transfer";
import { removals } from "./feed";

/** A private document is counted, and stays with its owner. */

async function person(db: DbOrTx, userId: string) {
  const [row] = await db.select({ id: users.id, kind: users.kind, deactivatedAt: users.deactivatedAt }).from(users).where(eq(users.id, userId)).limit(1);
  return row ?? null;
}

export async function holdingsOf(db: DbOrTx, userId: string): Promise<Holdings | null> {
  const who = await person(db, userId);
  if (!who) return null;
  const out = await documentsOutFor(db, userId);
  // Still on though Admin removed them: the last admin, whom the fold keeps (`people-from-admin.ts`).
  const kept = !who.deactivatedAt && ((await removals().catch(() => null))?.has(userId) ?? false);
  return { person: who.deactivatedAt ? "off" : kept ? "kept" : "on", holdings: [{ kind: "documents", count: out.count, private: out.private, left: null }] };
}

export async function handOver(db: DbOrTx, input: { person: string; to: string; by: string | null }): Promise<HandOverAnswer["moved"] | { error: "unknown_receiver" }> {
  const to = await person(db, input.to);
  if (!to || to.deactivatedAt || to.kind !== "person") return { error: "unknown_receiver" };
  const by = input.by && (await person(db, input.by)) ? input.by : null;
  const result = await handOverDocuments(db, { from: input.person, to: input.to, by });
  return [{ kind: "documents", moved: result.moved, private: result.private, left: 0, reason: null }];
}
