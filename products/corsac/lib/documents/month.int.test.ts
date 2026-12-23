import { inArray } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { documents } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { documentsMonth } from "./month";

const made: string[] = [];
const doc = async (over: Partial<typeof documents.$inferInsert> = {}) => {
  const id = newId("doc");
  await db.insert(documents).values({ id, kind: "document", title: "Engagement letter", sentAt: new Date(), ...over });
  made.push(id);
};
const out = async () => (await documentsMonth(db)).out_for_signature!.now.count;
afterAll(async () => { await db.delete(documents).where(inArray(documents.id, made)); });

it("counts a sent document that can still be signed, and nothing else", async () => {
  const before = await out();
  const [now, later] = [new Date(), new Date(Date.now() + 86_400_000)];
  await doc();
  await doc({ expiresAt: later });
  for (const over of [{ sentAt: null }, { completedAt: now }, { declinedAt: now }, { voidedAt: now }, { deletedAt: now }, { archivedAt: now }, { expiresAt: new Date(now.getTime() - 1000) }, { testMode: true }, { kind: "template" }]) await doc(over);
  expect(await out() - before).toBe(2);
});
