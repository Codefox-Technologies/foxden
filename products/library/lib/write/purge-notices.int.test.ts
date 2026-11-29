import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { jobOutbox, notifications } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { seedDocPage } from "@/lib/test/factories";
import { purgeDocText, PURGED } from "./purge";
import { addPage, write } from "./test-fixtures";

// A purge reaches the notices about its page that quote what it removes (lib/write/seams.ts `purgeNotices`,
// docs/together.md): every inbox entry about the page, and every notice mail still waiting to be sent.

const SECRET = "sk_live_9f8e7d6c5b";
const db = () => getDb();

async function entry(s: { organisationId: string; userId: string }, pageId: string | null, title: string, body: string | null) {
  const id = newId("ntf");
  await db().insert(notifications).values({ id, organisationId: s.organisationId, userId: s.userId, kind: "comment.mention", title, body, href: "/", dedupeKey: id, pageId });
  return id;
}

async function mail(s: { organisationId: string; userId: string }, pageId: string, status: string, title: string) {
  const id = newId("job");
  await db().insert(jobOutbox).values({ id, kind: "library.deliver.email.notice", status, payload: { organisationId: s.organisationId, userId: s.userId, pageId, title, body: `It says ${SECRET}.`, href: "/" } });
  return id;
}

describe("a purge and the notices about its page", () => {
  it("rewrites every inbox entry about the page that quotes the text, and every notice mail still waiting, and nothing else", async () => {
    const s = await seedDocPage();
    expect(await write(s, `The key is ${SECRET} for now.\n`)).toMatchObject({ ok: true });
    const otherPage = await addPage(s.organisationId, s.spaceId);

    const quoting = await entry(s, s.pageId, `Ada mentioned you: the key is ${SECRET}`, `In full: ${SECRET}, twice ${SECRET}.`);
    const plain = await entry(s, s.pageId, "Ada replied", null);
    const elsewhere = await entry(s, otherPage, `Also ${SECRET}`, null);
    const unscoped = await entry(s, null, `Before 0030 ${SECRET}`, null);
    const waiting = await mail(s, s.pageId, "pending", `Ada mentioned you: ${SECRET}`);
    const retrying = await mail(s, s.pageId, "failed", `Ada again: ${SECRET}`);
    const sent = await mail(s, s.pageId, "done", `Sent: ${SECRET}`);

    expect(await purgeDocText({ actorId: s.userId, organisationId: s.organisationId, pageId: s.pageId, text: SECRET, versions: [1], reason: "a key pasted into a doc" })).toMatchObject({ ok: true });

    const row = async (id: string) => (await db().select().from(notifications).where(eq(notifications.id, id)))[0]!;
    expect(await row(quoting)).toMatchObject({ title: `Ada mentioned you: the key is ${PURGED}`, body: `In full: ${PURGED}, twice ${PURGED}.` });
    expect(await row(plain)).toMatchObject({ title: "Ada replied", body: null });
    // Another page's entry, and one that names no page, are not this purge's.
    expect((await row(elsewhere)).title).toBe(`Also ${SECRET}`);
    expect((await row(unscoped)).title).toBe(`Before 0030 ${SECRET}`);

    const job = async (id: string) => (await db().select().from(jobOutbox).where(eq(jobOutbox.id, id)))[0]!.payload;
    expect(await job(waiting)).toMatchObject({ title: `Ada mentioned you: ${PURGED}`, body: `It says ${PURGED}.`, pageId: s.pageId, href: "/" });
    expect(await job(retrying)).toMatchObject({ title: `Ada again: ${PURGED}`, body: `It says ${PURGED}.` });
    // Already sent: beyond reach, and its record is left as it went.
    expect((await job(sent)).title).toBe(`Sent: ${SECRET}`);
  });

  it("reaches the spelling a reader sees as well as the markdown's, and keeps an entry within its length", async () => {
    const s = await seedDocPage();
    const markdown = "p\\_1";
    expect(await write(s, `Use ${markdown} today.\n`)).toMatchObject({ ok: true });
    // 300 characters, the most a title holds, and longer once the marker stands in for the three.
    const shown = await entry(s, s.pageId, `${"a".repeat(297)}p_1`, null);
    expect(await purgeDocText({ actorId: s.userId, organisationId: s.organisationId, pageId: s.pageId, text: markdown, versions: [1], reason: "a password" })).toMatchObject({ ok: true });
    const [after] = await db().select().from(notifications).where(eq(notifications.id, shown));
    expect(after!.title).toHaveLength(300);
    expect(after!.title).toBe(`${"a".repeat(297)}${PURGED.slice(0, 3)}`);
  });
});
