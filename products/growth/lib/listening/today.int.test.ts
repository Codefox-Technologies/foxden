import { afterAll, beforeEach, expect, it, vi } from "vitest";

const SECRET = vi.hoisted(() => {
  process.env.CODEFOX_AUTH_FEED_SECRET = "growth-feed-secret-0123456789abcdef-0123";
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
  return process.env.CODEFOX_AUTH_FEED_SECRET;
});
const { eq } = await import("drizzle-orm");
const { readTodayAnswer } = await import("@codefox/shared/contracts/today.ts");
const { resetDb, closeOwner } = await import("@/lib/test/db");
const { closeDb, getDb } = await import("@/lib/db/client");
const { mentions, replies, socialAccounts, users } = await import("@/lib/db/schema");
const { assignItem } = await import("./inbox");
const { todayRead } = await import("@codefox/shared/suite/admin-messages.ts");
const { adminAsks } = await import("@codefox/shared/testing/suite-door.ts");
const admin = adminAsks((await import("@/app/api/suite/call/route")).POST, "growth", SECRET);

const db = getDb();
const LATER = new Date(Date.now() + 30 * 86_400_000);
const read = async (user: string) => readTodayAnswer(await (await admin(todayRead, { user, zone: "UTC" })).json())!;
const heard = (id: string, source = "bluesky") => db.insert(mentions).values({
  id, source, network: "bluesky", remoteId: id, url: `https://social.example/${id}`, kind: "mention", words: "Is the bay open on Sunday?", authorName: "Maria Santos",
  inInbox: true, inboxAt: new Date(), wordsUntil: LATER,
} as never);
const person = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0]!;

beforeEach(async () => {
  await resetDb();
  await db.insert(users).values([{ id: "usr_ada", email: "ada@larkmoor.test", name: "Ada", role: "admin" }, { id: "usr_sam", email: "sam@larkmoor.test", name: "Sam", role: "member" }]);
});
afterAll(async () => {
  await closeOwner();
  await closeDb();
});

it("answers what a person was given, and never a colleague's or what nobody was given, not even to a manager", async () => {
  await heard("mnt_sam");
  await heard("mnt_nobody");
  await assignItem(db, await person("usr_ada"), "mnt_sam", "usr_sam");
  const { items } = await read("usr_sam");
  expect(items).toMatchObject([{ id: "mnt_sam", kind: "mention", detail: "Is the bay open on Sunday?", due: null, overdue: false, href: "/inbox/mnt_sam" }]);
  expect(items[0]!.title).toContain("Maria Santos");
  expect(Date.now() - Date.parse(items[0]!.since!)).toBeLessThan(60_000);
  expect((await read("usr_ada")).items).toEqual([]);
});

it("leaves out one that is done, and says how many more there are than it lists", async () => {
  for (let i = 0; i < 52; i += 1) await heard(`mnt_${String(i).padStart(2, "0")}`);
  await db.update(mentions).set({ assigneeId: "usr_sam", assignedAt: new Date() });
  await db.update(mentions).set({ status: "done", doneAt: new Date() }).where(eq(mentions.id, "mnt_00"));
  const { items, more } = await read("usr_sam");
  expect([items.length, more]).toEqual([50, 1]);
  expect(items.map((one) => one.id)).not.toContain("mnt_00");
});

it("keeps the words of a source with its own keeping terms in the Inbox", async () => {
  await heard("mnt_reddit", "reddit");
  await db.update(mentions).set({ assigneeId: "usr_sam", assignedAt: new Date() });
  expect((await read("usr_sam")).items).toMatchObject([{ id: "mnt_reddit", detail: null }]);
});

it("leaves out one whose reply a manager has still to release", async () => {
  await heard("mnt_waits");
  await db.update(mentions).set({ assigneeId: "usr_sam", assignedAt: new Date() });
  await db.insert(socialAccounts).values({ id: "sac_1", network: "bluesky", kind: "profile", remoteId: "did:1", handle: "larkmoor", route: "fake" } as never);
  await db.insert(replies).values({ id: "rpl_1", mentionId: "mnt_waits", accountId: "sac_1", text: "Yes, until four.", state: "waiting" });
  expect(await read("usr_sam")).toMatchObject({ items: [], more: 0 });
});
