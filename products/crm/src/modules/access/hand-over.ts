import { eq } from "drizzle-orm";
import type { HandOverAnswer, Holdings } from "@codefox/shared/contracts/hand-over.ts";
import type { DbOrTx } from "@/db/client";
import { users } from "@/db/schema";
import { handOverRecords, heldBy } from "@/modules/bulk/service";
import { removals } from "./feed";

/** Everything a person holds can be handed on: opportunities, leads and tasks have no private kind here. */

async function person(db: DbOrTx, userId: string) {
  const [row] = await db.select({ id: users.id, disabledAt: users.disabledAt, kind: users.kind }).from(users).where(eq(users.id, userId)).limit(1);
  return row ?? null;
}

export async function holdingsOf(db: DbOrTx, userId: string): Promise<Holdings | null> {
  const who = await person(db, userId);
  if (!who) return null;
  const held = await heldBy(db, userId);
  // Still on though Admin removed them: the last admin, whom the fold keeps (`people-from-admin.ts`).
  const kept = !who.disabledAt && ((await removals().catch(() => null))?.has(userId) ?? false);
  return {
    person: who.disabledAt ? "off" : kept ? "kept" : "on",
    holdings: (["deals", "leads", "tasks"] as const).map((kind) => ({ kind, count: held[kind].length, private: 0, left: null })),
  };
}

export async function handOver(db: DbOrTx, input: { person: string; to: string; by: string | null }): Promise<HandOverAnswer["moved"] | { error: "unknown_receiver" }> {
  const to = await person(db, input.to);
  if (!to || to.disabledAt || to.kind !== "person") return { error: "unknown_receiver" };
  // The Owner's name goes on the record only when it is an account here.
  const actorUserId = input.by && (await person(db, input.by)) ? input.by : null;
  const moved = await db.transaction((tx) => handOverRecords(tx, { fromUserId: input.person, toUserId: input.to, actorUserId }));
  return (["deals", "leads", "tasks"] as const).map((kind) => ({ kind, moved: moved[kind].done, private: 0, left: moved[kind].refused, reason: null }));
}
