import { eq } from "drizzle-orm";
import { afterAll, expect, it, vi } from "vitest";

/** What waits on a person by name, for the suite's Today page, through the route Admin asks and a real database. */
const SECRET = vi.hoisted(() => {
  process.env.CODEFOX_AUTH_FEED_SECRET = "library-feed-secret-0123456789abcdef-012";
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
  return process.env.CODEFOX_AUTH_FEED_SECRET;
});
const { readTodayAnswer, roomQuestionSubject } = await import("@codefox/shared/contracts/today.ts");
const { getDb } = await import("@/lib/db/client");
const { brainFollowups, roomQuestions, rooms, users } = await import("@/lib/db/schema");
const { newId } = await import("@/lib/ids");
const { questionRef } = await import("@/lib/integrations/fennec/questions");
const { BASE, clearNotices, collaboration, propose, setting } = await import("@/lib/proposals/test-fixtures");
const { seedFollowupWorld, askOn } = await import("@/lib/test/followups");
const { seedPerson } = await import("@/lib/test/shell-factories");
const { todayRead } = await import("@codefox/shared/suite/admin-messages.ts");
const { adminAsks } = await import("@codefox/shared/testing/suite-door.ts");
const admin = adminAsks((await import("@/app/api/suite/call/route")).POST, "library", SECRET);

const ask = (user: string, secret = SECRET) => admin(todayRead, { user, zone: "UTC" }, secret);
const read = async (user: string) => readTodayAnswer(await (await ask(user)).json())!.items;

afterAll(clearNotices);

it("refuses a request Admin did not sign", async () => {
  expect((await ask("usr_1", "another-secret-0123456789abcdef-01234")).status).toBe(401);
});

it("answers a review only to who is asked for it, not to everyone who could accept it", async () => {
  const s = await setting();
  await collaboration(s.spaceId, { reviewAsks: "managers" });
  const made = await propose(s, s.agent, BASE.replace("10 per seat", "12 per seat"));
  if (!made.ok) throw new Error(made.message);
  const [item, ...rest] = await read(s.cal.id);
  expect(rest).toEqual([]);
  expect(item).toMatchObject({ kind: "review", title: "Review a suggestion on Q4 pricing plan", due: null, overdue: false });
  expect(item!.href).toBe(`/p/${s.pageId}/proposals/${item!.id}`);
  // Eve may accept it and Bea may read the page: neither is asked.
  expect(await read(s.eve.id)).toEqual([]);
  expect(await read(s.bea.id)).toEqual([]);
  await getDb().update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, s.cal.id));
  expect(await read(s.cal.id)).toEqual([]);
});

it("answers a drafted reply to the room's owner, named as Fennec's task for the same question is", async () => {
  const w = await seedFollowupWorld();
  await askOn({ t: Date.now() } as never, w.readers.sam, w.items.security, "Where are the backups kept?");
  const [question] = await w.db.select().from(roomQuestions).where(eq(roomQuestions.roomId, w.roomId));
  const draft = async (questionId: string | null) => {
    const id = newId("bfu");
    await w.db.insert(brainFollowups).values({ id, organisationId: w.org.id, roomId: w.roomId, inviteeId: w.readers.sam.id, trigger: questionId ? "question" : "finished", questionId, visitId: question!.visitId, runId: await run(w), draft: "Hello Sam" } as never);
    return id;
  };
  const [answer, note] = [await draft(question!.id), await draft(null)];
  const items = new Map((await read(w.owner.id)).map((i) => [i.id, i]));
  expect(items.get(answer)).toMatchObject({ kind: "follow_up", title: "Check the answer drafted for Sam Park", of: roomQuestionSubject(questionRef(question!)), href: `/rooms/${w.roomId}/activity#q-${question!.id}` });
  expect(items.get(note)).toMatchObject({ title: "Check the follow-up drafted for Sam Park", href: `/rooms/${w.roomId}/activity#fu-${note}` });
  expect(items.get(note)!.of).toBeUndefined();
  expect(items.size).toBe(2);
  // The room given to somebody else: its old owner may still open it, and is no longer the one it waits on.
  const next = await seedPerson(w.org, { name: "Next Owner" });
  await w.db.update(rooms).set({ ownerId: next.id }).where(eq(rooms.id, w.roomId));
  expect(await read(w.owner.id)).toEqual([]);
});

async function run(w: Awaited<ReturnType<typeof seedFollowupWorld>>) {
  const { brainRuns } = await import("@/lib/db/schema");
  const id = newId("brn" as never);
  await w.db.insert(brainRuns).values({ id, organisationId: w.org.id, capability: "followup", spaceId: w.space.id, slot: id, actorId: (w.identity as { userId: string }).userId, status: "done", finishedAt: new Date() } as never);
  return id;
}
