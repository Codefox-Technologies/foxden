import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { meetingDeletedSchema, meetingEnhancedSchema } from "@codefox/shared/contracts/events.ts";
import type { Meeting } from "@/lib/types";

/**
 * The Arctic CRM bridge, on the shared contract.
 *
 * Two halves, tested apart. What the CRM is sent (the event built from a
 * meeting, and one signed POST of it) is pinned here against the receiver's
 * schema and the house HMAC. Which intent a change queues (its kind, its org,
 * how long it is held) is pinned against a mocked outbox; the queue itself is
 * lib/crm-outbox.test.ts, against Postgres.
 *
 * Three properties are pinned because each one was a real defect in the
 * hand-written bridge this replaced:
 *
 *  1. **`orgId` is always present.** Its absence meant a second Arctic tenant
 *     would have fanned into the same CRM with nothing to separate the two.
 *  2. **A private meeting is never exported.** Arctic's `visibility` hides a
 *     meeting from the rest of the owner's org; the old bridge posted it to the
 *     CRM regardless.
 *  3. **The body verifies under the house HMAC**, which is what the receiver
 *     now checks with, not a Fennec-local copy of the same algorithm.
 */

const outbox = vi.hoisted(() => ({
  enqueueCrm: vi.fn(async (_id: string, _org: string, _kind: string, _now?: Date, _delayMs?: number, _lane?: string) => {}),
  kickCrmDrain: vi.fn(),
}));
vi.mock("./crm-outbox", () => outbox);
const mem = vi.hoisted(() => ({
  members: [] as { id: string; email: string; role: string; status: string }[],
}));
vi.mock("@/lib/members", () => ({ listMembers: async () => mem.members }));

const SECRET = "crm-webhook-secret-value";
const EMITTED_AT = "2026-08-24T11:00:00.000Z";

function meeting(over: Partial<Meeting> = {}): Meeting {
  return {
    id: "mtg_1",
    title: "Scoping call",
    startedAt: "2026-08-24T10:00:00.000Z",
    durationSec: 1800,
    orgId: "org_codefox_ai",
    visibility: "org",
    transcript: [{ speaker: "Zoltan", text: "hello" }],
    invitedAttendees: [
      { email: "zoltan@codefox.ai", displayName: "Zoltan", isOrgMember: true },
      { email: "omar@meridian-trading.ae", displayName: "Omar", isOrgMember: false },
    ],
    summary: {
      tldr: "Agreed a fixed-scope audit.",
      decisions: ["Audit next week"],
      actionItems: [{ text: "Send the proposal", owner: "Zoltan" }],
      topics: ["invoicing"],
    },
    ...over,
  } as unknown as Meeting;
}

/** What was queued, as (meeting, org, kind, held-back ms). */
const intents = () =>
  outbox.enqueueCrm.mock.calls.map(([id, org, kind, , delayMs]) => ({ id, org, kind, settleMs: delayMs ?? 0 }));

let posts: { url: string; body: string; headers: Headers }[];
const previousDatabaseUrl = process.env.DATABASE_URL;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  outbox.enqueueCrm.mockResolvedValue(undefined);
  // Any value: the outbox is mocked, and the bridge only asks whether one is set.
  process.env.DATABASE_URL = "postgres://crm-notify.test/unused";
  posts = [];
  process.env.CRM_WEBHOOK_URL = "https://crm.codefox.ai/api/webhooks/arctic";
  process.env.CRM_WEBHOOK_SECRET = SECRET;
  process.env.AUTH_URL = "https://meet.codefox.ai";
  process.env.ALLOWED_EMAIL_DOMAINS = "codefox.ai";
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    posts.push({
      url: String(input),
      body: String(init?.body ?? ""),
      headers: new Headers(init?.headers),
    });
    return new Response("{}", { status: 200 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousDatabaseUrl;
  delete process.env.CRM_WEBHOOK_URL;
  delete process.env.CRM_WEBHOOK_SECRET;
  delete process.env.CRM_WEBHOOK_FOLLOW_VISIBILITY;
});

describe("the event the CRM is sent", () => {
  it("is one the receiver's schema accepts, by construction", async () => {
    const { buildCrmEnhanced } = await import("./crm-notify");
    const event = meetingEnhancedSchema.parse(buildCrmEnhanced(meeting(), EMITTED_AT));
    expect(event.id).toBe("mtg_1");
    expect(event.source).toBe("recall");
    expect(event.emittedAt).toBe(EMITTED_AT);
    expect(event.attendees).toHaveLength(2);
    expect(event.transcript).toBe("Zoltan: hello");
  });

  it("always carries orgId, the field whose absence merged two tenants", async () => {
    const { buildCrmEnhanced } = await import("./crm-notify");
    expect(buildCrmEnhanced(meeting(), EMITTED_AT).orgId).toBe("org_codefox_ai");
  });

  it("falls back to the policy's default org for a meeting that predates org_id", async () => {
    const { buildCrmEnhanced, buildCrmWithdrawn } = await import("./crm-notify");
    expect(buildCrmEnhanced(meeting({ orgId: undefined }), EMITTED_AT).orgId).toBe("org_codefox_ai");
    expect(buildCrmWithdrawn({ id: "mtg_1", orgId: undefined }, EMITTED_AT).orgId).toBe("org_codefox_ai");
  });

  it("names speakers as the meeting page does, renames applied, in the text and the timed lines", async () => {
    const { buildCrmEnhanced } = await import("./crm-notify");
    const event = buildCrmEnhanced(
      meeting({
        transcript: [
          { id: "s1", t: 0, tEnd: 4.5, speakerId: "spk_a", speaker: "Speaker 1", text: "Shall we start?" },
          { id: "s2", t: 15, speakerId: "spk_b", speaker: "Omar", text: "Yes." },
          { id: "s3", t: 30, speaker: "Speaker 1", text: "Good." },
        ],
        speakerNames: { spk_a: "Zoltan Lund" },
      }),
      EMITTED_AT,
    );
    expect(event.transcript).toBe("Zoltan Lund: Shall we start?\nOmar: Yes.\nZoltan Lund: Good.");
    expect(event.segments).toEqual([
      { id: "s1", t: 0, tEnd: 4.5, speaker: "Zoltan Lund", text: "Shall we start?" },
      { id: "s2", t: 15, tEnd: null, speaker: "Omar", text: "Yes." },
      { id: "s3", t: 30, tEnd: null, speaker: "Zoltan Lund", text: "Good." },
    ]);
  });

  it("is refused for a private meeting", async () => {
    const { buildCrmEnhanced } = await import("./crm-notify");
    expect(() => buildCrmEnhanced(meeting({ visibility: "private" }), EMITTED_AT)).toThrow();
  });

  it("withdraws with the meeting's id and nothing else", async () => {
    const { buildCrmWithdrawn } = await import("./crm-notify");
    const event = meetingDeletedSchema.parse(buildCrmWithdrawn(meeting(), EMITTED_AT));
    expect(event).toMatchObject({ type: "meeting.deleted", id: "mtg_1", orgId: "org_codefox_ai" });
    expect(Object.keys(event).sort()).toEqual(["emittedAt", "id", "orgId", "source", "type", "v"]);
  });

  it("is signed over the exact bytes sent, verifiable by the house verifier", async () => {
    const { buildCrmEnhanced, sendCrmEvent } = await import("./crm-notify");
    expect(await sendCrmEvent(buildCrmEnhanced(meeting(), EMITTED_AT))).toEqual({ status: "delivered" });
    expect(posts).toHaveLength(1);
    const { url, body, headers } = posts[0]!;
    expect(url).toBe("https://crm.codefox.ai/api/webhooks/arctic");
    expect(body).toContain("Scoping call");
    expect(verifySignature(body, SECRET, headers.get("x-codefox-signature"))).toBe(true);
    expect(verifySignature(body, "wrong-secret", headers.get("x-codefox-signature"))).toBe(false);
  });

  it("is not sent once the bridge is switched off", async () => {
    delete process.env.CRM_WEBHOOK_URL;
    const { buildCrmEnhanced, sendCrmEvent } = await import("./crm-notify");
    expect(await sendCrmEvent(buildCrmEnhanced(meeting(), EMITTED_AT))).toEqual({ status: "skipped" });
    expect(posts).toHaveLength(0);
  });
});

describe("notifyCrm", () => {
  it("queues the meeting under its org and starts a drain", async () => {
    const { notifyCrm } = await import("./crm-notify");
    await notifyCrm(meeting());
    expect(intents()).toEqual([{ id: "mtg_1", org: "org_codefox_ai", kind: "enhanced", settleMs: 0 }]);
    expect(outbox.kickCrmDrain).toHaveBeenCalledTimes(1);
    expect(posts).toHaveLength(0);
  });

  it("never queues a private meeting", async () => {
    const { notifyCrm } = await import("./crm-notify");
    await notifyCrm(meeting({ visibility: "private" }));
    expect(intents()).toEqual([]);
  });

  it("is a silent no-op when no CRM is configured", async () => {
    delete process.env.CRM_WEBHOOK_URL;
    const { notifyCrm } = await import("./crm-notify");
    await expect(notifyCrm(meeting())).resolves.toBeUndefined();
    expect(intents()).toEqual([]);
  });

  it("sends nothing without a database, and says why", async () => {
    delete process.env.DATABASE_URL;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { notifyCrm } = await import("./crm-notify");
    await expect(notifyCrm(meeting())).resolves.toBeUndefined();
    expect(intents()).toEqual([]);
    expect(posts).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("needs DATABASE_URL"));
  });

  it("never throws onto the enhancement path when the queue fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    outbox.enqueueCrm.mockRejectedValue(new Error("connection refused"));
    const { notifyCrm } = await import("./crm-notify");
    await expect(notifyCrm(meeting())).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining("mtg_1"));
    expect(outbox.kickCrmDrain).not.toHaveBeenCalled();
  });
});

describe("Library's copy of a meeting", () => {
  const libraryLane = () => outbox.enqueueCrm.mock.calls.filter((c) => c[5] === "library").map((c) => c[0]);

  beforeEach(() => {
    process.env.LIBRARY_ORIGIN = "https://library.example.com";
    process.env.LIBRARY_ARCTIC_SECRET = "library-arctic-secret-value";
  });
  afterEach(() => {
    delete process.env.LIBRARY_ORIGIN;
    delete process.env.LIBRARY_ARCTIC_SECRET;
  });

  it("is queued for a meeting shared with the org", async () => {
    const { notifyCrm } = await import("./crm-notify");
    await notifyCrm(meeting());
    expect(libraryLane()).toEqual(["mtg_1"]);
  });

  it("is never queued for a placeholder written without AI, which quotes the transcript", async () => {
    const { notifyCrm } = await import("./crm-notify");
    const local = meeting().summary!;
    await notifyCrm(meeting({ summary: { ...local, local: true } }));
    expect(libraryLane()).toEqual([]);
  });
});

/**
 * A visibility move (notifyCrmUpdated with the visibility changed). Sharing a
 * meeting with the org after its notes were written pushes it on every box.
 * Withdrawing one is on by default (CRM_WEBHOOK_FOLLOW_VISIBILITY=0 switches it
 * off): a receiver that serves meetings to a whole org (Fennec, AcmeCRM) must
 * hear when one stops being shared.
 */
describe("a visibility move", () => {
  it("pushes a meeting shared with the org after its notes were written, on a box that switched following visibility off", async () => {
    const { notifyCrmUpdated } = await import("./crm-notify");
    await notifyCrmUpdated(meeting({ visibility: "private" }), meeting());
    expect(intents()).toEqual([{ id: "mtg_1", org: "org_codefox_ai", kind: "enhanced", settleMs: 0 }]);
  });

  it("pushes it on a box that follows visibility too", async () => {
    process.env.CRM_WEBHOOK_FOLLOW_VISIBILITY = "1";
    const { notifyCrmUpdated } = await import("./crm-notify");
    await notifyCrmUpdated(meeting({ visibility: "private" }), meeting());
    expect(intents()).toEqual([{ id: "mtg_1", org: "org_codefox_ai", kind: "enhanced", settleMs: 0 }]);
  });

  it("withdraws nothing when the box switched following visibility off", async () => {
    process.env.CRM_WEBHOOK_FOLLOW_VISIBILITY = "off";
    const { notifyCrmDeleted, notifyCrmUpdated } = await import("./crm-notify");
    await notifyCrmDeleted(meeting());
    await notifyCrmUpdated(meeting(), meeting({ visibility: "private" }));
    expect(intents()).toEqual([]);
  });

  it("withdraws a meeting taken away from the org, by default", async () => {
    const { notifyCrmUpdated } = await import("./crm-notify");
    await notifyCrmUpdated(meeting(), meeting({ visibility: "private" }));
    expect(intents()).toEqual([{ id: "mtg_1", org: "org_codefox_ai", kind: "deleted", settleMs: 0 }]);
  });

  it("does not push a meeting shared before it has notes; enhancement will", async () => {
    const { notifyCrmUpdated } = await import("./crm-notify");
    await notifyCrmUpdated(meeting({ visibility: "private", summary: undefined }), meeting({ summary: undefined }));
    expect(intents()).toEqual([]);
  });

  it("ignores a move between two rungs the CRM never held", async () => {
    process.env.CRM_WEBHOOK_FOLLOW_VISIBILITY = "1";
    const { notifyCrmUpdated } = await import("./crm-notify");
    await notifyCrmUpdated(meeting({ visibility: "private" }), meeting({ visibility: "admins" }));
    expect(intents()).toEqual([]);
  });

  it("withdraws a deleted org meeting by default, and never names a private one", async () => {
    const { notifyCrmDeleted } = await import("./crm-notify");
    await notifyCrmDeleted(meeting({ visibility: "private" }));
    expect(intents()).toEqual([]);
    await notifyCrmDeleted(meeting());
    expect(intents()).toEqual([{ id: "mtg_1", org: "org_codefox_ai", kind: "deleted", settleMs: 0 }]);
  });
});

/**
 * An edit after the notes were written (notifyCrmUpdated, visibility
 * unchanged): a CRM holding the meeting hears a change to what the event
 * carries (a speaker renamed while reading the transcript is the common one),
 * held a minute to gather the edits made in it, and nothing for the
 * autosave's echo.
 */
describe("an edit", () => {
  const withSpeaker = (over: Partial<Meeting> = {}) =>
    meeting({
      transcript: [{ id: "s1", t: 0, speakerId: "spk_a", speaker: "Speaker 1", text: "hello" }],
      speakerNames: { spk_x: "Someone" },
      ...over,
    });
  const held = [{ id: "mtg_1", org: "org_codefox_ai", kind: "enhanced", settleMs: 60_000 }];

  it("pushes a speaker renamed after the notes were written, a minute later", async () => {
    const { notifyCrmUpdated } = await import("./crm-notify");
    await notifyCrmUpdated(withSpeaker(), withSpeaker({ speakerNames: { spk_x: "Someone", spk_a: "Zoltan" } }));
    expect(intents()).toEqual(held);
    expect(outbox.kickCrmDrain).not.toHaveBeenCalled();
  });

  it("pushes a new title", async () => {
    const { notifyCrmUpdated } = await import("./crm-notify");
    await notifyCrmUpdated(meeting(), meeting({ title: "Audit kickoff" }));
    expect(intents()).toEqual(held);
  });

  it("is pushed at once with the move when the same update shares the meeting", async () => {
    const { notifyCrmUpdated } = await import("./crm-notify");
    await notifyCrmUpdated(meeting({ visibility: "private" }), meeting({ title: "Audit kickoff" }));
    expect(intents()).toEqual([{ id: "mtg_1", org: "org_codefox_ai", kind: "enhanced", settleMs: 0 }]);
  });

  it("sends nothing for the autosave's echo, names in another order included", async () => {
    const { notifyCrmUpdated } = await import("./crm-notify");
    const names = { spk_a: "Zoltan", spk_b: "Omar" };
    await notifyCrmUpdated(
      withSpeaker({ speakerNames: names, rawNotes: "typed" } as Partial<Meeting>),
      withSpeaker({ speakerNames: { spk_b: "Omar", spk_a: "Zoltan" }, rawNotes: "typed more" } as Partial<Meeting>),
    );
    expect(intents()).toEqual([]);
  });

  it("sends nothing when the echo only re-cases an address or trims a name", async () => {
    const { notifyCrmUpdated } = await import("./crm-notify");
    // Calendar sync keeps the provider's casing; the PATCH route stores it
    // lower-cased and trimmed. Same people, so no push (and no second copy filed).
    const synced = [{ email: "Bob.Smith@Piraeus.gr", displayName: " Bob Smith ", isOrgMember: false }];
    const saved = [{ email: "bob.smith@piraeus.gr", displayName: "Bob Smith", isOrgMember: false }];
    await notifyCrmUpdated(
      meeting({ invitedAttendees: synced } as Partial<Meeting>),
      meeting({ invitedAttendees: saved } as Partial<Meeting>),
    );
    expect(intents()).toEqual([]);
  });

  it("leaves alone a meeting the CRM never got: private, or no notes yet", async () => {
    const { notifyCrmUpdated } = await import("./crm-notify");
    await notifyCrmUpdated(meeting({ visibility: "private" }), meeting({ visibility: "private", title: "New" }));
    await notifyCrmUpdated(meeting({ summary: undefined }), meeting({ summary: undefined, title: "New" }));
    expect(intents()).toEqual([]);
  });
});

/**
 * A redaction removes text for good, so a CRM holding the meeting must lose it
 * too: the meeting is pushed again at once, and a receiver that keeps the
 * latest push (AcmeCRM) replaces its copy.
 */
describe("notifyCrmRedacted", () => {
  it("pushes the meeting again at once", async () => {
    const { notifyCrmRedacted } = await import("./crm-notify");
    await notifyCrmRedacted(meeting({ transcript: [{ id: "s1", t: 0, speaker: "Zoltan", text: "kept" }] }));
    expect(intents()).toEqual([{ id: "mtg_1", org: "org_codefox_ai", kind: "enhanced", settleMs: 0 }]);
    expect(outbox.kickCrmDrain).toHaveBeenCalledTimes(1);
  });

  it("leaves alone a meeting the CRM never got: private, or no notes yet", async () => {
    const { notifyCrmRedacted } = await import("./crm-notify");
    await notifyCrmRedacted(meeting({ visibility: "private" }));
    await notifyCrmRedacted(meeting({ summary: undefined }));
    expect(intents()).toEqual([]);
  });
});

describe("CRM_WEBHOOK_SCOPED", () => {
  const members = [
    { id: "u_owner", email: "Owner@codefox.ai", role: "member", status: "active" },
    { id: "u_admin", email: "admin@codefox.ai", role: "admin", status: "active" },
    { id: "u_inv", email: "inv@codefox.ai", role: "member", status: "active" },
    { id: "u_other", email: "other@codefox.ai", role: "member", status: "active" },
    { id: "u_off", email: "off@codefox.ai", role: "admin", status: "deactivated" },
  ];
  const scoped = (visibility: "org" | "admins" | "private", over: Partial<Meeting> = {}) =>
    meeting({
      visibility,
      createdBy: "u_owner",
      invitedAttendees: [
        { email: "INV@codefox.ai", displayName: "Inv", isOrgMember: true },
        { email: "ext@elsewhere.com", displayName: "Ext", isOrgMember: false },
      ],
      ...over,
    } as Partial<Meeting>);

  beforeEach(() => {
    mem.members = members;
    process.env.CRM_WEBHOOK_SCOPED = "1";
  });
  afterEach(() => {
    delete process.env.CRM_WEBHOOK_SCOPED;
  });

  it("left unset, queues nothing for a private or admins meeting", async () => {
    delete process.env.CRM_WEBHOOK_SCOPED;
    const { notifyCrm } = await import("./crm-notify");
    await notifyCrm(scoped("private"));
    await notifyCrm(scoped("admins"));
    expect(intents()).toEqual([]);
  });

  it("is off for any value but 1", async () => {
    process.env.CRM_WEBHOOK_SCOPED = "true";
    const { notifyCrm } = await import("./crm-notify");
    await notifyCrm(scoped("private"));
    expect(intents()).toEqual([]);
  });

  it("queues a private meeting when it is on", async () => {
    const { notifyCrm } = await import("./crm-notify");
    await notifyCrm(scoped("private"));
    expect(intents().map((i) => i.kind)).toEqual(["enhanced"]);
  });

  it("private: the owner and every invitee, no admin, no other member", async () => {
    const { viewerEmailsFor } = await import("./crm-notify");
    expect((await viewerEmailsFor(scoped("private"))).sort()).toEqual([
      "ext@elsewhere.com",
      "inv@codefox.ai",
      "owner@codefox.ai",
    ]);
  });

  it("counts an invitee or share who has never signed in, as Arctic will when they do", async () => {
    mem.members = members.filter((m) => m.id === "u_owner");
    const { viewerEmailsFor } = await import("./crm-notify");
    const seen = await viewerEmailsFor(
      scoped("private", {
        invitedAttendees: [{ email: "New@codefox.ai", displayName: "New", responseStatus: "accepted", isOrgMember: true }],
        sharedWith: ["Later@codefox.ai"],
      }),
    );
    expect(seen.sort()).toEqual(["later@codefox.ai", "new@codefox.ai", "owner@codefox.ai"]);
  });

  it("drops a deactivated member even when invited or shared with", async () => {
    const { viewerEmailsFor } = await import("./crm-notify");
    const seen = await viewerEmailsFor(
      scoped("private", {
        invitedAttendees: [{ email: "off@codefox.ai", displayName: "Off", responseStatus: "accepted", isOrgMember: true }],
        sharedWith: ["OFF@codefox.ai"],
      }),
    );
    expect(seen).toEqual(["owner@codefox.ai"]);
  });

  it("managers: adds the active managers, never a deactivated one", async () => {
    const { viewerEmailsFor } = await import("./crm-notify");
    expect((await viewerEmailsFor(scoped("admins"))).sort()).toEqual([
      "admin@codefox.ai",
      "ext@elsewhere.com",
      "inv@codefox.ai",
      "owner@codefox.ai",
    ]);
  });

  it("includes explicit shares, as Arctic's own check does", async () => {
    const { viewerEmailsFor } = await import("./crm-notify");
    expect(await viewerEmailsFor(scoped("private", { sharedWith: ["Other@codefox.ai"] }))).toContain(
      "other@codefox.ai",
    );
  });

  it("carries the rung and the viewers on the event, and an org meeting stays as it was", async () => {
    const { buildCrmEnhanced } = await import("./crm-notify");
    const event = buildCrmEnhanced(scoped("private"), EMITTED_AT, ["owner@codefox.ai"]);
    expect(event).toMatchObject({ visibility: "private", viewerEmails: ["owner@codefox.ai"] });
    const org = buildCrmEnhanced(meeting(), EMITTED_AT);
    expect("visibility" in org).toBe(false);
    expect("viewerEmails" in org).toBe(false);
  });

  it("pushes at once when a person narrows a meeting, and not when nothing about access moved", async () => {
    const { notifyCrmUpdated } = await import("./crm-notify");
    const before = scoped("org");
    await notifyCrmUpdated(before, { ...before });
    expect(intents()).toEqual([]);
    await notifyCrmUpdated(before, scoped("private"));
    expect(intents()).toMatchObject([{ kind: "enhanced", settleMs: 0 }]);
  });

  it("pushes again when a share or an invitee changes at the same rung", async () => {
    const { notifyCrmUpdated } = await import("./crm-notify");
    await notifyCrmUpdated(scoped("private"), scoped("private", { sharedWith: ["other@codefox.ai"] }));
    await notifyCrmUpdated(scoped("private"), scoped("private", { invitedAttendees: [] }));
    expect(intents()).toHaveLength(2);
  });

  it("withdraws a deleted meeting at any rung, whatever FOLLOW_VISIBILITY says", async () => {
    const { notifyCrmDeleted } = await import("./crm-notify");
    await notifyCrmDeleted(scoped("private"));
    expect(intents().map((i) => i.kind)).toEqual(["deleted"]);
  });

  it("left unset, a narrowing is still a withdrawal and a private delete stays on the box", async () => {
    delete process.env.CRM_WEBHOOK_SCOPED;
    process.env.CRM_WEBHOOK_FOLLOW_VISIBILITY = "1";
    const { notifyCrmDeleted, notifyCrmUpdated } = await import("./crm-notify");
    await notifyCrmDeleted(scoped("private"));
    expect(intents()).toEqual([]);
    await notifyCrmUpdated(scoped("org"), scoped("private"));
    expect(intents().map((i) => i.kind)).toEqual(["deleted"]);
  });
});
