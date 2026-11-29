/**
 * A credential found (§16.4, §9; docs/notifications.md): a version's authors and the space's managers are
 * told where, at once by default, by the inbox and mail, and never what: no notice or mail carries the value.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withPageLock } from "@/lib/doc/log";
import { getDb } from "@/lib/db/client";
import { notifications } from "@/lib/db/schema";
import { fakeResend, noticeWorld, runNoticeLane, sendMailFor } from "@/lib/test/notices";
import { insertVersion } from "@/lib/write/versions";

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
});

const db = () => getDb();
let resend: Awaited<ReturnType<typeof fakeResend>>;
beforeAll(async () => void (resend = await fakeResend()));
afterAll(() => resend.close());

const VALUE = "AKIAIOSFODNN7EXAMPLE";

describe("a credential found in a version", () => {
  it("tells its authors and the space's managers where, at once, and never the value", async () => {
    const w = await noticeWorld();
    const made = await withPageLock(db(), w.pageId, (tx) => insertVersion(tx, { organisationId: w.org.id, pageId: w.pageId, markdown: `# Plan\n\nKeys:\n\naws_key = ${VALUE}\n`, authorIds: [w.bea.id], channel: "editor" }));
    expect(made.credentialFlagged).toBe(true);
    await runNoticeLane({ pageIds: [w.pageId] });
    const rows = await db().select().from(notifications).where(and(eq(notifications.pageId, w.pageId), eq(notifications.kind, "credential.flagged")));
    // Bea wrote it, Ada manages the space; Cal only reads it.
    expect(rows.map((r) => r.userId).sort()).toEqual([w.ada.id, w.bea.id].sort());
    expect(rows[0]).toMatchObject({ title: "Q4 pricing plan holds what looks like a credential", href: `/p/${w.pageId}/history`, context: "Sales" });
    expect(rows[0]!.body).toMatch(/^Version 2, line 5: an AWS key\. It cannot be shared, put in a room or exported until/);

    resend.sent.length = 0;
    await sendMailFor(w.bea.id, resend.url);
    await sendMailFor(w.ada.id, resend.url);
    expect(resend.sent.map((m) => m.to[0]).sort()).toEqual([w.ada.email, w.bea.email].sort());
    for (const m of resend.sent) expect(`${m.subject}${m.text}${m.html}`).not.toContain(VALUE);
    for (const r of rows) expect(`${r.title}${r.body}`).not.toContain(VALUE);
  });
});
