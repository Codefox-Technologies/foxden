import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, sql } from "@/lib/db/client";
import { recipients, users } from "@/lib/db/schema";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { acceptResponseAsOperator } from "@/lib/responses/admin";
import { runRetentionSweep } from "@/lib/retention/sweep";
import { createSession } from "@/lib/auth/session";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { resetDb } from "@/lib/test/db";
import { clearNotifications, feed, hrefFor, markRead, notifyForm, preferences, unreadCount } from "./service";
import { TOPICS } from "./topics";
import { DELETE, GET } from "@/app/api/notifications/route";
import { POST as postRead } from "@/app/api/notifications/read/route";
import { GET as getPreferences, PATCH as patchPreferences } from "@/app/api/notifications/preferences/route";
import contact from "../../templates/contact.json";

const cookieJar = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const part = cookieJar.value?.split(";").map((p) => p.trim()).find((p) => p.startsWith(`${name}=`));
      return part ? { name, value: part.slice(name.length + 1) } : undefined;
    },
  }),
}));

const access = vi.hoisted(() => ({ denied: new Set<string>() }));
vi.mock("@/lib/access/feed", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/access/feed")>(),
  decideAccess: async (id: string) => ({ allow: !access.denied.has(id), wouldDeny: access.denied.has(id), reason: null }),
}));

const good = { name: "Ada", email: "ada@example.com", reason: "build", message: "hi" };

async function people() {
  await db.insert(users).values([
    { id: "usr_owner", email: "owner@example.test", name: "Owner", role: "member" },
    { id: "usr_admin", email: "admin@example.test", name: "Admin", role: "admin" },
    { id: "usr_other", email: "other@example.test", name: "Other", role: "member" },
    { id: "usr_agent", email: "agent@example.test", name: "Agent", role: "member", kind: "agent" },
  ]);
}

async function published(responseLimit?: number) {
  const def = responseLimit ? { ...contact, settings: { ...contact.settings, closing: { responseLimit } } } : contact;
  const { formId } = await importDefinition(def, { key: "contact", name: "Contact", dev: true });
  await sql`UPDATE forms SET created_by = 'usr_owner' WHERE id = ${formId}`;
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  return formId;
}

async function submit(opts: { hp?: string; recipientId?: string } = {}) {
  const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
  if ("error" in d) throw new Error(d.error);
  // Past the minimum fill time, so a clean submit is not flagged.
  await sql`UPDATE responses SET started_at = started_at - interval '10 seconds', recipient_id = ${opts.recipientId ?? null} WHERE id = ${d.responseId}`;
  const r = await submitDraft(d.resumeToken, { answers: good, hp: opts.hp }, { nowDate: "2026-08-20" });
  if (!r.ok) throw new Error(r.code);
  return r.responseId;
}

const rowsFor = (userId: string) => sql`SELECT event, count, response_id, read_at FROM notifications WHERE user_id = ${userId} ORDER BY created_at`;

describe("notifications", () => {
  beforeEach(async () => {
    await resetDb();
    await people();
    access.denied.clear();
  });

  it("a person whose Pampas access Admin took away hears nothing, though their row keeps its role", async () => {
    const formId = await published();
    access.denied.add("usr_admin");
    await notifyForm(db, { event: "delivery.failed", formId, detail: "webhook" });
    expect(await rowsFor("usr_admin")).toEqual([]);
    expect((await rowsFor("usr_owner")).map((r) => r.event)).toEqual(["delivery.failed"]);
  });

  it("a submit tells the form's creator and every manager, never another member or an agent", async () => {
    await published();
    const responseId = await submit();
    for (const id of ["usr_owner", "usr_admin"]) expect(await rowsFor(id)).toEqual([{ event: "response.submitted", count: 1, response_id: responseId, read_at: null }]);
    for (const id of ["usr_other", "usr_agent"]) expect(await rowsFor(id)).toEqual([]);
  });

  it("coalesces a busy form into one unread row that counts, and starts afresh once read", async () => {
    const formId = await published();
    await submit();
    await submit();
    const third = await submit();
    expect(await rowsFor("usr_admin")).toEqual([{ event: "response.submitted", count: 3, response_id: third, read_at: null }]);
    const [row] = await feed("usr_admin");
    expect(row).toMatchObject({ count: 3, formName: "Contact", href: `/forms/${formId}/responses` });
    expect(await markRead("usr_admin")).toBe(1);
    await submit();
    const after = await rowsFor("usr_admin");
    expect(after.map((r) => r.count)).toEqual([3, 1]);
    expect(await unreadCount("usr_admin")).toBe(1);
  });

  it("spam and an invited person's completion are their own events, linked to the right page", async () => {
    const formId = await published();
    const spam = await submit({ hp: "gotcha" });
    await db.insert(recipients).values({ id: "rcp_jane", formId, email: "jane@example.com", name: "Jane", tokenHash: "h-jane" });
    await submit({ recipientId: "rcp_jane" });
    const rows = await feed("usr_owner");
    expect(rows.map((r) => [r.event, r.actor])).toEqual([["recipient.completed", "Jane"], ["response.spam", null]]);
    expect(rows[1]!.href).toBe(`/forms/${formId}/responses/${spam}`);
    // Erased with the recipient: the feed never outlives the respondent's own row.
    await sql`DELETE FROM recipients WHERE id = 'rcp_jane'`;
    expect((await feed("usr_owner"))[0]!.actor).toBeNull();
  });

  it("a failed delivery links to the form's destinations, and a test-mode preview tells nobody", async () => {
    const formId = await published();
    await notifyForm(db, { event: "delivery.failed", formId, detail: "webhook" });
    expect((await feed("usr_admin"))[0]).toMatchObject({ event: "delivery.failed", detail: "webhook", href: `/forms/${formId}/destinations` });
    await sql`UPDATE forms SET test_mode = true`;
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await sql`UPDATE responses SET test_mode = true WHERE id = ${d.responseId}`;
    await submitDraft(d.resumeToken, { answers: good }, { nowDate: "2026-08-20" });
    expect((await rowsFor("usr_admin")).map((r) => r.event)).toEqual(["delivery.failed"]);
  });

  it("accepting a held response is a new response to everyone but the person who accepted it", async () => {
    const formId = await published();
    const held = await submit({ hp: "gotcha" });
    await markRead("usr_admin");
    await markRead("usr_owner");
    expect(await acceptResponseAsOperator(formId, held, { type: "user", id: "usr_owner" })).toMatchObject({ ok: true });
    expect((await rowsFor("usr_admin")).filter((r) => r.read_at === null)).toEqual([{ event: "response.submitted", count: 1, response_id: held, read_at: null }]);
    expect((await rowsFor("usr_owner")).filter((r) => r.read_at === null)).toEqual([]);
    // A second accept matches nothing and tells nobody again.
    expect(await acceptResponseAsOperator(formId, held, { type: "user", id: "usr_owner" })).toEqual({ ok: false, code: "not_flagged" });
    expect((await rowsFor("usr_admin")).filter((r) => r.read_at === null)).toHaveLength(1);
  });

  it("the submit that fills a form tells its people once, linked to the builder where the limit lives", async () => {
    const formId = await published(2);
    await submit();
    expect((await rowsFor("usr_admin")).map((r) => r.event)).toEqual(["response.submitted"]);
    await submit();
    expect((await rowsFor("usr_admin")).map((r) => r.event)).toEqual(["response.submitted", "form.full"]);
    const full = (await feed("usr_owner")).find((r) => r.event === "form.full");
    expect(full).toMatchObject({ formName: "Contact", href: `/forms/${formId}/build` });
  });

  it("hrefFor sends a one-response row to that response and a count to the list", () => {
    expect(hrefFor({ event: "response.submitted", formId: "f", responseId: "r", count: 1 })).toBe("/forms/f/responses/r");
    expect(hrefFor({ event: "response.spam", formId: "f", responseId: "r", count: 2 })).toBe("/forms/f/responses?filter=spam");
    expect(hrefFor({ event: "form.busy", formId: "f", responseId: null, count: 1 })).toBe("/forms/f/share");
    expect(hrefFor({ event: "recipient.completed", formId: "f", responseId: null, count: 1 })).toBe("/forms/f/responses");
  });

  it("clear and mark-read are scoped to their person", async () => {
    await published();
    await submit();
    const [mine] = await feed("usr_admin");
    expect(await markRead("usr_owner", [mine!.id])).toBe(0);
    expect(await clearNotifications("usr_owner", [mine!.id])).toBe(0);
    expect(await clearNotifications("usr_admin", [mine!.id])).toBe(1);
    expect(await feed("usr_owner")).toHaveLength(1);
  });

  it("the retention sweep drops rows past 90 days", async () => {
    await published();
    await submit();
    await sql`UPDATE notifications SET created_at = now() - interval '91 days' WHERE user_id = 'usr_owner'`;
    const counts = await runRetentionSweep("job_test");
    expect(counts.notifications).toBe(1);
    expect(await rowsFor("usr_owner")).toEqual([]);
    expect(await rowsFor("usr_admin")).toHaveLength(1);
  });

  describe("choices", () => {
    const mails = () => sql`SELECT payload FROM job_outbox WHERE kind = 'email.send' ORDER BY created_at`;

    it("nobody is mailed on the defaults, and everyone keeps the feed row", async () => {
      await published();
      await submit();
      expect(await mails()).toEqual([]);
      expect(await rowsFor("usr_owner")).toHaveLength(1);
      expect(await rowsFor("usr_admin")).toHaveLength(1);
    });

    it("a feed switched off writes no row for that person, and at once enqueues one short email with the form and a link", async () => {
      const formId = await published();
      await preferences.apply(db, "usr_admin", TOPICS, { email: {}, inbox: { responses: false } });
      await preferences.apply(db, "usr_owner", TOPICS, { email: { responses: "now" }, inbox: {} });
      const responseId = await submit();
      expect(await rowsFor("usr_admin")).toEqual([]);
      expect(await rowsFor("usr_owner")).toHaveLength(1);
      const queued = await mails();
      expect(queued).toHaveLength(1);
      expect(queued[0]!.payload).toMatchObject({ to: "owner@example.test", subject: "[Contact] New response", emailType: "notification" });
      expect(queued[0]!.payload.text).toContain(`/forms/${formId}/responses/${responseId}`);
    });

    it("a choice is per topic: switching off new responses still hears about spam", async () => {
      await published();
      await preferences.apply(db, "usr_admin", TOPICS, { email: {}, inbox: { responses: false } });
      await submit({ hp: "gotcha" });
      expect((await rowsFor("usr_admin")).map((r) => r.event)).toEqual(["response.spam"]);
    });
  });

  describe("routes", () => {
    async function signIn(userId: string) {
      const { token } = await createSession(db, userId, { ip: "192.0.2.1", userAgent: "notifications-test" });
      cookieJar.value = `${SESSION_COOKIE}=${token}`;
    }
    const json = (method: string, body?: unknown) => new Request("http://localhost:3000/api/notifications", { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

    it("refuses without a session", async () => {
      cookieJar.value = null;
      expect((await GET()).status).toBe(401);
      expect((await postRead(json("POST", {}))).status).toBe(401);
      expect((await DELETE(json("DELETE", {}))).status).toBe(401);
    });

    it("preferences: GET is the session's own choices, PATCH changes them and refuses what is not a choice", async () => {
      await signIn("usr_owner");
      const prefs = (body: unknown, origin = "http://localhost:3000") =>
        new Request("http://localhost:3000/api/notifications/preferences", { method: "PATCH", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });
      type Topic = { id: string; email: string; inbox: boolean };
      const before = await (await getPreferences()).json();
      expect(before.topics.map((t: Topic) => [t.id, t.email, t.inbox])).toEqual([
        ["responses", "off", true], ["completions", "off", true], ["spam", "off", true], ["closing", "off", true], ["deliveries", "off", true],
      ]);
      expect((await patchPreferences(prefs({ choices: { responses: "now" } }, "https://evil.example"))).status).toBe(403);
      expect((await patchPreferences(prefs({ choices: { responses: "digest" } }))).status).toBe(400);
      const after = await (await patchPreferences(prefs({ choices: { spam: "now" }, inbox: { deliveries: false } }))).json();
      expect(after.topics.find((t: Topic) => t.id === "spam")).toMatchObject({ email: "now", own: true });
      expect(after.topics.find((t: Topic) => t.id === "deliveries")).toMatchObject({ inbox: false, email: "off", own: true });
      // Someone else's choices are untouched.
      expect((await preferences.choicesOf(db, "usr_admin", TOPICS)).spam).toEqual({ inbox: true, email: "off", own: false });
    });

    it("GET is the session's own feed; POST read and DELETE take ids or everything", async () => {
      await published();
      await submit();
      await signIn("usr_admin");
      const body = await (await GET()).json();
      expect(body).toMatchObject({ unread: 1, data: [{ event: "response.submitted", count: 1, readAt: null }] });
      expect(await (await postRead(json("POST", { ids: [body.data[0].id] }))).json()).toEqual({ marked: 1 });
      expect((await (await GET()).json()).unread).toBe(0);
      expect(await (await DELETE(json("DELETE"))).json()).toEqual({ cleared: 1 });
      expect((await (await GET()).json()).data).toEqual([]);
      // The owner's row is untouched by the admin's clear.
      expect(await feed("usr_owner")).toHaveLength(1);
    });
  });
});
