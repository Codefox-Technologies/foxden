import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { renderMeetingShareEmail, sendMeetingShareEmail, type ShareEmailPayload } from "./email";
import { recapAvailability, recapRecipients, sendMeetingRecaps, type RecapCandidate } from "./recap-email";
import type { Meeting, MeetingVisibility } from "./types";

/**
 * The recap's privacy rules and its email, without a database. The ledger
 * (once per meeting per person) is exercised against Postgres in
 * recap-email.pg.test.ts.
 */

const ORG = "org_1";

function meeting(visibility: MeetingVisibility | undefined, overrides: Partial<Meeting> = {}): Meeting {
  return {
    id: "m_recap1",
    orgId: ORG,
    createdBy: "u_owner",
    visibility,
    title: "Weekly sync",
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    botId: null,
    startedAt: "2026-10-01T10:00:00.000Z",
    durationSec: 1800,
    status: "done",
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: { tldr: "We agreed.", decisions: ["Ship it"], actionItems: [], topics: [] },
    transcript: [],
    invitedAttendees: [
      { email: "Invitee@acme.test", responseStatus: "accepted", isOrgMember: true },
      { email: "decliner@acme.test", responseStatus: "declined", isOrgMember: true },
      { email: "admin@acme.test", responseStatus: "accepted", isOrgMember: true },
    ],
    ...overrides,
  } as Meeting;
}

function person(id: string, email: string, over: Partial<RecapCandidate> = {}): RecapCandidate {
  return { id, email, orgId: ORG, role: "member", recapEmail: true, recapInvitees: false, deactivated: false, ...over };
}

const owner = person("u_owner", "owner@acme.test");
/** The owner who also sends to the people they invite. */
const sharer = person("u_owner", "owner@acme.test", { recapInvitees: true });
const invitee = person("u_invitee", "invitee@acme.test");
const decliner = person("u_decliner", "decliner@acme.test");
const bystander = person("u_bystander", "bystander@acme.test");
const invitedAdmin = person("u_admin", "admin@acme.test", { role: "admin" });

const ids = (rs: RecapCandidate[]) => rs.map((r) => r.id).sort();

describe("recapRecipients", () => {
  it("sends nobody a recap the owner did not turn on (both switches default off)", () => {
    const off = { ...owner, recapEmail: false };
    expect(recapRecipients(meeting("org"), [off, invitee])).toEqual([]);
  });

  it("an invitee is passive: their own switches never pull a recap", () => {
    // The invitee's row says "send me everything"; the owner chose nothing for invitees.
    const eager = { ...invitee, recapEmail: true, recapInvitees: true };
    expect(ids(recapRecipients(meeting("org"), [owner, eager]))).toEqual(["u_owner"]);
    expect(recapRecipients(meeting("org"), [{ ...owner, recapEmail: false }, eager])).toEqual([]);
  });

  it("the owner alone decides to send to invitees, whatever the invitees set", () => {
    const shy = { ...invitee, recapEmail: false };
    const rs = recapRecipients(meeting("org"), [sharer, shy]);
    expect(ids(rs)).toEqual(["u_invitee", "u_owner"]);
    expect(rs.find((r) => r.id === "u_invitee")?.reason).toBe("owner");
    expect(rs.find((r) => r.id === "u_owner")?.reason).toBe("opted_in");
  });

  it("an owner can send to invitees without taking a copy themself", () => {
    expect(ids(recapRecipients(meeting("org"), [{ ...sharer, recapEmail: false }, invitee]))).toEqual(["u_invitee"]);
  });

  it("never reaches declined or uninvited people", () => {
    expect(ids(recapRecipients(meeting("org"), [sharer, invitee, decliner, bystander]))).toEqual([
      "u_invitee",
      "u_owner",
    ]);
  });

  it("a private meeting goes to its owner only, even when the owner sends to invitees", () => {
    expect(ids(recapRecipients(meeting("private"), [sharer, invitee, invitedAdmin]))).toEqual(["u_owner"]);
  });

  it("an imported recording goes to its owner only, even when the owner sends to invitees", () => {
    expect(ids(recapRecipients(meeting("org", { source: "import" }), [sharer, invitee, invitedAdmin]))).toEqual(["u_owner"]);
  });

  it("a meeting with no owner, or whose owner is gone, sends nothing", () => {
    expect(recapRecipients(meeting("org", { createdBy: undefined }), [sharer, invitee])).toEqual([]);
    expect(recapRecipients(meeting("org"), [{ ...sharer, deactivated: true }, invitee])).toEqual([]);
    expect(recapRecipients(meeting("org"), [invitee])).toEqual([]);
  });

  it("an managers only meeting reaches only people who can open it", () => {
    const uninvitedAdmin = person("u_admin2", "admin2@acme.test", { role: "admin" });
    expect(ids(recapRecipients(meeting("admins"), [sharer, invitee, invitedAdmin, uninvitedAdmin]))).toEqual([
      "u_admin",
      "u_invitee",
      "u_owner",
    ]);
  });

  it("never crosses orgs, and skips deactivated accounts", () => {
    const otherOrg = person("u_x", "invitee@acme.test", { orgId: "org_2" });
    const gone = { ...invitee, deactivated: true };
    expect(ids(recapRecipients(meeting("org"), [sharer, otherOrg, gone]))).toEqual(["u_owner"]);
  });

  it("does not trust a candidate's email blindly", () => {
    const bad = person("u_bad", "not-an-email", {});
    const m = meeting("org", {
      invitedAttendees: [{ email: "not-an-email", responseStatus: "accepted", isOrgMember: true }],
    });
    expect(ids(recapRecipients(m, [sharer, bad]))).toEqual(["u_owner"]);
  });

  it("names each person once", () => {
    expect(recapRecipients(meeting("org"), [owner, owner])).toHaveLength(1);
  });
});

describe("without a mail transport", () => {
  const saved = { key: process.env.RESEND_API_KEY, from: process.env.RESEND_FROM_EMAIL, db: process.env.DATABASE_URL };
  beforeEach(() => {
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM_EMAIL;
  });
  afterEach(() => {
    if (saved.key !== undefined) process.env.RESEND_API_KEY = saved.key;
    if (saved.from !== undefined) process.env.RESEND_FROM_EMAIL = saved.from;
    if (saved.db !== undefined) process.env.DATABASE_URL = saved.db;
    else delete process.env.DATABASE_URL;
    vi.unstubAllGlobals();
  });

  it("reports the feature unavailable, naming why", () => {
    expect(recapAvailability()).toEqual({ available: false, reason: "no_transport" });
  });

  it("sends nothing and does not throw", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(sendMeetingRecaps(meeting("org"))).resolves.toEqual({ sent: 0, skipped: 0, failed: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("with a transport but no database, is unavailable too", () => {
    process.env.RESEND_API_KEY = "re_test";
    process.env.RESEND_FROM_EMAIL = "arctic@acme.test";
    delete process.env.DATABASE_URL;
    expect(recapAvailability()).toEqual({ available: false, reason: "no_database" });
  });
});

describe("the recap email", () => {
  const hostile = '<script>alert("x")</script>';
  const payload: ShareEmailPayload = {
    meeting: meeting("org", {
      title: `Plan ${hostile}`,
      summary: {
        tldr: `TLDR ${hostile}`,
        decisions: [`Decide ${hostile}`],
        actionItems: [{ id: "a1", text: `Act ${hostile}`, owner: `O'Brien ${hostile}`, done: false }],
        topics: [],
      },
    }),
    recipients: ["owner@acme.test"],
    fromName: "Acme",
    fromEmail: "",
    include: { summary: true, notes: false, transcript: false, recording: false },
    shareUrl: 'https://arctic.acme.test/m/plan-recap1?x="><script>',
    settingsUrl: "https://arctic.acme.test/settings/email",
    kind: "recap",
  };

  it("escapes every piece of meeting content and the link", () => {
    const { html } = renderMeetingShareEmail(payload);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).toContain("O&#39;Brien");
    expect(html).toContain('href="https://arctic.acme.test/m/plan-recap1?x=&quot;&gt;&lt;script&gt;"');
  });

  it("carries title, date, TL;DR, decisions, action items and the link", () => {
    const { html, text, subject } = renderMeetingShareEmail(payload);
    expect(subject).toContain("Plan");
    expect(text).toContain("1 Oct 2026");
    for (const part of ["TLDR", "Decisions:", "- Decide", "Action items:", "- Act"]) expect(text).toContain(part);
    expect(text).toContain("View in");
    expect(html).toContain("Meeting recap");
  });

  it("says why it arrived and how to stop it, not who 'shared' it", () => {
    const { html, text } = renderMeetingShareEmail(payload);
    expect(html).toContain("you turned on meeting recaps");
    expect(html).toContain('href="https://arctic.acme.test/settings/email"');
    expect(html).not.toContain("shared it with you");
    expect(text).toContain("Turn recaps off: https://arctic.acme.test/settings/email");
  });

  it("an invitee's copy says the owner sent it, and offers no switch they do not have", () => {
    const { html, text } = renderMeetingShareEmail({ ...payload, reason: "owner" });
    expect(html).toContain("owner sends its recap to the people they invited");
    expect(html).not.toContain("you turned on");
    expect(html).not.toContain("Turn them off");
    expect(text).not.toContain("Turn recaps off");
  });

  it("a share keeps its sender footer", () => {
    const { html } = renderMeetingShareEmail({ ...payload, kind: undefined, fromEmail: "a@acme.test" });
    expect(html).toContain("shared it with you");
  });

  it("is sent with the idempotency key and no reply-to", async () => {
    process.env.RESEND_API_KEY = "re_test";
    process.env.RESEND_FROM_EMAIL = "arctic@acme.test";
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ id: "em_1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      await sendMeetingShareEmail(payload, { idempotencyKey: "arctic-recap/m_recap1/u_owner" });
      const [, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
      expect((init.headers as Record<string, string>)["idempotency-key"]).toBe("arctic-recap/m_recap1/u_owner");
      expect(JSON.parse(String(init.body))).not.toHaveProperty("reply_to");
    } finally {
      vi.unstubAllGlobals();
      delete process.env.RESEND_API_KEY;
      delete process.env.RESEND_FROM_EMAIL;
    }
  });

  it("refuses any non-recap send that carries notes, and lets the content-free access notice through", async () => {
    process.env.RESEND_API_KEY = "re_test";
    process.env.RESEND_FROM_EMAIL = "arctic@acme.test";
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ id: "em_1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const share = { ...payload, kind: undefined, recipients: ["outsider@example.com"] };
      for (const include of [
        { summary: true, transcript: false, recording: false, notes: false },
        { summary: false, transcript: true, recording: false, notes: false },
        { summary: false, transcript: false, recording: true, notes: false },
        { summary: false, transcript: false, recording: false },
      ]) {
        expect(await sendMeetingShareEmail({ ...share, include })).toEqual({
          error: "Meeting notes are never sent by email.",
        });
      }
      expect(fetchSpy).not.toHaveBeenCalled();

      const notice = await sendMeetingShareEmail({
        ...share,
        include: { summary: false, transcript: false, recording: false, notes: false },
      });
      expect(notice).toEqual({ id: "em_1", count: 1 });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      delete process.env.RESEND_API_KEY;
      delete process.env.RESEND_FROM_EMAIL;
    }
  });
});
