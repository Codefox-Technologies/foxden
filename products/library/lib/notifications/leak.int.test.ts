/**
 * What no notice may reach (§7.5, §17's notifications; docs/notifications.md): a page its person cannot
 * read, a member removed from the space since, another organisation, an agent. Each is held at telling,
 * at the inbox's list, and at a mail's sending.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withPageLock } from "@/lib/doc/log";
import { getDb } from "@/lib/db/client";
import { notifications, spaceMembers, watches } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { fakeResend, noticeWorld, runNoticeLane, sendMailFor } from "@/lib/test/notices";
import { seedPerson } from "@/lib/test/shell-factories";
import { watchersOf } from "@/lib/watches/read";
import { insertVersion } from "@/lib/write/versions";
import { setTopicChoices } from "./choices";
import { listInbox } from "./inbox";
import { notify, type Notice } from "./notify";

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
});

const db = () => getDb();
let resend: Awaited<ReturnType<typeof fakeResend>>;
beforeAll(async () => void (resend = await fakeResend()));
afterAll(() => resend.close());

type World = Awaited<ReturnType<typeof noticeWorld>>;
const mention = (w: World, userId: string, over: Partial<Notice> = {}): Notice => ({
  organisationId: w.org.id,
  userId,
  kind: "comment.mention",
  title: "Ada mentioned you on Q4 pricing plan",
  href: `/p/${w.pageId}#thread-x`,
  pageId: w.pageId,
  dedupeKey: `comment.mention:${newId("ntf")}`,
  ...over,
});
const edit = (w: World, authorId: string) =>
  withPageLock(db(), w.pageId, (tx) => insertVersion(tx, { organisationId: w.org.id, pageId: w.pageId, markdown: `# Plan\n\n${newId("ntf")}`, authorIds: [authorId], channel: "editor" })).then(() => runNoticeLane({ pageIds: [w.pageId] }));

describe("no notice reaches", () => {
  it("someone who cannot read the page, though they watch it", async () => {
    const w = await noticeWorld();
    expect(await notify(db(), [mention(w, w.dan.id)])).toEqual([]);
    // A watch made before they lost the space, or written by hand: still nothing.
    await db().insert(watches).values({ organisationId: w.org.id, userId: w.dan.id, pageId: w.pageId, mode: "page", how: "chosen" });
    await edit(w, w.bea.id);
    expect(await db().select().from(notifications).where(eq(notifications.userId, w.dan.id))).toEqual([]);
  });

  it("a member removed from the space since: hidden from their inbox, and their mail not sent", async () => {
    const w = await noticeWorld();
    await setTopicChoices(db(), w.cal, "watch", { inbox: true, email: "now" });
    await notify(db(), [mention(w, w.cal.id)]);
    await db().insert(watches).values({ organisationId: w.org.id, userId: w.cal.id, pageId: w.pageId, mode: "page", how: "chosen" });
    await edit(w, w.bea.id);
    expect((await listInbox(db(), w.cal)).entries.map((e) => e.kind).sort()).toEqual(["comment.mention", "watch.changed"]);
    await db().delete(spaceMembers).where(and(eq(spaceMembers.spaceId, w.space.id), eq(spaceMembers.userId, w.cal.id)));
    expect(await listInbox(db(), w.cal)).toEqual({ unread: 0, entries: [] });
    resend.sent.length = 0;
    await sendMailFor(w.cal.id, resend.url);
    expect(resend.sent).toEqual([]);
    // Nor is anything new told them.
    await edit(w, w.bea.id);
    expect(await notify(db(), [mention(w, w.cal.id)])).toEqual([]);
  });

  it("another organisation", async () => {
    const w = await noticeWorld();
    const other = await noticeWorld();
    // Told under the wrong organisation, or about the other's page: nothing.
    expect(await notify(db(), [mention(w, other.cal.id)])).toEqual([]);
    expect(await notify(db(), [mention(other, other.cal.id, { pageId: w.pageId, href: `/p/${w.pageId}` })])).toEqual([]);
    expect(await watchersOf(db(), other.org.id, w.pageId)).toEqual([]);
    await db().insert(watches).values({ organisationId: w.org.id, userId: w.cal.id, pageId: w.pageId, mode: "page", how: "chosen" });
    await edit(w, w.bea.id);
    expect((await listInbox(db(), other.cal)).entries).toEqual([]);
    expect(await db().select().from(notifications).where(eq(notifications.organisationId, other.org.id))).toEqual([]);
  });

  it("an agent, which has no inbox", async () => {
    const w = await noticeWorld();
    const agent = await seedPerson(w.org, { kind: "agent", name: "Claude agent" });
    await db().insert(spaceMembers).values({ organisationId: w.org.id, spaceId: w.space.id, userId: agent.id, spaceRight: "manage" });
    expect(await notify(db(), [mention(w, agent.id)])).toEqual([]);
    await withPageLock(db(), w.pageId, (tx) => insertVersion(tx, { organisationId: w.org.id, pageId: w.pageId, markdown: "token = AKIAIOSFODNN7EXAMPLE", authorIds: [w.bea.id], channel: "editor" }));
    await runNoticeLane({ pageIds: [w.pageId] });
    expect(await db().select().from(notifications).where(eq(notifications.userId, agent.id))).toEqual([]);
    expect(await db().select().from(watches).where(eq(watches.userId, agent.id))).toEqual([]);
  });
});
