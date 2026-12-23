import net from "node:net";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SUITE_DOOR_HEADER } from "@codefox/shared/suite/message.ts";
import { lintEmail } from "@codefox/shared/email/lint.ts";
import { newId } from "@/common/ids";

process.env.ARCTIC_WEBHOOK_SECRET = "arctic-follow-up-secret-0123456789abcdef";
process.env.RECALL_ORIGIN = "https://meet.test.invalid";

const mails: string[] = [];
let refuse = false;
const server = net.createServer((socket) => {
  let data = "";
  let inMessage = false;
  socket.write("220 test\r\n");
  socket.on("data", (chunk) => {
    data += chunk.toString("utf8");
    if (inMessage) {
      if (!data.endsWith("\r\n.\r\n")) return;
      mails.push(data);
      inMessage = false;
      data = "";
      return void socket.write("250 taken\r\n");
    }
    for (let i = data.indexOf("\r\n"); i >= 0 && !inMessage; i = data.indexOf("\r\n")) {
      const line = data.slice(0, i);
      data = data.slice(i + 2);
      if (line.startsWith("RCPT") && refuse) socket.write("550 no\r\n");
      else if (line === "DATA") {
        inMessage = true;
        socket.write("354 go\r\n");
      } else socket.write("250 ok\r\n");
    }
  });
  socket.on("error", () => {});
});
const decoded = (mail: string) => mail.split(/\r\n--fennec-[^\r]*\r\n/).map((part) => {
  const [head, ...body] = part.split("\r\n\r\n");
  return /base64/.test(head!) ? Buffer.from(body.join("").replace(/\r\n\.\r\n$/, ""), "base64").toString("utf8") : "";
}).filter(Boolean);

describe("the follow-up to a meeting", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let s: typeof import("@/db/schema");
  let agreed: typeof import("@/modules/meetings/agreed");
  let follow: typeof import("@/modules/meetings/follow-up");
  let deliver: () => Promise<unknown>;
  let t: import("@/modules/proposals/quote-print").Translate;
  const stamp = Date.now().toString(36);
  const meetingId = `mtg_follow_${stamp}`;
  const ids = { user: newId("usr"), brand: newId("brd"), pipeline: newId("pip"), stage: newId("stg"), ana: newId("cnt"), dana: newId("cnt"), stranger: newId("cnt"), deal: newId("dl"), lead: newId("ld") };
  const mail = (who: string) => `${who}-${stamp}@santini.test`;
  const sam = { id: ids.user, name: "Sam Field", email: `sam-${stamp}@larkmoor.test` };
  const on = { dealId: ids.deal };

  let arctic: "up" | "down" = "up";
  const items = [
    { text: "Send the revised drawings", owner: "Sam", ownerEmail: sam.email, done: false, due: "2026-12-30" },
    { text: "Book the survey", owner: "Sam", ownerEmail: sam.email, done: true, due: null },
    { text: "Share the floor plan", owner: "Dana Test", ownerEmail: mail("dana"), done: false, due: null },
  ];
  const draft = async (to = 0) => {
    const [meeting] = await agreed.meetingsAgreed(db, on);
    const people = await follow.followUpRecipients(db, on, meeting!.guests);
    return { meeting: meeting!, people, ...follow.followUpDraft(meeting!, { firstName: people[to]!.firstName, sender: sam.name, seller: "Larkmoor", next: null }, t) };
  };
  const send = (over: object = {}) => follow.sendFollowUp(db, { on, meetingId, contactId: ids.dana, subject: "Following up", message: "Hello Dana,\n\nWe will:\n- Send the drawings", ...over }, sam, t);

  beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    process.env.SMTP_URL = `smtp://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
    process.env.APP_ORIGIN = "https://crm.test.invalid";
    delete process.env.RESEND_API_KEY;
    vi.stubGlobal("fetch", async () => (arctic === "up" ? Response.json({ meetings: [{ meetingId, items }] }, { headers: { [SUITE_DOOR_HEADER]: "1" } }) : new Response(null, { status: 502 })));
    ({ db, sql } = await import("@/db/client"));
    s = await import("@/db/schema");
    agreed = await import("@/modules/meetings/agreed");
    follow = await import("@/modules/meetings/follow-up");
    t = await (await import("@/mcp/quote-words")).wordsOf("agreed");
    const slug = ids.pipeline.toLowerCase();
    await db.insert(s.users).values({ id: sam.id, email: sam.email, name: sam.name, role: "member" });
    await db.insert(s.brands).values({ id: ids.brand, name: "Larkmoor", slug: `b-${slug}`, fromEmail: "sales@larkmoor.test" });
    await db.insert(s.pipelines).values({ id: ids.pipeline, brandId: ids.brand, name: "Sales", slug: `p-${slug}` });
    await db.insert(s.pipelineStages).values({ id: ids.stage, pipelineId: ids.pipeline, name: "Discovery", slug: "discovery", position: 0 });
    const contact = (id: string, firstName: string, who: string) => ({ id, firstName, lastName: "Test", email: mail(who), normalizedEmail: mail(who) });
    await db.insert(s.contacts).values([contact(ids.ana, "Ana", "ana"), contact(ids.dana, "Dana", "dana"), contact(ids.stranger, "Not", "stranger")]);
    await db.insert(s.deals).values({ id: ids.deal, title: "Racking", pipelineId: ids.pipeline, stageId: ids.stage, contactId: ids.ana, ownerId: sam.id });
    await db.insert(s.dealContacts).values({ id: newId("dc"), dealId: ids.deal, contactId: ids.dana });
    const meeting = {
      meetingId, title: "Site visit", startedAt: "2026-12-20T09:00:00.000Z", durationSec: 1800, organizerEmail: sam.email,
      attendees: [{ email: mail("dana"), name: "Dana Test", external: true }, { email: sam.email, name: "Sam Field", external: false }],
      summary: { tldr: "Agreed the layout.", decisions: [], actionItems: items.map(({ text, owner }) => ({ text, owner })) },
    };
    await db.insert(s.webhookDeliveries).values({ id: newId("whd"), source: "recall", idempotencyKey: `recall:${meetingId}`, payload: meeting, status: "processed" });
    const parsed = (await import("@/modules/capture/arctic-webhook")).normalizeArcticMeeting(meeting);
    const { processRecallMeeting } = await import("@/modules/capture/service");
    deliver = () => db.transaction((tx) => processRecallMeeting(tx, parsed));
    await deliver();
  });
  afterEach(() => void (arctic = "up"));
  afterAll(async () => {
    vi.unstubAllGlobals();
    server.close();
    await sql.end();
  });

  it("is written from what Arctic says now, to whoever was there first", async () => {
    const { people, message, subject } = await draft();
    // Ana is the opportunity's main contact; Dana was in the meeting.
    expect(people.map((p) => p.firstName)).toEqual(["Dana", "Ana"]);
    expect(subject).toBe("Following up: Site visit");
    expect(message).toMatch(/^Hello Dana,\n\nThank you for your time on 20 December\. Here is what we agreed\.\n\nWe will:\n- Send the revised drawings \(by 30 December\)\n\nYou will:\n- Share the floor plan\n\n/);
    expect(message).toContain("Sam Field\nLarkmoor");
    const next = follow.followUpDraft((await draft()).meeting, { firstName: "Dana", sender: "Sam", seller: "Larkmoor", next: new Date("2026-12-28T06:00:00Z") }, t);
    expect(next.message).toMatch(/We speak again on 28 December, 10:00 \(.+\)\./);
    // Ticked in Arctic, so it is not news to them.
    expect(message).not.toContain("Book the survey");
  });

  it("with Arctic down, is written from the meeting as it arrived", async () => {
    arctic = "down";
    expect((await draft()).message).toContain("- Book the survey");
  });

  it("goes to nobody who is not on the record, or has unsubscribed, and a refused mail records nothing", async () => {
    await expect(send({ contactId: ids.stranger })).rejects.toThrow("Nobody on this record");
    await expect(send({ meetingId: "mtg_other" })).rejects.toThrow("not on this record");
    await expect(send({ message: "  " })).rejects.toThrow("Write a subject");
    await db.update(s.contacts).set({ emailUnsubscribedAt: new Date() }).where(eq(s.contacts.id, ids.dana));
    await expect(send()).rejects.toThrow("unsubscribed");
    await db.update(s.contacts).set({ emailUnsubscribedAt: null }).where(eq(s.contacts.id, ids.dana));
    refuse = true;
    await expect(send()).rejects.toThrow("did not confirm");
    refuse = false;
    expect(mails).toHaveLength(0);
    expect((await draft()).meeting.followedUp).toBeNull();
  });

  it("is sent once: on the timeline, said on the meeting, and a second only by somebody who knows of the first", async () => {
    expect(await send()).toEqual({ to: mail("dana"), name: "Dana Test" });
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatch(new RegExp(`Reply-To: .*${sam.email}`, "i"));
    const [text, html] = decoded(mails[0]!);
    expect(text).toContain("- Send the drawings");
    expect(lintEmail({ subject: "Following up", html: html!, text: text! })).toEqual([]);
    const sent = await db.select().from(s.activities).where(eq(s.activities.contactId, ids.dana));
    expect(sent.filter((a) => a.kind === "email_sent")).toMatchObject([{ dealId: ids.deal, actorUserId: sam.id, title: "Email sent: Following up" }]);
    // The notes arriving again keep it noted.
    await deliver();
    expect((await draft()).meeting.followedUp).toMatchObject({ to: "Dana Test" });
    await expect(send()).rejects.toThrow("A colleague has just sent");
    expect(mails).toHaveLength(1);
    await send({ again: true, contactId: ids.ana });
    expect(mails).toHaveLength(2);
  });

  it("is offered to somebody who is still a lead too", async () => {
    const kim = newId("cnt");
    await db.insert(s.contacts).values({ id: kim, firstName: "Kim", lastName: "Lee", email: mail("kim"), normalizedEmail: mail("kim") });
    await db.insert(s.leads).values({ id: ids.lead, contactId: kim, brandId: ids.brand, source: "website" });
    await db.insert(s.activities).values({ id: newId("act"), kind: "meeting", subjectType: "contact", subjectId: kim, contactId: kim, title: "Meeting", payload: { source: "recall", recallMeetingId: meetingId } });
    const lead = { contactId: kim };
    expect(await agreed.meetingsAgreed(db, lead)).toHaveLength(1);
    await send({ on: lead, contactId: kim, again: true });
    expect(mails).toHaveLength(3);
    const task = await agreed.taskFromMeetingItem(db, { on: lead, meetingId, key: (await agreed.meetingsAgreed(db, lead))[0]!.items[0]!.key, actorUserId: sam.id });
    expect(task).toMatchObject({ ok: true, created: true });
  });
});
