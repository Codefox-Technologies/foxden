import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql as raw } from "drizzle-orm";
import { ProviderApiError } from "@codefox/shared/integrations/errors";
import { newId } from "@/common/ids";

// Before anything reads env(): both real providers, so both background syncs run.
process.env.GOOGLE_PROVIDER = "google";
process.env.MICROSOFT_PROVIDER = "microsoft";

/**
 * Microsoft 365 through the one sync brain (FNC-530). Graph and Gmail are
 * stubbed fetchers; the ledger, the activities, the leads and the Meetings box
 * below them are real. What has to hold: an Outlook mailbox lands on a
 * timeline exactly as a Gmail one does, a message both mailboxes hold is one
 * entry, and an Outlook invite moves a lead as a Google one does, including the
 * cancellation Graph has no tombstone for.
 */
const graph = vi.hoisted(() => ({
  mail: [] as unknown[],
  events: [] as unknown[],
  gone: new Set<string>(),
  asked: [] as string[][],
  window: [] as unknown[],
  windowFails: false,
  photo: (async () => null) as (email: string) => Promise<ArrayBuffer | null>,
}));
const gmail = vi.hoisted(() => ({ items: [] as unknown[] }));

vi.mock("@/modules/integrations/microsoft/graph", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  graphSearchAll: async () => ({ items: graph.mail, truncated: false }),
  graphListEvents: async () => graph.events,
  graphPhotoByEmail: (_token: string, email: string) => graph.photo(email),
  graphMailboxWindow: async () => {
    if (graph.windowFails) throw new Error("Graph said no");
    return graph.window;
  },
  graphEventsGone: async (_token: string, ids: string[]) => {
    graph.asked.push(ids);
    return new Set(ids.filter((id) => graph.gone.has(id)));
  },
}));
vi.mock("@/modules/contact-photos/scrape", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  portraitData: async () => "data:image/webp;base64,cG9ydHJhaXQ=",
}));
vi.mock("@/modules/integrations/microsoft/connection", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getAccessToken: async () => ({ accessToken: "ms-tok", accountEmail: "outlook-rep@seller.test" }),
}));
vi.mock("@/modules/integrations/google/google-api", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  gmailSearchAll: async () => ({ items: gmail.items, truncated: false }),
  calendarSearchEvents: async () => [],
}));
vi.mock("@/modules/integrations/google/connection", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getAccessToken: async () => ({ accessToken: "g-tok", accountEmail: "gmail-rep@seller.test" }),
}));

describe("Outlook mail and calendar through the shared sync", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let runAutoSync: typeof import("@/modules/integrations/google/auto-sync").runAutoSync;
  let runMicrosoftAutoSync: typeof import("@/modules/integrations/microsoft/sync").runMicrosoftAutoSync;
  let backfillMicrosoftContact: typeof import("@/modules/integrations/microsoft/sync").backfillMicrosoftContact;
  let createInboundLead: typeof import("@/modules/leads/service").createInboundLead;
  let setSetting: typeof import("@/modules/settings/registry").setSetting;
  let leadStageHistory: typeof import("@/modules/leads/stage-history").leadStageHistory;
  let listSyncedEmails: typeof import("@/modules/integrations/google/residue").listSyncedEmails;
  let outboundEmail: typeof import("@/modules/reporting/sent-emails").outboundEmail;
  let runEngagementRecompute: typeof import("@/modules/integrations/google/engagement-job").runEngagementRecompute;
  let importPhotos: typeof import("@/modules/integrations/panels").importPhotos;
  let microsoftPanel: typeof import("@/modules/integrations/panels").microsoftPanel;

  let brandId: string;
  let outlookRep: string;
  let gmailRep: string;
  let adminId: string;

  async function gate(on: boolean) {
    await db.transaction(async (tx) => {
      await setSetting(tx, "calendar_lead_status_from", "2026-09-01T00:00:00.000Z", adminId);
      await setSetting(tx, "calendar_lead_status_cap", "25", adminId);
      await setSetting(tx, "discovery_meeting_title", "", adminId);
      await setSetting(tx, "calendar_lead_status", on, adminId);
    });
  }

  async function seedLead(status?: string) {
    const tag = newId("t");
    const email = `ms-${tag}@buyer.test`;
    const { leadId, contactId } = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Thabo",
        lastName: "Nkosi",
        email,
        companyName: `Buyer ${tag}`,
        brandId,
        source: "manual",
        createSlaTask: false,
      }),
    );
    // Entered well before the evidence below: evidence older than the lead moves nothing.
    await db
      .update(schema.leads)
      .set({ ...(status ? { status } : {}), createdAt: new Date("2026-01-01T00:00:00.000Z") })
      .where(eq(schema.leads.id, leadId));
    return { leadId, contactId, email };
  }

  async function statusOf(leadId: string) {
    const [row] = await db.select({ status: schema.leads.status }).from(schema.leads).where(eq(schema.leads.id, leadId));
    return row!.status;
  }

  async function notesFor(contactId: string) {
    return db
      .select()
      .from(schema.activities)
      .where(and(eq(schema.activities.contactId, contactId), eq(schema.activities.kind, "note")));
  }

  async function meetingsFor(contactId: string) {
    return db
      .select()
      .from(schema.activities)
      .where(and(eq(schema.activities.contactId, contactId), eq(schema.activities.kind, "meeting")));
  }

  /** A message in the shape both clients return. */
  function message(from: string, to: string, over: Record<string, unknown> = {}) {
    return {
      id: newId("msg"),
      subject: "Proposal",
      from: { email: from },
      to: [{ email: to }],
      cc: [],
      receivedAt: "2026-10-05T08:00:00.000Z",
      snippet: "Thanks",
      body: "Thanks for the call.",
      webLink: null,
      messageIdHeader: `<${newId("mid")}@mail.test>`,
      autoReply: false,
      ...over,
    };
  }

  function event(email: string, over: Record<string, unknown> = {}) {
    return {
      id: `ms:${newId("uid")}`,
      subject: "Discovery call with Buyer",
      organizer: { email: "outlook-rep@seller.test", name: "Rep" },
      attendees: [{ email, name: "Thabo Nkosi", responseStatus: "accepted" }],
      start: "2026-09-22T10:00:00.000Z",
      end: "2026-09-22T11:00:00.000Z",
      created: "2026-09-15T08:00:00.000Z",
      status: null,
      ...over,
    };
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ runAutoSync } = await import("@/modules/integrations/google/auto-sync"));
    ({ runMicrosoftAutoSync, backfillMicrosoftContact } = await import("@/modules/integrations/microsoft/sync"));
    ({ createInboundLead } = await import("@/modules/leads/service"));
    ({ setSetting } = await import("@/modules/settings/registry"));
    ({ leadStageHistory } = await import("@/modules/leads/stage-history"));
    ({ listSyncedEmails } = await import("@/modules/integrations/google/residue"));
    ({ outboundEmail } = await import("@/modules/reporting/sent-emails"));
    ({ runEngagementRecompute } = await import("@/modules/integrations/google/engagement-job"));
    ({ importPhotos, microsoftPanel } = await import("@/modules/integrations/panels"));

    brandId = newId("br");
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Outlook Brand" });
    outlookRep = newId("usr");
    gmailRep = newId("usr");
    adminId = newId("usr");
    await db.insert(schema.users).values([
      { id: outlookRep, email: `orep-${outlookRep}@seller.test`, name: "Olive", role: "member" },
      { id: gmailRep, email: `grep-${gmailRep}@seller.test`, name: "Gabe", role: "member" },
      { id: adminId, email: `admin-${adminId}@seller.test`, name: "Admin", role: "admin" },
    ]);
    // Watermarks set, so each tick runs the incremental slice rather than a backfill.
    const watermark = new Date("2026-10-05T00:00:00.000Z");
    await db.insert(schema.microsoftConnections).values({
      userId: outlookRep,
      accountEmail: "outlook-rep@seller.test",
      tenantId: "t-one",
      tokenCache: "{}",
      autoSyncAt: watermark,
    });
    await db
      .insert(schema.googleConnections)
      .values({ userId: gmailRep, accountEmail: "gmail-rep@seller.test", tokenCache: "{}", autoSyncAt: watermark });
  }, 60_000);

  beforeEach(async () => {
    graph.mail = [];
    graph.events = [];
    graph.gone = new Set();
    graph.asked = [];
    gmail.items = [];
    await gate(false);
  });

  afterAll(async () => {
    await gate(false);
    await db.delete(schema.microsoftConnections).where(eq(schema.microsoftConnections.userId, outlookRep));
    await db.delete(schema.googleConnections).where(eq(schema.googleConnections.userId, gmailRep));
    await sql.end({ timeout: 5 });
  });

  it("writes an Outlook message onto the timeline as an Outlook note, and moves the lead as Gmail would", async () => {
    const { leadId, contactId, email } = await seedLead("outreach_attempted");
    const reply = message(email, "outlook-rep@seller.test");
    graph.mail = [reply];
    const summary = await runMicrosoftAutoSync();
    expect(summary).toMatchObject({ users: 1, emails: 1, errors: [] });

    const [note] = await notesFor(contactId);
    expect(note!.title).toBe("Email — Proposal");
    expect(note!.payload).toMatchObject({
      source: "outlook-sync",
      outlookMessageId: reply.id,
      messageIdHeader: reply.messageIdHeader,
      direction: "inbound",
      autoReply: false,
    });
    expect(note!.payload).not.toHaveProperty("gmailMessageId");
    expect(await statusOf(leadId)).toBe("contacted");
    const [move] = await leadStageHistory(db, leadId);
    expect(move).toMatchObject({ to: "contacted", source: "outlook-sync" });

    // The ledger is the shared one, and the synced-email list reads it as Outlook's.
    const [ledger] = await db
      .select()
      .from(schema.googleSyncedItems)
      .where(and(eq(schema.googleSyncedItems.externalId, reply.messageIdHeader), eq(schema.googleSyncedItems.contactId, contactId)));
    expect(ledger).toMatchObject({ itemKind: "email", userId: outlookRep, activityId: note!.id });
    const { rows } = await listSyncedEmails(db, 500);
    expect(rows.find((r) => r.ledgerId === ledger!.id)).toMatchObject({
      provider: "microsoft",
      outlookId: reply.id,
      gmailId: null,
      mailbox: "outlook-rep@seller.test",
      source: "outlook-sync",
    });

    // The watermark advanced on the Microsoft row, and nothing was noted against it.
    const [conn] = await db.select().from(schema.microsoftConnections).where(eq(schema.microsoftConnections.userId, outlookRep));
    expect(conn!.autoSyncNote).toBeNull();
    expect(conn!.autoSyncAt!.getTime()).toBeGreaterThan(new Date("2026-10-05T00:00:00.000Z").getTime());
  });

  it("counts a message the Outlook rep sent as outbound, an outreach attempt", async () => {
    const { leadId, contactId, email } = await seedLead();
    graph.mail = [message("outlook-rep@seller.test", email)];
    await runMicrosoftAutoSync();
    expect((await notesFor(contactId))[0]!.payload).toMatchObject({ direction: "outbound", senderUserId: outlookRep });
    expect(await statusOf(leadId)).toBe("outreach_attempted");
  });

  it("counts an Outlook invitation as the meeting it is, not as an email the rep wrote", async () => {
    const { contactId, email } = await seedLead();
    graph.mail = [
      message("outlook-rep@seller.test", email, { calendarMail: true, subject: "Discovery call" }),
      message("outlook-rep@seller.test", email, { subject: "Proposal" }),
    ];
    await runMicrosoftAutoSync();
    const counted = await db.execute<{ title: string }>(
      raw`SELECT a.title FROM activities a WHERE a.contact_id = ${contactId} AND ${outboundEmail("a")}`,
    );
    expect([...counted].map((r) => r.title)).toEqual(["Email — Proposal"]);
    expect(await notesFor(contactId)).toHaveLength(2); // still on the timeline, as Gmail's invitation is
  });

  describe("Reports › Engagement, with no Google service account", () => {
    const seller = "outlook-rep@seller.test";

    async function companyWith(tag: string) {
      const { contactId } = await seedLead();
      const [row] = await db.select({ companyId: schema.contacts.companyId }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
      await db.update(schema.contacts).set({ email: `buyer@${tag}.test`, normalizedEmail: `buyer@${tag}.test` }).where(eq(schema.contacts.id, contactId));
      return row!.companyId!;
    }

    const engagement = async (companyId: string) =>
      (await db.select().from(schema.companyEngagement).where(eq(schema.companyEngagement.companyId, companyId)))[0];

    it("counts a connected Outlook mailbox, once however many read the message", async () => {
      const tag = newId("d").toLowerCase();
      const companyId = await companyWith(tag);
      const mail = message(`buyer@${tag}.test`, seller);
      graph.window = [mail, mail];
      expect(await db.transaction((tx) => runEngagementRecompute(tx))).toBeGreaterThan(0);
      expect(await engagement(companyId)).toMatchObject({ messages90d: 1, inbound90d: 1, outbound90d: 0 });
    });

    it("keeps the last run's rows when a mailbox could not be read", async () => {
      const tag = newId("d").toLowerCase();
      const companyId = await companyWith(tag);
      graph.window = [message(`buyer@${tag}.test`, seller)];
      await db.transaction((tx) => runEngagementRecompute(tx));
      graph.windowFails = true;
      await db.transaction((tx) => runEngagementRecompute(tx));
      graph.windowFails = false;
      expect(await engagement(companyId)).toBeDefined();
    });
  });

  describe("directory photos", () => {
    const avatar = async (contactId: string) =>
      (await db.select({ url: schema.contacts.avatarUrl }).from(schema.contacts).where(eq(schema.contacts.id, contactId)))[0]!.url;

    it("fills a contact with no photo, and never replaces one", async () => {
      const blank = await seedLead();
      const kept = await seedLead();
      await db.update(schema.contacts).set({ avatarUrl: "https://example.test/mine.png" }).where(eq(schema.contacts.id, kept.contactId));
      graph.photo = async (email) => ([blank.email, kept.email].includes(email) ? new ArrayBuffer(8) : null);
      const result = await importPhotos(microsoftPanel, outlookRep);
      expect(result).toMatchObject({ updated: expect.any(Number) });
      expect(await avatar(blank.contactId)).toBe("data:image/webp;base64,cG9ydHJhaXQ=");
      expect(await avatar(kept.contactId)).toBe("https://example.test/mine.png");
    });

    it("says to reconnect when the grant predates the permission, and writes nothing", async () => {
      const { contactId } = await seedLead();
      graph.photo = async () => {
        throw new ProviderApiError("microsoft", "forbidden", 403, "Authorization_RequestDenied", undefined, "denied");
      };
      expect(await importPhotos(microsoftPanel, outlookRep)).toEqual({ updated: 0, note: "reconnect" });
      expect(await avatar(contactId)).toBeNull();
    });
  });

  it("keeps one timeline entry for a message both a Gmail and an Outlook mailbox hold", async () => {
    const { leadId, contactId, email } = await seedLead();
    const header = `<${newId("mid")}@mail.test>`;
    // The same mail, two mailboxes: each provider's own id, one RFC Message-ID.
    gmail.items = [message("gmail-rep@seller.test", email, { id: "gmail-id-1", messageIdHeader: header })];
    graph.mail = [message("gmail-rep@seller.test", email, { id: "AAkALg-outlook-id", messageIdHeader: header, cc: [{ email: "outlook-rep@seller.test" }] })];
    await runAutoSync();
    await runMicrosoftAutoSync();
    await runMicrosoftAutoSync();

    const notes = await notesFor(contactId);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.payload).toMatchObject({ source: "gmail-sync", gmailMessageId: "gmail-id-1" });
    const ledger = await db
      .select()
      .from(schema.googleSyncedItems)
      .where(and(eq(schema.googleSyncedItems.externalId, header), eq(schema.googleSyncedItems.contactId, contactId)));
    expect(ledger).toHaveLength(1);
    // Sent by a colleague in either mailbox, so one outreach attempt, once.
    expect(await statusOf(leadId)).toBe("outreach_attempted");
    expect(await leadStageHistory(db, leadId)).toHaveLength(1);
  });

  it("backfills a new contact's Outlook history from every connected mailbox, through the same ledger", async () => {
    const { contactId, email } = await seedLead();
    const old = message(email, "outlook-rep@seller.test", { receivedAt: "2026-08-20T08:00:00.000Z" });
    graph.mail = [old];
    expect(await backfillMicrosoftContact(contactId)).toEqual({ emails: 1 });
    expect(await backfillMicrosoftContact(contactId)).toEqual({ emails: 0 });
    expect(await notesFor(contactId)).toHaveLength(1);
  });

  it("writes an Outlook meeting stub and nothing else while the flag is off", async () => {
    const { leadId, contactId, email } = await seedLead();
    graph.events = [event(email)];
    await runMicrosoftAutoSync();
    const [stub] = await meetingsFor(contactId);
    expect(stub!.payload).toMatchObject({ source: "outlook-cal-sync" });
    expect(await statusOf(leadId)).toBe("new");
  });

  it("lets an Outlook invite move the lead to booked, and book it in the Meetings box", async () => {
    await gate(true);
    const { leadId, contactId, email } = await seedLead();
    const ev = event(email);
    graph.events = [ev];
    await runMicrosoftAutoSync();

    expect(await statusOf(leadId)).toBe("discovery_booked");
    const [move] = await leadStageHistory(db, leadId);
    expect(move).toMatchObject({ to: "discovery_booked", source: "calendar", actorUserId: outlookRep });
    const box = await db.select().from(schema.discoveryMeetings).where(eq(schema.discoveryMeetings.leadId, leadId));
    expect(box).toHaveLength(1);
    expect(box[0]!.googleEventId).toBe(ev.id);
    expect(await meetingsFor(contactId)).toHaveLength(1);
  });

  it("raises a rebook when the buyer declines the Outlook invite, and leaves the stage alone", async () => {
    await gate(true);
    const { leadId, contactId, email } = await seedLead();
    graph.events = [event(email, { attendees: [{ email, name: "Thabo Nkosi", responseStatus: "declined" }] })];
    await runMicrosoftAutoSync();
    await runMicrosoftAutoSync();
    expect(await statusOf(leadId)).toBe("new");
    const tasks = await db
      .select()
      .from(schema.tasks)
      .where(and(eq(schema.tasks.contactId, contactId), eq(schema.tasks.kind, "email")));
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.title).toBe("Rebook: Discovery call with Buyer");
  });

  it("reads an invite the organiser deleted, which Graph lists no tombstone for, as cancelled", async () => {
    await gate(true);
    const { leadId, contactId, email } = await seedLead();
    // Next week, inside the window the sync rescans.
    const start = new Date(Date.now() + 7 * 86_400_000);
    const ev = event(email, { start: start.toISOString(), end: new Date(start.getTime() + 3600_000).toISOString() });
    graph.events = [ev];
    await runMicrosoftAutoSync();
    expect(await statusOf(leadId)).toBe("discovery_booked");

    // Gone from the window, but still in the mailbox (moved months out): kept.
    graph.events = [];
    await runMicrosoftAutoSync();
    expect(graph.asked.flat()).toContain(ev.id);
    expect(await meetingsFor(contactId)).toHaveLength(1);

    // Gone from the mailbox: the cancellation path, as a Google tombstone takes.
    graph.gone = new Set([ev.id]);
    await runMicrosoftAutoSync();
    expect(await meetingsFor(contactId)).toHaveLength(0);
    const [box] = await db.select().from(schema.discoveryMeetings).where(eq(schema.discoveryMeetings.leadId, leadId));
    expect(box!.suggestedOutcome).toBe("cancelled");
    expect(await statusOf(leadId)).toBe("discovery_booked");
  });

  it("takes an attendee-side cancelled Outlook meeting off the timeline", async () => {
    const { contactId, email } = await seedLead();
    const ev = event(email);
    graph.events = [ev];
    await runMicrosoftAutoSync();
    expect(await meetingsFor(contactId)).toHaveLength(1);
    graph.events = [{ ...ev, status: "cancelled" }];
    await runMicrosoftAutoSync();
    expect(await meetingsFor(contactId)).toHaveLength(0);
  });

  // Last: it disconnects both mailboxes the tests above sync through.
  it("keeps synced mail on the timeline after each mailbox is disconnected", async () => {
    const { contactId, email } = await seedLead();
    graph.mail = [message(email, "outlook-rep@seller.test")];
    gmail.items = [message(email, "gmail-rep@seller.test")];
    await runMicrosoftAutoSync();
    await runAutoSync();
    const before = (await notesFor(contactId)).map((n) => n.id).sort();
    expect(before).toHaveLength(2);
    const ledgerOf = () =>
      db.select().from(schema.googleSyncedItems).where(eq(schema.googleSyncedItems.contactId, contactId));
    expect(await ledgerOf()).toHaveLength(2);

    // What each Disconnect button runs.
    const { deleteConnection: disconnectMicrosoft } = await import("@/modules/integrations/microsoft/connection");
    const { deleteConnection: disconnectGoogle } = await import("@/modules/integrations/google/connection");
    await db.transaction((tx) => disconnectMicrosoft(tx, outlookRep));
    await db.transaction((tx) => disconnectGoogle(tx, gmailRep));

    expect(await db.select().from(schema.microsoftConnections).where(eq(schema.microsoftConnections.userId, outlookRep))).toHaveLength(0);
    expect(await db.select().from(schema.googleConnections).where(eq(schema.googleConnections.userId, gmailRep))).toHaveLength(0);
    expect((await notesFor(contactId)).map((n) => n.id).sort()).toEqual(before);
    expect(await ledgerOf()).toHaveLength(2);

    // The next ticks read no mailbox and take nothing away.
    await runMicrosoftAutoSync();
    await runAutoSync();
    expect((await notesFor(contactId)).map((n) => n.id).sort()).toEqual(before);
  });
});
