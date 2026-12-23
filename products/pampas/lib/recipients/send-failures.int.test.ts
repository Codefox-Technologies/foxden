import { asc, eq, sql as dsql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MailMessage } from "@/lib/email/transport";
import { db } from "@/lib/db/client";
import { auditEvents, recipients } from "@/lib/db/schema";
import { publishForm } from "@/lib/forms/publish";
import { importDefinition } from "@/lib/forms/service";
import { resetDb } from "@/lib/test/db";

/** The mail service, refusing the addresses a test names and taking the rest. */
const mail = vi.hoisted(() => ({ refuses: (_to: string): boolean => false, tried: [] as string[], sent: [] as string[] }));
vi.mock("@/lib/email/transport", async (original) => ({
  ...(await original<object>()),
  sendMail: async (msg: MailMessage) => {
    mail.tried.push(msg.to);
    if (mail.refuses(msg.to)) throw Object.assign(new Error(`550 no such user ${msg.to}`), { responseCode: 550 });
    mail.sent.push(msg.to);
    return { outcome: "accepted" };
  },
}));

import { runReminderSweep, sendRemindersNow } from "./reminders";
import { addRecipients, sendUnsentInvites } from "./service";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const operator = { type: "user", id: "usr_ruth" } as const;
const FORM = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [{ id: "q", key: "q", type: "short_text", label: "Q", pageId: "p1" }],
  screens: { thankYou: { title: "Thanks" } },
};

async function invited(key: string, emails: string[]): Promise<string> {
  const { formId } = await importDefinition(FORM, { key, name: key, dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  await addRecipients(formId, operator, emails.map((email) => ({ email })), { authMode: "link", singleUse: false });
  // One insert gives them one created_at: spread them out, in the order they were named.
  for (const [i, email] of emails.entries()) {
    await db.update(recipients).set({ createdAt: new Date(Date.now() - (emails.length - i) * 1000) }).where(eq(recipients.email, email));
  }
  return formId;
}
/** Everyone was invited four days ago and has not answered. */
const waitFourDays = () => db.update(recipients).set({ status: "sent", updatedAt: new Date(Date.now() - 4 * DAY) });
const failures = () => db.select().from(auditEvents).where(eq(auditEvents.action, "recipient.send_failed")).orderBy(asc(auditEvents.at));

beforeEach(async () => {
  mail.refuses = () => false;
  mail.tried = [];
  mail.sent = [];
  await resetDb();
});

describe("an address the mail service refuses", () => {
  it("does not keep the reminders of anybody else, on any form, and is tried again a day later", async () => {
    await invited("first", ["bad@example.test", "ada@example.test"]);
    await invited("second", ["bea@example.test"]);
    await waitFourDays();
    mail.refuses = (to) => to.startsWith("bad");

    const now = new Date();
    expect(await runReminderSweep("job_a", now)).toEqual({ sent: 2 });
    expect([...mail.sent].sort()).toEqual(["ada@example.test", "bea@example.test"]);
    const [bad] = await db.select().from(recipients).where(eq(recipients.email, "bad@example.test"));
    expect(bad).toMatchObject({ reminderCount: 0, lastRemindedAt: null });
    // The entry says who and why without the address.
    const recorded = await failures();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ targetId: bad!.id, meta: { email: "reminder", reason: "550" } });
    expect(JSON.stringify(recorded)).not.toContain("example.test");

    mail.tried = [];
    await runReminderSweep("job_b", new Date(now.getTime() + HOUR));
    expect(mail.tried).toEqual([]);
    await runReminderSweep("job_c", new Date(now.getTime() + DAY + HOUR));
    expect(mail.tried).toEqual(["bad@example.test"]);
  });

  it("gets no more reminders after five failures", async () => {
    await invited("first", ["bad@example.test"]);
    await waitFourDays();
    mail.refuses = () => true;
    for (let run = 0; run < 7; run += 1) {
      await runReminderSweep(`job_${run}`);
      await db.update(auditEvents).set({ at: dsql`${auditEvents.at} - interval '25 hours'` }).where(eq(auditEvents.action, "recipient.send_failed"));
    }
    expect(mail.tried).toHaveLength(5);
  });

  it("stops a run after five failures in a row, and the next one starts with the people it did not reach", async () => {
    await invited("first", Array.from({ length: 7 }, (_, i) => `p${i}@example.test`));
    await waitFourDays();
    mail.refuses = () => true;
    await runReminderSweep("job_a");
    expect(mail.tried).toHaveLength(5);
    const reached = [...mail.tried];
    mail.tried = [];
    mail.refuses = () => false;
    expect(await runReminderSweep("job_b")).toEqual({ sent: 2 });
    expect(mail.tried.some((to) => reached.includes(to))).toBe(false);
  });

  it("does not keep an invite from the people added after it, and the count says so", async () => {
    const formId = await invited("first", ["bad@example.test", "ada@example.test", "bea@example.test"]);
    mail.refuses = (to) => to.startsWith("bad");
    expect(await sendUnsentInvites(formId, operator)).toEqual({ attempted: 3, sent: 2, failed: 1, missing: 0, notTried: 0, stopped: null });
    const left = await db.select({ email: recipients.email }).from(recipients).where(eq(recipients.status, "created"));
    expect(left).toEqual([{ email: "bad@example.test" }]);
  });

  it("gives its place up to the untried when a run of invites had to stop", async () => {
    const formId = await invited("first", [...Array.from({ length: 5 }, (_, i) => `bad${i}@example.test`), "ada@example.test"]);
    mail.refuses = (to) => to.startsWith("bad");
    expect(await sendUnsentInvites(formId, operator)).toMatchObject({ sent: 0, failed: 5, notTried: 1, stopped: "send_failed" });
    expect(await sendUnsentInvites(formId, operator)).toMatchObject({ sent: 1, failed: 5 });
    expect(mail.sent).toEqual(["ada@example.test"]);
  });

  it("is counted by send-now, which goes on to invite and remind everyone else", async () => {
    const formId = await invited("first", ["bad@example.test", "ada@example.test", "worse@example.test", "bea@example.test"]);
    await db.update(recipients).set({ status: "sent" }).where(eq(recipients.email, "worse@example.test"));
    await db.update(recipients).set({ status: "opened" }).where(eq(recipients.email, "bea@example.test"));
    mail.refuses = (to) => /^(bad|worse)/.test(to);
    expect(await sendRemindersNow(formId, operator)).toEqual({ invited: 1, reminded: 1, skipped: 0, failed: 2 });
    expect([...mail.sent].sort()).toEqual(["ada@example.test", "bea@example.test"]);
  });
});
