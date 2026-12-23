import { afterAll, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { adminEvents, documents, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { documentsOutFor, handOverDocuments } from "./transfer";

/**
 * Only what is still waiting moves, a private document stays with its author, and a second ask moves nothing
 * more.
 */

const made = { users: [] as string[], docs: [] as string[] };

async function user(name: string) {
  const id = newId("usr");
  await db.insert(users).values({ id, email: `${name}-${id}@handover.test`, name, role: "member" });
  made.users.push(id);
  return id;
}

async function doc(ownerId: string, over: Partial<typeof documents.$inferInsert> = {}) {
  const id = newId("doc");
  await db.insert(documents).values({ id, kind: "document", title: "Engagement letter", ownerId, visibility: "admins", sentAt: new Date(), ...over });
  made.docs.push(id);
  return id;
}

afterAll(async () => {
  if (made.docs.length) {
    await db.delete(adminEvents).where(inArray(adminEvents.subjectId, made.docs));
    await db.delete(documents).where(inArray(documents.id, made.docs));
  }
  if (made.users.length) await db.delete(users).where(inArray(users.id, made.users));
});

it("moves what is waiting for signature, and leaves private, finished, unsent and deleted documents and templates alone", async () => {
  const [sam, ann] = [await user("sam"), await user("ann")];
  const waiting = [await doc(sam), await doc(sam, { visibility: "org" })];
  const stays = {
    private: await doc(sam, { visibility: "private" }),
    draft: await doc(sam, { sentAt: null }),
    completed: await doc(sam, { completedAt: new Date() }),
    voided: await doc(sam, { voidedAt: new Date() }),
    deleted: await doc(sam, { deletedAt: new Date() }),
    template: await doc(sam, { kind: "template" }),
  };
  expect(await documentsOutFor(db, sam)).toEqual({ count: 3, private: 1 });

  expect(await handOverDocuments(db, { from: sam, to: ann, by: null })).toEqual({ moved: 2, private: 1 });
  const owner = async (id: string) => (await db.select({ ownerId: documents.ownerId }).from(documents).where(eq(documents.id, id)))[0]!.ownerId;
  for (const id of waiting) expect(await owner(id)).toBe(ann);
  for (const id of Object.values(stays)) expect(await owner(id)).toBe(sam);
  const events = await db.select({ action: adminEvents.action, actor: adminEvents.actorUserId, detail: adminEvents.detail }).from(adminEvents).where(inArray(adminEvents.subjectId, made.docs));
  expect(events).toHaveLength(2);
  expect(events[0]).toEqual({ action: "document.handed_over", actor: null, detail: { fromUserId: sam, toUserId: ann } });

  expect(await handOverDocuments(db, { from: sam, to: ann, by: null })).toEqual({ moved: 0, private: 1 });
  expect(await documentsOutFor(db, ann)).toEqual({ count: 2, private: 0 });
});
