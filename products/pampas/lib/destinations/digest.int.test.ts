import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MailMessage } from "@/lib/email/transport";
import { db, sql } from "@/lib/db/client";
import { auditEvents, deliveries, deliveryAttempts, destinations, jobOutbox, responses, users } from "@/lib/db/schema";
import { publishForm } from "@/lib/forms/publish";
import { importDefinition } from "@/lib/forms/service";
import { newId } from "@/lib/ids";
import { createDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { resetDb } from "@/lib/test/db";

const mail = vi.hoisted(() => ({ refuses: (_to: string): boolean => false, sent: [] as MailMessage[] }));
vi.mock("@/lib/email/transport", async (original) => ({
  ...(await original<object>()),
  sendMail: async (msg: MailMessage) => {
    if (mail.refuses(msg.to)) throw new Error("550 mailbox unavailable");
    mail.sent.push(msg);
    return { outcome: "accepted" };
  },
}));

import { runDelivery } from "./deliver";
import { runDigestSweep } from "./digest";
import { createDestination, updateDestination } from "./service";

const HOUR = 3_600_000;
const ruth = { type: "user", id: "usr_ruth" } as const;
const FORM = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [{ id: "q", key: "q", type: "short_text", label: "Q", pageId: "p1" }],
  screens: { thankYou: { title: "Thanks" } },
};
const DAILY = { type: "email_notify", to: ["team@example.test"], frequency: "daily" };

/** A published form with a daily digest and one response waiting for it. */
async function setup() {
  const { formId } = await importDefinition(FORM, { key: "callback", name: "Call me", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  const made = await createDestination(ruth, formId, DAILY);
  if ("error" in made) throw new Error(made.error);
  const draft = await createDraft({ formKey: "callback", hidden: {}, utm: {} });
  if ("error" in draft) throw new Error(draft.error);
  await sql`UPDATE responses SET started_at = started_at - interval '60 seconds' WHERE id = ${draft.responseId}`;
  const sent = await submitDraft(draft.resumeToken, { answers: { q: "Hello" } }, { nowDate: "2026-12-22" });
  if (!sent.ok) throw new Error(sent.code);
  return { formId, destinationId: made.id, responseId: draft.responseId };
}
const states = async () => (await db.select({ status: deliveries.status }).from(deliveries)).map((d) => d.status);

beforeEach(async () => {
  mail.refuses = () => false;
  mail.sent = [];
  await resetDb();
});

describe("a digest", () => {
  it("counts everything that waited, however much, and lists the first 200", async () => {
    const { destinationId, responseId } = await setup();
    const [first] = await db.select().from(responses).where(eq(responses.id, responseId));
    const more = Array.from({ length: 1249 }, () => ({ ...first!, id: newId("rsp"), resumeTokenHash: newId("rsp"), rightsTokenHash: null }));
    await db.insert(responses).values(more);
    await db.insert(deliveries).values(more.map((r) => ({ id: newId("dlv"), destinationId, event: "response.submitted", responseId: r.id })));

    expect(await runDigestSweep("job_a")).toMatchObject({ digests: 1 });
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.subject).toContain("1250 new responses");
    expect(mail.sent[0]!.text).toContain("And 1050 more: ");
    expect(new Set(await states())).toEqual(new Set(["delivered"]));
    expect(await db.select().from(deliveryAttempts)).toHaveLength(1250);
  });

  it("records each refusal, gives up after eight hourly tries, and says so once", async () => {
    const { destinationId } = await setup();
    mail.refuses = () => true;
    const start = Date.now();
    for (let hour = 0; hour < 7; hour += 1) await runDigestSweep(`job_${hour}`, new Date(start + hour * HOUR));
    expect(await states()).toEqual(["failed"]);
    for (let hour = 7; hour < 10; hour += 1) await runDigestSweep(`job_${hour}`, new Date(start + hour * HOUR));
    const [row] = await db.select().from(deliveries);
    expect(row).toMatchObject({ status: "dead", attempts: 8, lastError: "550 mailbox unavailable" });
    expect(await db.select().from(deliveryAttempts)).toHaveLength(8);
    expect(await db.select().from(auditEvents).where(eq(auditEvents.action, "delivery.dead"))).toHaveLength(1);
    const [dest] = await db.select().from(destinations).where(eq(destinations.id, destinationId));
    expect(dest).toMatchObject({ consecutiveFailures: 8, lastDigestAt: null });
  });

  it("that waits when the setting becomes each response is sent then, one email a response", async () => {
    const { formId, destinationId } = await setup();
    const queued = () => db.select({ payload: jobOutbox.payload }).from(jobOutbox).where(eq(jobOutbox.kind, "delivery.run"));
    // Another daily save queues nothing: the digest still has them.
    expect(await updateDestination(ruth, formId, destinationId, DAILY)).toEqual({ ok: true });
    expect(await queued()).toHaveLength(0);
    expect(await updateDestination(ruth, formId, destinationId, { ...DAILY, frequency: "immediate" })).toEqual({ ok: true });
    const jobs = await queued();
    expect(jobs).toHaveLength(1);
    await runDelivery(String(jobs[0]!.payload.deliveryId));
    expect(mail.sent.map((m) => m.to)).toEqual(["team@example.test"]);
    expect(await states()).toEqual(["delivered"]);
  });
});

describe("the managers' daily digest", () => {
  it("reaches everyone but the address that refuses, once a day", async () => {
    await setup();
    await db.update(deliveries).set({ status: "dead" });
    await db.insert(users).values(["ann", "bad", "cleo"].map((n) => ({ id: `usr_${n}`, email: `${n}@example.test`, name: n, role: "admin" as const })));
    mail.refuses = (to) => to.startsWith("bad");
    const start = Date.now();
    expect(await runDigestSweep("job_a", new Date(start))).toMatchObject({ ownerDigests: 1 });
    expect(await runDigestSweep("job_b", new Date(start + HOUR))).toMatchObject({ ownerDigests: 0 });
    expect(mail.sent.map((m) => m.to).sort()).toEqual(["ann@example.test", "cleo@example.test"]);
  });
});
