/**
 * Comments and the permission rule (design §7.5, §8.4, §17; docs/comments.md): no thread, quote or count
 * through a share, a room, search, backlinks, `related`, the graph or another organisation; someone who lost
 * the page sees no thread; nobody who cannot read the page is offered for a mention, or told of one.
 */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { notifications, spaceMembers, spaces, versions } from "@/lib/db/schema";
import { wholeGraph } from "@/lib/graph/query";
import { backlinks, related } from "@/lib/links/queries";
import { fanOut } from "@/lib/notifications/fanout/mention";
import { deliverable } from "@/lib/outsiders/deliver";
import { search } from "@/lib/search/query";
import { createShare } from "@/lib/shares/write";
import { seedOrg, seedPage, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { liveThreads } from "./live";
import { mentionLink } from "./mentions";
import { mentionCandidates } from "./people";
import { threadsOf } from "./read";
import { addComment } from "./write";
import { settleNotices } from "./test-jobs";

const db = () => getDb();
const orgs: string[] = [];
afterAll(() => settleNotices(orgs));
/** Said only in comments: wherever it shows up, a comment leaked. */
const WORD = "quixotically";

let w: Awaited<ReturnType<typeof world>>;

async function world() {
  const org = await seedOrg();
  orgs.push(org.id);
  const ada = await seedPerson(org, { name: "Ada Owner" });
  const bea = await seedPerson(org, { name: "Bea Reader" });
  const cal = await seedPerson(org, { name: "Cal Colleague" });
  const admin = await seedPerson(org, { name: "Ann Admin", role: "admin" });
  const agent = await seedPerson(org, { name: "Bot", kind: "agent" });
  const gone = await seedPerson(org, { name: "Gil Gone", deactivated: true });
  const foreign = await seedPerson(await seedOrg(), { name: "Fay Foreign", role: "admin" });
  const space = await seedSpace(org, { visibility: "private", members: [[ada.id, "manage"], [bea.id, "read"], [agent.id, "read"], [gone.id, "read"]] });
  const open = await seedSpace(org, { visibility: "org", members: [[ada.id, "manage"]] });
  const target = await seedPage(org, open.id, { title: "Pricing", authorId: ada.id, markdown: "Our prices." });
  const page = await seedPage(org, space.id, { title: "Apex plan", authorId: ada.id, markdown: "The plan is ten pounds a seat." });
  const made = await addComment({
    actor: { id: ada.id, kind: "person" },
    organisationId: org.id,
    pageId: page.id,
    body: `${WORD} see [[Pricing]] and ${mentionLink(bea)}, ${mentionLink(cal)}`,
    anchor: { kind: "text", quote: "ten pounds a seat" },
    idempotencyKey: randomUUID(),
  });
  if (!made.ok) throw new Error(made.message);
  return { org, ada, bea, cal, admin, agent, gone, foreign, space, open, target, pageId: page.id, made };
}

beforeAll(async () => {
  w = await world();
});

describe("a thread reaches no one the page does not", () => {
  it("is not in search, backlinks, related or the graph, for its own writer either", async () => {
    for (const viewer of [w.ada, w.admin]) {
      expect(JSON.stringify(await search(db(), viewer, WORD))).not.toContain(w.pageId);
      expect(JSON.stringify(await wholeGraph(db(), viewer))).not.toContain(WORD);
    }
    // The comment's [[Pricing]] is no link: a comment writes no text.
    expect((await backlinks(db(), w.ada, w.target.id))!.map((b) => b.from.id)).not.toContain(w.pageId);
    expect(JSON.stringify(await related(db(), w.ada, w.pageId))).not.toContain(w.target.id);
  });

  it("is not in what a share or a room serves, and nothing they read touches comments", async () => {
    const [v] = await db().select({ id: versions.id }).from(versions).where(eq(versions.pageId, w.pageId));
    const shared = await createShare(db(), w.ada, w.pageId, { kind: "member", email: w.cal.email, version: 1 });
    expect(shared).toMatchObject({ ok: true });
    for (const pin of [{ versionId: v!.id }, "latest" as const]) expect(JSON.stringify(await deliverable(db(), { organisationId: w.org.id, pageId: w.pageId }, pin))).not.toContain(WORD);
    // The colleague the page was shared with reads it through the share, never its threads.
    expect(await threadsOf(db(), { organisationId: w.org.id, actor: { id: w.cal.id, kind: "person" }, pageId: w.pageId })).toBeNull();
    // What serves outsiders, search, the graph and links never reads a comment's tables.
    const root = path.resolve(__dirname, "..");
    const readers = ["shares", "rooms", "outsiders", "search", "graph", "links"].flatMap((dir) => files(path.join(root, dir)));
    for (const file of readers) expect(readFileSync(file, "utf8"), file).not.toMatch(/commentThreads|comment_threads|@\/lib\/comments\//);
  });

  it("answers another organisation, and someone who lost the page, with nothing", async () => {
    expect(await threadsOf(db(), { organisationId: w.foreign.organisationId, actor: { id: w.foreign.id, kind: "person" }, pageId: w.pageId })).toBeNull();
    expect(await threadsOf(db(), { organisationId: w.org.id, actor: { id: w.admin.id, kind: "person" }, pageId: w.pageId })).toBeNull();
    const reader = { organisationId: w.org.id, actor: { id: w.bea.id, kind: "person" as const }, pageId: w.pageId };
    expect((await threadsOf(db(), reader))!.map((t) => t.id)).toEqual([w.made.threadId]);
    await db().delete(spaceMembers).where(and(eq(spaceMembers.spaceId, w.space.id), eq(spaceMembers.userId, w.bea.id)));
    expect(await threadsOf(db(), reader)).toBeNull();
    await db().insert(spaceMembers).values({ organisationId: w.org.id, spaceId: w.space.id, userId: w.bea.id, spaceRight: "read" });
    // The live list is the collab service's, whose every client reads the page; the page in the trash ends it.
    expect(await liveThreads(db(), w.pageId)).toHaveLength(1);
  });
});

describe("mentions", () => {
  it("offer only the active people who can read the page, never an agent, the writer or another organisation", async () => {
    const offered = (await mentionCandidates(db(), w.ada, { spaceId: w.space.id })).map((p) => p.name);
    expect(offered).toEqual(["Bea Reader"]);
    await db().update(spaces).set({ visibility: "admins" }).where(eq(spaces.id, w.space.id));
    expect((await mentionCandidates(db(), w.ada, { spaceId: w.space.id })).map((p) => p.name)).toEqual(["Ann Admin", "Bea Reader"]);
    await db().update(spaces).set({ visibility: "private" }).where(eq(spaces.id, w.space.id));
    const everyone = (await mentionCandidates(db(), w.ada, { spaceId: w.open.id })).map((p) => p.name);
    expect(everyone).toEqual(["Ann Admin", "Bea Reader", "Cal Colleague"]);
  });

  it("tells nobody who cannot read the page, now or when the lane runs", async () => {
    expect(w.made.mentions).toMatchObject({ told: [{ email: w.bea.email }], notTold: [{ email: w.cal.email, why: "cannot-read" }] });
    await fanOut({ organisationId: w.org.id, commentId: w.made.commentId }, { db: db(), job: {} as never, lastAttempt: false });
    expect(await db().select().from(notifications).where(eq(notifications.userId, w.cal.id))).toEqual([]);
    expect(await db().select({ kind: notifications.kind }).from(notifications).where(eq(notifications.userId, w.bea.id))).toEqual([{ kind: "comment.mention" }]);
  });
});

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}
