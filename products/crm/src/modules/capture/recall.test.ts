import { describe, expect, it } from "vitest";
import { recallMeetingSchema } from "./validation";
import { arcticBookingLead, arcticMeetingIdempotencyKey, arcticWithdrawnMeetingId, isArcticBooking, isArcticWithdrawal, normalizeArcticMeeting } from "./arctic-webhook";
import { buildMeetingBooked } from "@codefox/shared/contracts/events.ts";
import { buildMeetingDeleted, buildMeetingEnhanced } from "@codefox/shared/contracts/events.ts";
import { renderRecallBody } from "./service";

const base = {
  meetingId: "mtg_1",
  title: "Scoping call — Meridian Trading",
  startedAt: "2026-07-21T10:00:00+04:00",
  durationSec: 2700,
  attendees: [
    { email: "zoltan@codefox.ai", name: "Zoltan", external: false },
    { email: "omar@meridian-trading.ae", name: "Omar Rahman", external: true },
  ],
  summary: {
    tldr: "Agreed on a fixed-scope audit of the invoicing workflow.",
    decisions: ["Audit starts next week"],
    actionItems: [{ text: "Send the audit proposal", owner: "Zoltan" }],
    topics: ["invoicing", "ERP"],
  },
  recallUrl: "https://recall.codefox.ai/m/mtg_1",
};

describe("recallMeetingSchema", () => {
  it("accepts a full meeting event", () => {
    const parsed = recallMeetingSchema.parse(base);
    expect(parsed.attendees).toHaveLength(2);
    expect(parsed.summary?.actionItems[0]?.text).toBe("Send the audit proposal");
  });
  it("defaults external to false and tolerates missing summary", () => {
    const parsed = recallMeetingSchema.parse({
      meetingId: "m2",
      title: "Standup",
      startedAt: "2026-07-21T08:00:00Z",
      durationSec: 900,
      attendees: [{ email: "a@codefox.ai" }],
    });
    expect(parsed.attendees[0]?.external).toBe(false);
    expect(parsed.summary ?? null).toBeNull();
  });
  it("rejects an absurd duration", () => {
    expect(() =>
      recallMeetingSchema.parse({ ...base, durationSec: 999_999_999 }),
    ).toThrow();
  });
});

describe("Arctic webhook compatibility", () => {
  it("uses the existing canonical key across current and legacy routes", () => {
    expect(arcticMeetingIdempotencyKey({ meetingId: "mtg_1" })).toBe("recall:mtg_1");
    expect(arcticMeetingIdempotencyKey({ meetingId: "" })).toBeNull();
  });
});

describe("renderRecallBody", () => {
  it("includes tldr, decisions, topics and the canonical Arctic link", () => {
    const body = renderRecallBody(recallMeetingSchema.parse(base));
    expect(body).toContain("fixed-scope audit");
    expect(body).toContain("• Audit starts next week");
    expect(body).toContain("Topics: invoicing, ERP");
    expect(body).toContain("https://meet.codefox.ai/m/mtg_1");
  });
  it("is empty for a meeting with no summary and no link", () => {
    const parsed = recallMeetingSchema.parse({
      meetingId: "m3",
      title: "x",
      startedAt: "2026-07-21T08:00:00Z",
      durationSec: 60,
      attendees: [],
    });
    expect(renderRecallBody(parsed)).toBe("");
  });
});

/**
 * The bridge's two shapes, and the rule that makes the migration safe.
 *
 * Arctic's sender moved onto `@codefox/shared/contracts` — one schema, both
 * ends, and `orgId` present for the first time. Senders and receivers are
 * separate deployments, so for the length of a rollout both shapes are in
 * flight; this receiver accepts both, and both resolve to the SAME idempotency
 * key so an already-imported meeting never arrives again as new.
 */
describe("normalizeArcticMeeting — the contract migration", () => {
  const event = () =>
    buildMeetingEnhanced({
      orgId: "org_codefox_ai",
      meetingId: "mtg_1",
      title: "Scoping call — Meridian Trading",
      platform: "meet",
      meetingUrl: "https://meet.google.com/abc-defg-hij",
      sourceUrl: "https://meet.codefox.ai/?meeting=mtg_1",
      startedAt: "2026-07-21T06:00:00.000Z",
      durationSec: 2700,
      organizerEmail: "zoltan@codefox.ai",
      attendees: [
        { email: "zoltan@codefox.ai", name: "Zoltan", external: false },
        { email: "omar@meridian-trading.ae", name: "Omar Rahman", external: true },
      ],
      transcript: "Zoltan: hello\nOmar: hello",
      summary: {
        tldr: "Agreed on a fixed-scope audit of the invoicing workflow.",
        decisions: ["Audit starts next week"],
        actionItems: [{ text: "Send the audit proposal", owner: "Zoltan" }],
        topics: ["invoicing", "ERP"],
      },
      visibility: "org",
      emittedAt: "2026-07-21T07:00:00.000Z",
    });

  it("accepts what the shared sender actually builds", () => {
    const meeting = normalizeArcticMeeting(event());
    expect(meeting.meetingId).toBe("mtg_1");
    expect(meeting.attendees).toHaveLength(2);
    expect(meeting.summary?.tldr).toContain("fixed-scope audit");
  });

  it("maps the contract's `sourceUrl` onto Fennec's `recallUrl`", () => {
    expect(normalizeArcticMeeting(event()).recallUrl).toBe(
      "https://meet.codefox.ai/?meeting=mtg_1",
    );
  });

  it("carries the transcript — the field the hand-written bridge already sent", () => {
    expect(normalizeArcticMeeting(event()).transcript).toBe("Zoltan: hello\nOmar: hello");
  });

  it("still accepts a pre-contract payload from an Arctic build that has not rolled", () => {
    const meeting = normalizeArcticMeeting(base);
    expect(meeting.meetingId).toBe("mtg_1");
    expect(meeting.recallUrl).toBe("https://recall.codefox.ai/m/mtg_1");
  });

  it("keys BOTH shapes to the same idempotency key — no meeting re-imports", () => {
    expect(arcticMeetingIdempotencyKey(event() as unknown as Record<string, unknown>)).toBe(
      "recall:mtg_1",
    );
    expect(arcticMeetingIdempotencyKey(base as unknown as Record<string, unknown>)).toBe(
      "recall:mtg_1",
    );
  });

  it("refuses a payload that is neither shape rather than importing a blank meeting", () => {
    expect(() => normalizeArcticMeeting({ id: "mtg_1" })).toThrow();
  });
});

describe("normalizeArcticMeeting — scoped meetings", () => {
  const scoped = (visibility: "admins" | "private") =>
    buildMeetingEnhanced({
      orgId: "org_codefox_ai",
      meetingId: "mtg_scoped",
      title: "Private call",
      startedAt: "2026-07-21T06:00:00.000Z",
      durationSec: 60,
      attendees: [],
      summary: { tldr: "x", decisions: [], actionItems: [], topics: [] },
      transcript: "Zoltan: hello",
      visibility,
      allowScoped: true,
      viewerEmails: ["owner@codefox.ai"],
      emittedAt: "2026-07-21T11:00:00.000Z",
    } as Parameters<typeof buildMeetingEnhanced>[0]);

  it("refuses them: Fennec does not enforce per-person access", () => {
    for (const visibility of ["admins", "private"] as const) {
      expect(() => normalizeArcticMeeting(scoped(visibility))).toThrow("meeting_not_exportable");
    }
  });
});

describe("meeting.booked: a booking through an Arctic booking link", () => {
  const booked = (over: Record<string, unknown> = {}) => ({
    ...buildMeetingBooked({
      orgId: "org_acme.test",
      emittedAt: "2026-11-11T10:00:00.000Z",
      bookingId: "bk_abc",
      title: "Intro call",
      startsAt: "2026-11-12T14:00:00.000Z",
      durationMin: 30,
      hostEmail: "hana@acme.test",
      hostName: "Hana Host",
      guestEmail: "gita@guest.test",
      guestName: "Gita Guest",
      note: "We ship 400 pallets a week.",
      meetingUrl: "https://meet.example.test/abc",
    }),
    ...over,
  });

  it("is told apart from a meeting, and keyed apart from one", () => {
    expect(isArcticBooking(booked())).toBe(true);
    expect(isArcticBooking({ type: "meeting.enhanced", id: "bk_abc" })).toBe(false);
    expect(isArcticBooking(null)).toBe(false);
    expect(arcticMeetingIdempotencyKey(booked())).toBe("recall-booking:bk_abc");
    // A meeting that happens to carry the same id is a different delivery.
    expect(arcticMeetingIdempotencyKey({ type: "meeting.enhanced", id: "bk_abc" })).toBe("recall:bk_abc");
    expect(arcticMeetingIdempotencyKey(booked({ id: "" }))).toBeNull();
  });

  it("becomes the guest as an inbound lead, with what they booked and wrote", () => {
    const { lead, sourceDetail } = arcticBookingLead(booked());
    expect(lead).toMatchObject({ name: "Gita Guest", email: "gita@guest.test", submittedAt: "2026-11-11T10:00:00.000Z" });
    expect(lead.message).toBe(
      'Booked "Intro call" (30 minutes) with Hana Host for 2026-11-12 14:00 UTC.\n\nMeeting link: https://meet.example.test/abc\n\nWe ship 400 pallets a week.',
    );
    expect(sourceDetail).toBe("Arctic booking: Intro call");
  });

  it("is never read as a meeting, and a malformed one is refused", () => {
    expect(() => normalizeArcticMeeting(booked())).toThrow();
    expect(() => arcticBookingLead(booked({ guestEmail: "nope" }))).toThrow();
  });
});

describe("a meeting Arctic withdrew (deleted, or made Private)", () => {
  const withdrawn = (emittedAt = "2026-11-26T10:00:00.000Z") =>
    buildMeetingDeleted({ orgId: "org_codefox_ai", meetingId: "mtg_1", emittedAt }) as unknown as Record<string, unknown>;

  it("is told apart from a meeting, and names the meeting it withdraws", () => {
    expect(isArcticWithdrawal(withdrawn())).toBe(true);
    expect(isArcticWithdrawal({ type: "meeting.enhanced", id: "mtg_1" })).toBe(false);
    expect(isArcticWithdrawal(null)).toBe(false);
    expect(arcticWithdrawnMeetingId(withdrawn())).toBe("mtg_1");
  });

  it("is not a replay of the meeting: its own key, so Fennec acts on it", () => {
    const key = arcticMeetingIdempotencyKey(withdrawn());
    expect(key).toBe("recall:mtg_1:withdrawn:2026-11-26T10:00:00.000Z");
    expect(key).not.toBe(arcticMeetingIdempotencyKey({ type: "meeting.enhanced", id: "mtg_1" }));
  });

  it("de-duplicates a retried delivery of the same withdrawal, and not a later one", () => {
    expect(arcticMeetingIdempotencyKey(withdrawn())).toBe(arcticMeetingIdempotencyKey(withdrawn()));
    expect(arcticMeetingIdempotencyKey(withdrawn("2026-11-27T09:00:00.000Z"))).not.toBe(
      arcticMeetingIdempotencyKey(withdrawn()),
    );
  });

  it("has no key without its id or its time", () => {
    expect(arcticMeetingIdempotencyKey({ type: "meeting.deleted", id: "mtg_1" })).toBeNull();
    expect(arcticMeetingIdempotencyKey({ type: "meeting.deleted", emittedAt: "2026-11-26T10:00:00.000Z" })).toBeNull();
  });
});
