/**
 * Comments (design §6.8, §16.4; docs/comments.md): who may comment under each `comments_from`, who resolves,
 * who edits, an agent identity under its own right, writes kept once per key, the operator's limits, a
 * passage found once or refused, and a flagged comment withheld from an agent.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { commentMentions, comments, commentThreads, notifications, pages, spaceMembers, spaces } from "@/lib/db/schema";
import type { DeliveryContext } from "@/lib/outbox/jobs";
import { fanOut as tellMentioned } from "@/lib/notifications/fanout/mention";
import { fanOut as tellWatchers } from "@/lib/notifications/fanout/watch";
import { setPageWatch } from "@/lib/watches/watch";
import { seedOrg, seedPage, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { liveThreads } from "./live";
import { mentionLink } from "./mentions";
import { threadsOf } from "./read";
import { addComment, deleteComment, editComment, reply, setResolved, type NewAnchor } from "./write";
import { settleNotices } from "./test-jobs";

vi.hoisted(() => {
  process.env.LIBRARY_THREADS_PER_PAGE = "3";
  process.env.LIBRARY_MENTIONS_PER_COMMENT = "2";
  process.env.LIBRARY_COMMENT_MAX_CHARS = "400";
});

const db = () => getDb();
const orgs: string[] = [];
afterAll(() => settleNotices(orgs));
const TOKEN = "ghp_a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";

async function world(markdown = "The price is ten pounds a seat.\n\nWe agreed a discount. They asked for a discount.") {
  const org = await seedOrg();
  orgs.push(org.id);
  const ada = await seedPerson(org, { name: "Ada Lovelace" });
  const ben = await seedPerson(org, { name: "Ben Bright" });
  const rita = await seedPerson(org, { name: "Rita Reader" });
  const stranger = await seedPerson(org, { name: "Sam Stranger" });
  const bot = await seedPerson(org, { name: "Deck bot", kind: "agent" });
  const space = await seedSpace(org, { visibility: "private", members: [[ada.id, "manage"], [ben.id, "edit"], [rita.id, "read"], [bot.id, "read"]] });
  const page = await seedPage(org, space.id, { title: "Apex proposal", authorId: ada.id, markdown });
  return { org, ada, ben, rita, stranger, bot, space, pageId: page.id };
}
type World = Awaited<ReturnType<typeof world>>;

const as = (w: World, who: { id: string }, kind: "person" | "agent" = "person") => ({ actor: { id: who.id, kind }, organisationId: w.org.id });
const start = (w: World, who: { id: string }, body = "What does this cover?", anchor: NewAnchor = { kind: "page" }, kind: "person" | "agent" = "person", key: string = randomUUID()) =>
  addComment({ ...as(w, who, kind), pageId: w.pageId, body, anchor, idempotencyKey: key });
const commentsFrom = (w: World, setting: "readers" | "editors") => db().update(spaces).set({ commentsFrom: setting }).where(eq(spaces.id, w.space.id));

describe("who may comment", () => {
  it("everyone who reads the space by default; only its editors once its managers say so", async () => {
    const w = await world();
    const byRita = await start(w, w.rita);
    expect(byRita).toMatchObject({ ok: true, replayed: false });
    if (!byRita.ok) return;
    expect(await reply({ ...as(w, w.rita), threadId: byRita.threadId, body: "And the rest?", idempotencyKey: randomUUID() })).toMatchObject({ ok: true });

    await commentsFrom(w, "editors");
    expect(await start(w, w.rita)).toMatchObject({ ok: false, reason: "forbidden" });
    expect(await reply({ ...as(w, w.rita), threadId: byRita.threadId, body: "Still me", idempotencyKey: randomUUID() })).toMatchObject({ ok: false, reason: "forbidden" });
    expect(await start(w, w.ben)).toMatchObject({ ok: true });
    // Reading what is there is still everyone's.
    expect((await threadsOf(db(), { ...as(w, w.rita), pageId: w.pageId }))!.map((t) => t.id)).toContain(byRita.threadId);
  });

  it("answers a page someone cannot read, another organisation's or a trashed one exactly as a missing one", async () => {
    const w = await world();
    const other = await world();
    const missing = { ok: false, reason: "not-found" };
    expect(await start(w, w.stranger)).toMatchObject(missing);
    expect(await addComment({ ...as(other, other.ada), pageId: w.pageId, body: "Hello", anchor: { kind: "page" }, idempotencyKey: randomUUID() })).toMatchObject(missing);
    expect(await threadsOf(db(), { ...as(w, w.stranger), pageId: w.pageId })).toBeNull();
    const made = await start(w, w.ada);
    await db().update(pages).set({ trashedAt: new Date() }).where(eq(pages.id, w.pageId));
    expect(await start(w, w.ada)).toMatchObject(missing);
    expect(await threadsOf(db(), { ...as(w, w.ada), pageId: w.pageId })).toBeNull();
    expect(await liveThreads(db(), w.pageId)).toEqual([]);
    if (made.ok) expect(await reply({ ...as(w, w.ada), threadId: made.threadId, body: "x", idempotencyKey: randomUUID() })).toMatchObject(missing);
  });

  it("takes comments on a mirrored page, which a comment does not write to", async () => {
    const w = await world();
    await db().update(spaces).set({ kind: "mirrored" }).where(eq(spaces.id, w.space.id));
    expect(await start(w, w.rita, "Is this still true?")).toMatchObject({ ok: true });
  });

  it("lets an agent identity comment under its own right, never more", async () => {
    const w = await world();
    expect(await start(w, w.bot, "Flagging the discount.", { kind: "page" }, "agent")).toMatchObject({ ok: true });
    await commentsFrom(w, "editors");
    expect(await start(w, w.bot, "Again.", { kind: "page" }, "agent")).toMatchObject({ ok: false, reason: "forbidden" });
    // An agent's key is never a person's: the person's kind does not reach it.
    expect(await start(w, w.bot, "As a person.", { kind: "page" }, "person")).toMatchObject({ ok: false, reason: "not-found" });
  });
});

describe("resolving, editing and deleting", () => {
  it("is resolved and reopened by whoever started the thread, or an editor", async () => {
    const w = await world();
    const byRita = await start(w, w.rita);
    const byBen = await start(w, w.ben);
    if (!byRita.ok || !byBen.ok) throw new Error("seed");
    expect(await setResolved({ ...as(w, w.rita), threadId: byBen.threadId, resolved: true })).toMatchObject({ ok: false, reason: "forbidden" });
    expect(await setResolved({ ...as(w, w.rita), threadId: byRita.threadId, resolved: true })).toEqual({ ok: true });
    expect(await reply({ ...as(w, w.ben), threadId: byRita.threadId, body: "late", idempotencyKey: randomUUID() })).toMatchObject({ ok: false, reason: "resolved" });
    expect(await setResolved({ ...as(w, w.ben), threadId: byRita.threadId, resolved: false })).toEqual({ ok: true });
    expect(await setResolved({ ...as(w, w.ben), threadId: byRita.threadId, resolved: true })).toEqual({ ok: true });
    const [row] = await db().select().from(commentThreads).where(eq(commentThreads.id, byRita.threadId));
    expect(row).toMatchObject({ resolvedBy: w.ben.id });
    expect((await liveThreads(db(), w.pageId)).map((t) => t.id)).toEqual([byBen.threadId]);
    expect((await threadsOf(db(), { ...as(w, w.rita), pageId: w.pageId }, { resolved: true }))!.map((t) => t.id)).toEqual([byRita.threadId]);
  });

  it("is edited and deleted by its author alone; a deleted comment keeps its place with no text", async () => {
    const w = await world();
    const made = await start(w, w.rita, "First thought");
    if (!made.ok) throw new Error("seed");
    expect(await editComment({ ...as(w, w.ben), commentId: made.commentId, body: "Not mine" })).toMatchObject({ ok: false, reason: "forbidden" });
    expect(await editComment({ ...as(w, w.rita), commentId: made.commentId, body: "Second thought" })).toMatchObject({ ok: true });
    const answer = await reply({ ...as(w, w.ben), threadId: made.threadId, body: "Agreed", idempotencyKey: randomUUID() });
    if (!answer.ok) throw new Error("reply");
    expect(await deleteComment({ ...as(w, w.ben), commentId: made.commentId })).toMatchObject({ ok: false, reason: "forbidden" });
    expect(await deleteComment({ ...as(w, w.rita), commentId: made.commentId })).toEqual({ ok: true });
    const [thread] = await liveThreads(db(), w.pageId);
    expect(thread!.comments.map((c) => ({ body: c.body, deleted: c.deleted }))).toEqual([
      { body: "", deleted: true },
      { body: "Agreed", deleted: false },
    ]);
    expect(thread!.comments[0]!.editedAt).not.toBeNull();
    // With every comment gone, the thread goes from the list.
    await deleteComment({ ...as(w, w.ben), commentId: answer.commentId });
    expect(await liveThreads(db(), w.pageId)).toEqual([]);
  });
});

describe("kept once", () => {
  it("answers a retry with the first result, and refuses the key for a different comment", async () => {
    const w = await world();
    const key = randomUUID();
    const body = `Can you check this, ${mentionLink(w.ben)}?`;
    const first = await start(w, w.rita, body, { kind: "page" }, "person", key);
    const again = await start(w, w.rita, body, { kind: "page" }, "person", key);
    expect(first).toMatchObject({ ok: true, replayed: false });
    expect(again).toEqual({ ...first, replayed: true });
    expect(await db().select().from(comments).where(eq(comments.authorId, w.rita.id))).toHaveLength(1);
    expect(await start(w, w.rita, "Something else", { kind: "page" }, "person", key)).toMatchObject({ ok: false, reason: "idempotency-key-reused" });
    expect(await start(w, w.rita, body, { kind: "page" }, "person", "")).toMatchObject({ ok: false, reason: "invalid-idempotency-key" });
  });
});

describe("the operator's limits", () => {
  it("refuses an empty or too long comment, too many mentions, and a page full of open threads", async () => {
    const w = await world();
    expect(await start(w, w.ada, "   ")).toMatchObject({ ok: false, reason: "empty" });
    expect(await start(w, w.ada, "x".repeat(401))).toMatchObject({ ok: false, reason: "too-long" });
    expect(await start(w, w.ada, [w.ben, w.rita, w.stranger].map(mentionLink).join(" "))).toMatchObject({ ok: false, reason: "too-many-mentions" });
    for (let i = 0; i < 3; i++) expect(await start(w, w.ada, `Thread ${i}`)).toMatchObject({ ok: true });
    expect(await start(w, w.ada, "One more")).toMatchObject({ ok: false, reason: "too-many-threads" });
    // A resolved thread makes room.
    const [open] = await liveThreads(db(), w.pageId);
    await setResolved({ ...as(w, w.ada), threadId: open!.id, resolved: true });
    expect(await start(w, w.ada, "Now there is room")).toMatchObject({ ok: true });
  });
});

describe("a passage", () => {
  it("is found once, or refused as missing or ambiguous with how many times it is there", async () => {
    const w = await world();
    const made = await start(w, w.ada, "Too cheap?", { kind: "text", quote: "ten pounds a seat" });
    expect(made).toMatchObject({ ok: true });
    const [t] = await db().select().from(commentThreads).where(eq(commentThreads.pageId, w.pageId));
    expect(t).toMatchObject({ anchorKind: "text", quote: "ten pounds a seat", quoteBefore: "The price is ", quoteAfter: ".\nWe agreed a discount. They ask", state: "anchored", version: 1, anchoredVersion: 1 });
    expect(await start(w, w.ada, "?", { kind: "text", quote: "twenty pounds" })).toMatchObject({ ok: false, reason: "quote-not-found" });
    expect(await start(w, w.ada, "?", { kind: "text", quote: "a discount" })).toMatchObject({ ok: false, reason: "ambiguous-quote", count: 2 });
    // The text around it tells the two apart.
    expect(await start(w, w.ada, "Which one?", { kind: "text", quote: "a discount", before: "They asked for " })).toMatchObject({ ok: true });
    expect(await start(w, w.ada, "?", { kind: "text", quote: "x", version: 9 })).toMatchObject({ ok: false, reason: "bad-anchor" });
    expect(await start(w, w.ada, "?", { kind: "pdf-page", version: 1, pdfPage: 1 })).toMatchObject({ ok: false, reason: "bad-anchor" });
  });
});

describe("mentions", () => {
  it("says who will be told, and who will not and why", async () => {
    const w = await world();
    const gone = await seedPerson(w.org, { name: "Gil Gone", deactivated: true });
    await db().insert(spaceMembers).values({ organisationId: w.org.id, spaceId: w.space.id, userId: gone.id, spaceRight: "read" });
    const two = await addComment({ ...as(w, w.rita), pageId: w.pageId, body: `${mentionLink(w.ben)} and ${mentionLink(w.stranger)}`, anchor: { kind: "page" }, idempotencyKey: randomUUID() });
    expect(two).toMatchObject({ ok: true, mentions: { told: [{ name: "Ben Bright", email: w.ben.email }], notTold: [{ name: "Sam Stranger", why: "cannot-read" }] } });
    const three = await addComment({ ...as(w, w.rita), pageId: w.pageId, body: `${mentionLink(w.bot)} ${mentionLink(gone)}`, anchor: { kind: "page" }, idempotencyKey: randomUUID() });
    expect(three).toMatchObject({ ok: true, mentions: { told: [], notTold: [{ why: "agent" }, { why: "switched-off" }] } });
    const four = await addComment({ ...as(w, w.rita), pageId: w.pageId, body: `${mentionLink(w.rita)} ${mentionLink({ name: "Nobody", email: "nobody@elsewhere.test" })}`, anchor: { kind: "page" }, idempotencyKey: randomUUID() });
    expect(four).toMatchObject({ ok: true, mentions: { told: [], notTold: [{ why: "self" }, { why: "unknown" }] } });
    if (!two.ok) return;
    expect(await db().select({ userId: commentMentions.userId, outcome: commentMentions.outcome }).from(commentMentions).where(eq(commentMentions.commentId, two.commentId))).toEqual(
      expect.arrayContaining([
        { userId: w.ben.id, outcome: "told" },
        { userId: w.stranger.id, outcome: "cannot-read" },
      ]),
    );
  });

  it("tells a watcher the new thread mentions once, by the mention, and the page's other watchers of the thread", async () => {
    const w = await world();
    await setPageWatch(db(), { id: w.ben.id, organisationId: w.org.id, role: "member" }, w.pageId, "page");
    await setPageWatch(db(), { id: w.ada.id, organisationId: w.org.id, role: "member" }, w.pageId, "page");
    const started = await start(w, w.rita, `Can you check this, ${mentionLink(w.ben)}?`);
    if (!started.ok) throw new Error(started.message);
    const ctx = { db: db() } as DeliveryContext;
    await tellMentioned({ organisationId: w.org.id, commentId: started.commentId }, ctx);
    await tellWatchers({ organisationId: w.org.id, pageId: w.pageId, threadId: started.threadId, authorId: w.rita.id }, ctx);
    const told = async (userId: string) => (await db().select({ kind: notifications.kind }).from(notifications).where(and(eq(notifications.organisationId, w.org.id), eq(notifications.userId, userId)))).map((n) => n.kind);
    expect(await told(w.ben.id)).toEqual(["comment.mention"]);
    expect(await told(w.ada.id)).toEqual(["watch.thread"]);
  });
});

describe("credentials (§16.4)", () => {
  it("saves a flagged comment, shows it to people and withholds its text from an agent identity", async () => {
    const w = await world(`The deploy token is ${TOKEN} for now.`);
    const made = await start(w, w.ben, `Rotate ${TOKEN} please`, { kind: "text", quote: TOKEN });
    if (!made.ok) throw new Error(made.message);
    const [c] = await db().select().from(comments).where(eq(comments.id, made.commentId));
    expect(c!.credentialFlagged).toBe(true);
    const [t] = await db().select().from(commentThreads).where(eq(commentThreads.id, made.threadId));
    expect(t!.credentialFlagged).toBe(true);
    const forPerson = await threadsOf(db(), { ...as(w, w.rita), pageId: w.pageId });
    expect(forPerson![0]).toMatchObject({ quote: TOKEN, comments: [{ body: `Rotate ${TOKEN} please`, flagged: true }] });
    const forAgent = await threadsOf(db(), { ...as(w, w.bot, "agent"), pageId: w.pageId });
    expect(forAgent![0]).toMatchObject({ quote: null, before: "", after: "", comments: [{ body: "", flagged: true }] });
    expect(JSON.stringify(forAgent)).not.toContain(TOKEN);
    // An edit that removes it clears the flag.
    await editComment({ ...as(w, w.ben), commentId: made.commentId, body: "Rotated." });
    expect((await db().select().from(comments).where(and(eq(comments.id, made.commentId))))[0]!.credentialFlagged).toBe(false);
  });
});
