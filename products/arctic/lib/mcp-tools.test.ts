import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { RECORD_HINT } from "@codefox/shared/mcp/contract.ts";
import { checkContractFile } from "@codefox/shared/mcp/contract-file.ts";
import { UNTRUSTED_CONTENT_NOTE } from "@codefox/shared/mcp/tool-kit.ts";
import type { Meeting } from "./types";
import type { McpAuthCtx } from "./mcp-suite-token";
import { createTestDatabase } from "../tests/pg";

vi.mock("server-only", () => ({}));

// The queue has its own tests (enhance-queue.test.ts) and reaches the AI
// provider; here we only care that the tool's guards run before it is called,
// and that it is called with the id the caller was actually allowed to see.
const enqueueEnhanceMock = vi.hoisted(() => vi.fn());
vi.mock("./enhance-queue", () => ({ enqueueEnhance: enqueueEnhanceMock }));

// stop_meeting_bot, dispatch_meeting_bot and retry_meeting_bot reach the bot
// service over HTTP; only the calls matter here. `activeProvider` is pinned to
// the self-hosted path so the dispatch tools exercise the real-bot branch.
const stopBotMock = vi.hoisted(() => vi.fn(async () => {}));
const createBotMock = vi.hoisted(() =>
  vi.fn(async (_url: string, _opts: unknown): Promise<{ id: string; origin?: string | null }> => ({
    // bot ids are unique across meetings, as the bot service makes them.
    id: `bot_dispatched_${crypto.randomUUID().slice(0, 8)}`,
    origin: null,
  })),
);
vi.mock("./bot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./bot")>()),
  stopBot: stopBotMock,
  createBot: createBotMock,
  activeProvider: () => "selfhosted",
}));

// The CRM bridge has its own tests (crm-notify.test.ts); here only which hook
// a tool calls, and with what, matters.
const crmMocks = vi.hoisted(() => ({
  notifyCrmUpdated: vi.fn(async (_before: Meeting, _after: Meeting) => {}),
  notifyCrmDeleted: vi.fn(async (_meeting: Meeting) => {}),
}));
vi.mock("./crm-notify", () => crmMocks);

// email_meeting_notes and update_meeting's share notice send real mail; the
// provider is replaced, the rules (recipients, rate limit) stay real.
const emailMocks = vi.hoisted(() => ({
  configured: true,
  send: vi.fn(async (_payload: { recipients: string[] }) => ({ id: "email_1", count: 1 }) as
    | { id: string; count: number }
    | { error: string }),
}));
vi.mock("./email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./email")>()),
  emailConfigured: () => emailMocks.configured,
  sendMeetingShareEmail: emailMocks.send,
}));

// The workspace's members, when a test sets them; otherwise the real read.
const membersMock = vi.hoisted(() => ({ list: null as { email: string; status: string }[] | null }));
vi.mock("./members", async (importOriginal) => {
  const real = await importOriginal<typeof import("./members")>();
  return { ...real, listMembers: (orgId: string) => (membersMock.list as never) ?? real.listMembers(orgId) };
});

// A storage failure on the calendar read, on demand — the case that used to be
// reported as "no calendar connected".
const calendarFault = vi.hoisted(() => ({ fail: false }));
vi.mock("./db", async (importOriginal) => {
  const original = await importOriginal<typeof import("./db")>();
  return {
    ...original,
    getCalendarConnection: async (userId: string) => {
      if (calendarFault.fail) throw new Error("connection terminated unexpectedly");
      return original.getCalendarConnection(userId);
    },
  };
});

const testDb = await createTestDatabase();

const { applySchema, upsertMeeting, deleteMeeting, appendTranscriptSegment, appendChatMessage } = await import("./db");
const { recallToolset } = await import("./mcp-tools");
const { callTool } = await import("../tests/mcp-call");

await applySchema();

const ellis: McpAuthCtx = {
  userId: "usr_ellis",
  orgId: "org_codefox_ai",
  email: "ellis@codefox.ai",
  role: "member",
  clientName: "Claude",
  tokenId: "mct_1",
};

function base(id: string, over: Partial<Meeting>): Meeting {
  return {
    id,
    orgId: "org_codefox_ai",
    createdBy: "usr_ellis",
    visibility: "org",
    title: `Meeting ${id}`,
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    botId: null,
    startedAt: "2026-07-28T09:00:00.000Z",
    durationSec: 3600,
    status: "done",
    participants: ["Ellis Carver", "Hugo Salter"],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
    ...over,
  };
}

beforeAll(async () => {
  await upsertMeeting(
    base("m_pipeline_sync", {
      title: "Deploy pipeline sync",
      botId: "bot_pipeline",
      enhancedNotes: "## Notes\nWe agreed to ship the canary first.",
      summary: {
        tldr: "Canary first, fleet after.",
        decisions: ["Ship canary before fleet"],
        actionItems: [
          { id: "a1", text: "Promote canary image", owner: "Ellis", ownerEmail: "ellis@codefox.ai", done: false },
          { id: "a2", text: "Write rollback runbook", owner: "Hugo", done: true },
        ],
        topics: ["deploys", "canary"],
      },
      invitedAttendees: [
        {
          email: "ellis@codefox.ai",
          displayName: "Ellis Carver",
          responseStatus: "accepted",
          isOrgMember: true,
        },
        {
          email: "hugo@codefox.ai",
          displayName: "Hugo Salter",
          responseStatus: "accepted",
          isOrgMember: true,
        },
      ],
      recordings: [
        {
          id: "recording-segment-1",
          startedAt: "2026-07-28T09:00:05.000Z",
          durationSec: 3550,
          sizeBytes: 123456,
        },
      ],
    })
  );
  // 250 transcript segments → 2 pages at the 200-segment page size.
  for (let i = 0; i < 250; i++) {
    await appendTranscriptSegment("bot_pipeline", {
      id: `c${i}`,
      t: i * 15,
      speaker: i % 2 ? "Hugo Salter" : "Ellis Carver",
      text: `Segment number ${i}.`,
    });
  }

  // A meeting with captured in-call chat (#502): a pasted link, an
  // unattributed message, and a link spoken into the transcript.
  await upsertMeeting(
    base("m_chat_links", {
      title: "Editorial sync",
      botId: "bot_chat_links",
      // Summarized, so it stays out of get_action_items' unsummarized census.
      summary: { tldr: "Editorial catch-up.", decisions: [], actionItems: [], topics: [] },
    })
  );
  await appendTranscriptSegment("bot_chat_links", {
    id: "t1",
    t: 30,
    speaker: "Hugo Salter",
    text: "The style guide lives at https://example.com/style-guide for reference.",
  });
  await appendChatMessage("bot_chat_links", {
    id: "cm1",
    at: "2026-07-28T09:02:00.000Z",
    sender: "Ellis Carver",
    text: "please read https://example.com/editorial-brief before Thursday",
  });
  await appendChatMessage("bot_chat_links", {
    id: "cm2",
    at: "2026-07-28T09:03:00.000Z",
    text: "the zeitgeist piece was great",
  });

  await upsertMeeting(
    base("m_private_mine", {
      title: "Private planning of mine",
      visibility: "private",
      startedAt: "2026-07-27T10:00:00.000Z",
      summary: {
        tldr: "Personal plan.",
        decisions: [],
        actionItems: [{ id: "p1", text: "Draft the plan doc", owner: "Ellis", done: false }],
        topics: ["planning"],
      },
    })
  );
  await upsertMeeting(
    base("m_private_other", {
      title: "Someone else's private sync",
      visibility: "private",
      createdBy: "usr_other",
      invitedAttendees: [
        {
          email: "other@codefox.ai",
          responseStatus: "accepted",
          isOrgMember: true,
        },
      ],
    })
  );
  await upsertMeeting(
    base("m_other_org", {
      title: "Foreign org meeting",
      orgId: "org_elsewhere",
      createdBy: "usr_stranger",
    })
  );

  // A calendar import the bot was never dispatched for — no participants, no
  // transcript, dated in the future. The reason `list_meetings` grew a status
  // filter: a bare `from` used to return a fortnight of these ahead of the
  // meetings that actually happened.
  await upsertMeeting(
    base("m_upcoming", {
      title: "Next week's planning",
      status: "upcoming",
      startedAt: "2026-08-19T09:00:00.000Z",
      participants: [],
    })
  );
  await upsertMeeting(
    base("m_upcoming_later", {
      title: "The week after",
      status: "upcoming",
      startedAt: "2026-08-26T09:00:00.000Z",
      participants: [],
    })
  );

  // Recorded, transcript intact, enhancement never landed — the exact shape of
  // the daily that read as an empty meeting through the MCP.
  await upsertMeeting(
    base("m_no_summary", {
      title: "Daily with no summary",
      botId: "bot_nosummary",
      status: "failed",
      startedAt: "2026-07-26T09:00:00.000Z",
      invitedAttendees: [
        {
          email: "ellis@codefox.ai",
          displayName: "Ellis Carver",
          responseStatus: "accepted",
          isOrgMember: true,
        },
        {
          email: "zoltan@codefox.ai",
          displayName: "Zoltan Lund",
          responseStatus: "needsAction",
          isOrgMember: true,
        },
        {
          email: "declined@partner.com",
          displayName: "Busy Partner",
          responseStatus: "declined",
          isOrgMember: false,
        },
      ],
      detectedParticipants: [
        {
          name: "Ellis Carver",
          firstSeenAt: "2026-07-26T09:00:00.000Z",
          lastSeenAt: "2026-07-26T09:50:00.000Z",
          intervals: [
            { joinedAt: "2026-07-26T09:00:00.000Z", leftAt: "2026-07-26T09:30:00.000Z" },
            { joinedAt: "2026-07-26T09:40:00.000Z", leftAt: "2026-07-26T09:50:00.000Z" },
          ],
          matchedEmail: "ellis@codefox.ai",
          matchedDisplayName: "Ellis Carver",
          matchConfidence: "high",
        },
        {
          name: "Unknown Guest",
          firstSeenAt: "2026-07-26T09:05:00.000Z",
          lastSeenAt: "2026-07-26T09:25:00.000Z",
          matchConfidence: "none",
        },
      ],
    })
  );
  for (let i = 0; i < 4; i++) {
    await appendTranscriptSegment("bot_nosummary", {
      id: `n${i}`,
      t: i * 10,
      speaker: i === 3 ? "Unknown Guest" : "Ellis Carver",
      text: `Unsummarized segment ${i}.`,
    });
  }
});

beforeEach(() => {
  enqueueEnhanceMock.mockReset();
});

afterAll(() => testDb.drop());

/** Call a tool and parse the JSON payload out of its text content. */
async function run(name: string, args: Record<string, unknown>, ctx: McpAuthCtx = ellis) {
  const res = await callTool(ctx, name, args);
  return { res, json: res.isError ? null : JSON.parse(res.content[0].text) };
}

describe("toolset shape", () => {
  it("exposes the meeting tools, the settings tools, and the membership tools", () => {
    expect(recallToolset.map((t) => t.def.name)).toEqual([
      "list_meetings",
      "search_meetings",
      "get_meeting",
      "download_recording",
      "get_action_items",
      "find_person",
      "get_attendance",
      "list_note_templates",
      "enhance_meeting",
      "remind_in_meeting",
      "list_reminders",
      "cancel_reminder",
      "set_meeting_archived",
      "delete_meeting",
      "stop_meeting_bot",
      "revoke_meeting_link",
      "dispatch_meeting_bot",
      "retry_meeting_bot",
      "create_meeting_link",
      "email_meeting_notes",
      "update_meeting",
      "set_action_item_done",
      "disconnect_calendar",
      "get_settings",
      "set_workspace_branding",
      "set_notetaker",
      "set_sharing_default",
      "set_install_config",
      "get_fleet_health",
      "set_my_calendar_rules",
      "list_members",
      "invite_member",
      "revoke_invitation",
      "set_member_role",
      "set_member_active",
      "get_glossary",
      "accept_glossary_suggestion",
      "dismiss_glossary_suggestion",
      "restore_glossary_suggestion",
      "ask_meeting",
      "set_meeting_recording",
      "remove_meeting_part",
      "get_transcript_corrections",
      "undo_transcript_correction",
      "get_sidecar",
      "operate_sidecar",
      "get_agent_assist",
      "operate_agent_assist",
      "get_brand_moment",
      "operate_brand_moment",
      "download_brand_moment_preview",
      "list_booking_links",
      "create_booking_link",
      "update_booking_link",
      "delete_booking_link",
      "cancel_booking",
      "connect_calendar",
      "list_calendar_events",
      "sync_calendar_now",
      "import_teammate_photos",
      "list_notifications",
      "mark_notifications_read",
      "clear_notifications",
      "set_notification_preferences",
      "set_recap_email",
      "set_glossary",
      "scan_meetings_for_glossary",
      "list_colleagues",
      "get_person_photo",
      "rename_company",
      "get_activity_log",
      "get_meeting_failures",
      "get_setup_checklist",
      "get_updates_status",
      "apply_update",
      "set_auto_update",
      "get_notetaker_accounts",
      "sign_in_notetaker_account",
      "report_bug",
      "import_recordings",
      "upload_recording",
      "list_recording_imports",
      "preview_recording_import",
      "retry_recording_import",
      "disconnect_google_drive",
    ]);
    for (const t of recallToolset) {
      expect(t.def.description.length).toBeGreaterThan(20);
      // Every description rides along in every client's context on every connect.
      expect(t.def.description.length, t.def.name).toBeLessThanOrEqual(600);
      // The old internal codename must not reach a client's tool list as COPY.
      // `set_install_config` is exempt: its description is generated from the
      // config registry, whose keys are the real environment variables this
      // install reads, and a key name is not copy.
      if (t.def.name !== "set_install_config") {
        expect(t.def.description).not.toMatch(/recall/i);
      }
      expect(t.def.inputSchema).toMatchObject({ type: "object" });
    }
  });
});

describe("list_meetings", () => {
  it("returns org-visible + own private meetings, never other orgs or others' private", async () => {
    const { json } = await run("list_meetings", {});
    const ids = json.meetings.map((m: { id: string }) => m.id);
    expect(ids).toContain("m_pipeline_sync");
    expect(ids).toContain("m_private_mine");
    expect(ids).not.toContain("m_private_other");
    expect(ids).not.toContain("m_other_org");
  });

  it("filters by date range and carries the summary tldr", async () => {
    const { json } = await run("list_meetings", {
      from: "2026-07-28",
      to: "2026-07-29",
    });
    const ids = json.meetings.map((m: { id: string }) => m.id);
    expect(ids).toContain("m_pipeline_sync");
    expect(ids).not.toContain("m_private_mine"); // — outside range
    const m = json.meetings.find((x: { id: string }) => x.id === "m_pipeline_sync");
    expect(m.tldr).toBe("Canary first, fleet after.");
    expect(m.transcript).toBeUndefined();
  });

  it("leaves meetings that never took place out of the default list", async () => {
    const { json } = await run("list_meetings", {});
    const ids = json.meetings.map((m: { id: string }) => m.id);
    expect(ids).not.toContain("m_upcoming");
    expect(ids).toContain("m_pipeline_sync");
  });

  it("does not let a bare `from` pull in the forward calendar", async () => {
    // The bug: from-only returned a fortnight of upcoming placeholders,
    // newest first, so the meeting that had actually happened came last.
    const { json } = await run("list_meetings", { from: "2026-07-26" });
    const ids = json.meetings.map((m: { id: string }) => m.id);
    expect(ids).not.toContain("m_upcoming");
    expect(ids).not.toContain("m_upcoming_later");
    expect(ids[0]).toBe("m_pipeline_sync"); // newest held meeting,
  });

  it("returns the forward calendar soonest-first on request", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-08-12T12:00:00.000Z"));
    try {
      const { json } = await run("list_meetings", { status: "upcoming" });
      const ids = json.meetings.map((m: { id: string }) => m.id);
      expect(ids).toEqual(["m_upcoming", "m_upcoming_later"]);
      expect(ids).not.toContain("m_pipeline_sync");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps cancelled and already-past rows out of the forward calendar", async () => {
    // The report: status='upcoming' returned cancelled July to September
    // calls, soonest first, ahead of anything actually still to come.
    await upsertMeeting(
      base("m_cancelled_past", { status: "cancelled", startedAt: "2026-07-24T09:00:00.000Z", participants: [] })
    );
    await upsertMeeting(
      base("m_cancelled_future", { status: "cancelled", startedAt: "2026-08-20T09:00:00.000Z", participants: [] })
    );
    await upsertMeeting(
      base("m_stale_import", { status: "upcoming", startedAt: "2026-08-01T09:00:00.000Z", participants: [] })
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-08-12T12:00:00.000Z"));
    try {
      const { json } = await run("list_meetings", { status: "upcoming" });
      const ids = json.meetings.map((m: { id: string }) => m.id);
      expect(ids).toEqual(["m_upcoming", "m_upcoming_later"]);
      expect(json.total).toBe(2);
    } finally {
      vi.useRealTimers();
      for (const id of ["m_cancelled_past", "m_cancelled_future", "m_stale_import"]) {
        await deleteMeeting(id, "org_codefox_ai");
      }
    }
  });

  it("returns both when asked for all, still newest-first", async () => {
    const { json } = await run("list_meetings", { status: "all" });
    const ids = json.meetings.map((m: { id: string }) => m.id);
    expect(ids).toContain("m_upcoming");
    expect(ids).toContain("m_pipeline_sync");
    expect(ids[0]).toBe("m_upcoming_later"); // The furthest out
  });

  it("pages through the complete visible list with an explicit next offset", async () => {
    const first = (await run("list_meetings", { limit: 1, offset: 0 })).json;
    const second = (await run("list_meetings", { limit: 1, offset: first.nextOffset })).json;

    expect(first.total).toBeGreaterThan(1);
    expect(first.offset).toBe(0);
    expect(first.nextOffset).toBe(1);
    expect(first.truncated).toBe(true);
    expect(second.offset).toBe(1);
    expect(second.meetings[0].id).not.toBe(first.meetings[0].id);
  });
});

describe("list_meetings page size", () => {
  // A full page of big meetings — 30 in the room, 40 invited, a paragraph of
  // TL;DR each — is what a 100-row call returns on a busy org. It must stay
  // well under a client's ~20k-token result budget (~4 chars a token).
  it("keeps a full page of heavy meetings under ~12k tokens, clamping an oversized limit", async () => {
    const heavyOrg = "org_heavy_lists";
    const people = Array.from({ length: 30 }, (_, i) => `Participant Number ${i}`);
    const invited = Array.from({ length: 40 }, (_, i) => ({
      email: `invitee.number.${i}@a-long-partner-domain.example.com`,
      responseStatus: "accepted" as const,
      isOrgMember: false,
    }));
    for (let i = 0; i < 100; i++) {
      await upsertMeeting(
        base(`m_heavy_${i}`, {
          orgId: heavyOrg,
          title: `Quarterly planning with the extended partner group, session ${i}`,
          startedAt: new Date(Date.UTC(2026, 5, 1 + (i % 28), 9)).toISOString(),
          participants: people,
          invitedAttendees: invited,
          summary: { tldr: "We reviewed the plan in depth. ".repeat(20), decisions: [], actionItems: [], topics: [] },
        }),
      );
    }
    const res = await callTool({ ...ellis, orgId: heavyOrg }, "list_meetings", { limit: 100 });
    const json = JSON.parse(res.content[0].text);
    expect(json.meetings).toHaveLength(50); // clamped; the rest is one nextOffset away
    expect(json.nextOffset).toBe(50);
    expect(res.content[0].text.length).toBeLessThan(48_000);
    expect(json.meetings[0]).toMatchObject({ participantCount: 30, attendeeCount: 40 });
    expect(json.meetings[0].attendees).toHaveLength(3);
    expect(json.meetings[0].tldr.length).toBeLessThanOrEqual(200);
    const last = JSON.parse(
      (await callTool({ ...ellis, orgId: heavyOrg }, "list_meetings", { limit: 50, offset: 50 })).content[0].text,
    );
    expect(last.meetings).toHaveLength(50);
    expect(last.nextOffset).toBeUndefined();
  });
});

describe("words from the call", () => {
  it.each([
    ["list_meetings", {}],
    ["search_meetings", { query: "canary" }],
    ["get_meeting", { meeting_id: "m_pipeline_sync" }],
    ["get_action_items", {}],
    ["find_person", { query: "ellis" }],
    ["get_attendance", { meeting_id: "m_pipeline_sync" }],
  ])("%s carries the suite's note beside an untouched payload", async (name, args) => {
    const { res, json } = await run(name, args);
    expect(json).toBeTruthy();
    expect(res.content[1].text).toBe(UNTRUSTED_CONTENT_NOTE);
  });

  it("a refusal, and a tool of Arctic's own words, carry no note", async () => {
    expect((await run("get_meeting", { meeting_id: "m_private_other" })).res.content).toHaveLength(1);
    expect((await run("list_note_templates", {})).res.content).toHaveLength(1);
  });
});

describe("get_meeting", () => {
  it("returns summary, notes and attendees without transcript by default", async () => {
    const { json } = await run("get_meeting", { meeting_id: "m_pipeline_sync" });
    expect(json.title).toBe("Deploy pipeline sync");
    expect(json.notes).toMatch(/canary first/i);
    expect(json.summary.decisions).toEqual(["Ship canary before fleet"]);
    expect(json.attendees.length).toBe(2);
    expect(json.transcript).toBeUndefined();
    expect(json.transcriptSegments).toBe(250);
    expect(json.recordings).toBe(1);
    expect(json.recordingAvailable).toBe(true);
    expect(json.recordingSegments).toEqual([
      {
        id: "recording-segment-1",
        startedAt: "2026-07-28T09:00:05.000Z",
        durationSec: 3550,
        sizeBytes: 123456,
      },
    ]);
  });

  it("pages the transcript at 200 segments", async () => {
    const p1 = (await run("get_meeting", { meeting_id: "m_pipeline_sync", include_transcript: true }))
      .json;
    expect(p1.transcript.page).toBe(1);
    expect(p1.transcript.pageCount).toBe(2);
    expect(p1.transcript.lines.length).toBe(200);
    expect(p1.transcript.lines[0]).toMatch(/Ellis Carver: Segment number 0\./);
    // Each line's id, in order: what remove_meeting_part takes.
    expect(p1.transcript.segmentIds).toHaveLength(200);
    expect(typeof p1.transcript.segmentIds[0]).toBe("string");
    // The Transcript tab's at-rest badge rides along.
    expect(p1.transcriptProtection).toMatchObject({ lines: expect.any(Number) });

    const p2 = (
      await run("get_meeting", {
        meeting_id: "m_pipeline_sync",
        include_transcript: true,
        transcript_page: 2,
      })
    ).json;
    expect(p2.transcript.lines.length).toBe(50);
    expect(p2.transcript.lines[0]).toMatch(/Segment number 200\./);
    // A paging loop ends: page 1 names the next page, the last names none.
    expect(p1.transcript.nextPage).toBe(2);
    expect(p2.transcript.nextPage).toBeUndefined();
  });

  it("refuses a transcript page past the end instead of repeating the last one", async () => {
    const { res } = await run("get_meeting", {
      meeting_id: "m_pipeline_sync",
      include_transcript: true,
      transcript_page: 3,
    });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/has 2 page/);
  });

  it("refuses meetings the caller cannot view, with an isError result", async () => {
    for (const id of ["m_private_other", "m_other_org", "m_missing"]) {
      const { res } = await run("get_meeting", { meeting_id: id });
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toMatch(/not found/i);
    }
  });

  it("flags a recorded meeting whose summary never landed, and names the way out", async () => {
    const { json } = await run("get_meeting", { meeting_id: "m_no_summary" });
    expect(json.summary).toBeNull();
    expect(json.summaryAvailable).toBe(false);
    expect(json.transcriptSegments).toBe(4);
    expect(json.hint).toMatch(/include_transcript=true/);
    expect(json.hint).toMatch(/enhance_meeting/);
    expect(json.recordings).toBe(0);
    expect(json.recordingAvailable).toBe(false);
    expect(json.recordingSegments).toEqual([]);
  });

  it("says nothing about summaries when one exists", async () => {
    const { json } = await run("get_meeting", { meeting_id: "m_pipeline_sync" });
    expect(json.summaryAvailable).toBe(true);
    expect(json.hint).toBeUndefined();
  });

  it("returns shared links (chat first) and the in-call chat by default (#502)", async () => {
    const { json } = await run("get_meeting", { meeting_id: "m_chat_links" });
    expect(json.links).toEqual([
      "https://example.com/editorial-brief",
      "https://example.com/style-guide",
    ]);
    expect(json.chatMessages).toBe(2);
    expect(json.chat.lines).toHaveLength(2);
    expect(json.chat.lines[0]).toMatch(
      /^\[.+\] Ellis Carver: please read https:\/\/example\.com\/editorial-brief before Thursday$/
    );
    // An unattributed message renders under the generic label.
    expect(json.chat.lines[1]).toMatch(/\] Participant: the zeitgeist piece was great$/);
  });

  it("omits chat and links entirely on a chat-less meeting", async () => {
    const { json } = await run("get_meeting", { meeting_id: "m_pipeline_sync" });
    expect(json.chatMessages).toBe(0);
    expect(json.chat).toBeUndefined();
    expect(json.links).toBeUndefined();
  });
});

describe("search_meetings", () => {
  it("finds meetings by content and respects visibility", async () => {
    const { json } = await run("search_meetings", { query: "pipeline" });
    const ids = json.results.map((r: { id: string }) => r.id);
    expect(ids).toContain("m_pipeline_sync");

    const foreign = await run("search_meetings", { query: "Foreign org" });
    expect(foreign.json.results.length).toBe(0);
  });

  it("errors on a blank query", async () => {
    const { res } = await run("search_meetings", { query: "   " });
    expect(res.isError).toBe(true);
  });

  it("finds a meeting by a term that only ever appeared in its chat (#502)", async () => {
    const { json } = await run("search_meetings", { query: "zeitgeist" });
    expect(json.results.map((r: { id: string }) => r.id)).toContain("m_chat_links");
  });
});

describe("source parameter", () => {
  const imp = (id: string, kind: "upload" | "drive") =>
    base(id, {
      title: `Imported ${id}`,
      summary: { tldr: "Imported.", decisions: [], actionItems: [], topics: [] },
      source: "import",
      import: { kind, state: "done", name: id, requestedAt: "2026-07-27T00:00:00Z", updatedAt: "2026-07-27T00:00:00Z" },
    });
  beforeAll(async () => {
    await upsertMeeting(imp("m_src_up", "upload"));
    await upsertMeeting(imp("m_src_dr", "drive"));
  });
  afterAll(async () => {
    await deleteMeeting("m_src_up", "org_codefox_ai");
    await deleteMeeting("m_src_dr", "org_codefox_ai");
  });

  it("list_meetings: imported, a kind, and notetaker", async () => {
    const ids = async (source: string) =>
      (await run("list_meetings", { source })).json.meetings.map((m: { id: string }) => m.id);
    const imported = await ids("imported");
    expect(imported).toEqual(expect.arrayContaining(["m_src_up", "m_src_dr"]));
    expect(imported).not.toContain("m_pipeline_sync");
    expect(await ids("drive")).toEqual(["m_src_dr"]);
    const notetaker = await ids("notetaker");
    expect(notetaker).toContain("m_pipeline_sync");
    expect(notetaker).not.toContain("m_src_up");
  });

  it("search_meetings: a source alone is a filter", async () => {
    const { json } = await run("search_meetings", { source: "upload" });
    expect(json.results.map((r: { id: string }) => r.id)).toEqual(["m_src_up"]);
  });
});

describe("get_action_items", () => {
  it("aggregates open items across visible meetings with meeting refs", async () => {
    const { json } = await run("get_action_items", {});
    const texts = json.items.map((i: { text: string }) => i.text);
    expect(texts).toContain("Promote canary image");
    expect(texts).toContain("Draft the plan doc");
    expect(texts).not.toContain("Write rollback runbook"); // done
    const item = json.items.find((i: { text: string }) => i.text === "Promote canary image");
    expect(item.meetingTitle).toBe("Deploy pipeline sync");
    // The owner as a person, when the recap matched them to an invitee.
    expect(item.ownerEmail).toBe("ellis@codefox.ai");
  });

  it("filters by assignee and can include done items", async () => {
    const hugo = await run("get_action_items", { assignee: "hugo", include_done: true });
    const texts = hugo.json.items.map((i: { text: string }) => i.text);
    expect(texts).toEqual(["Write rollback runbook"]);
  });

  it("pages: a limit returns that many items, a total, and the next offset", async () => {
    const all = (await run("get_action_items", { include_done: true })).json;
    expect(all.total).toBeGreaterThan(1);
    expect(all.nextOffset).toBeUndefined();
    const first = (await run("get_action_items", { include_done: true, limit: 1 })).json;
    expect(first.items).toHaveLength(1);
    expect(first.total).toBe(all.total);
    expect(first.nextOffset).toBe(1);
    const second = (await run("get_action_items", { include_done: true, limit: 1, offset: 1 })).json;
    expect(second.items[0]).toEqual(all.items[1]);
  });

  it("declares the meetings whose actions it could not see", async () => {
    const { json } = await run("get_action_items", {});
    const ids = json.unsummarizedMeetings.map((m: { id: string }) => m.id);
    expect(ids).toContain("m_no_summary");
    expect(json.coverageNote).toMatch(/enhance_meeting/);
  });

  it("omits the coverage note when every meeting in range is summarized", async () => {
    const { json } = await run("get_action_items", { from: "2026-07-27", to: "2026-07-28" });
    expect(json.unsummarizedMeetings).toBeUndefined();
    expect(json.coverageNote).toBeUndefined();
  });
});

describe("get_attendance", () => {
  beforeAll(async () => {
    // Every line timed. Two diarization ids renamed to one person who holds
    // the floor, and a second person with more lines but far less speech.
    await upsertMeeting(
      base("m_talk_time", {
        title: "Talk time call",
        botId: "bot_talk_time",
        speakerNames: { spk_1: "Ellis Carver", spk_2: "Ellis Carver", spk_3: "Hugo Salter" },
      })
    );
    const lines: [string, number, number, string][] = [
      ["k1", 0, 50, "spk_1"],
      ["k2", 50, 52, "spk_3"],
      ["k3", 52, 54, "spk_3"],
      ["k4", 54, 56, "spk_3"],
      ["k5", 56, 86, "spk_2"],
      ["k6", 84, 88, "spk_3"], // two seconds over Ellis: both are credited
    ];
    for (const [id, t, tEnd, speakerId] of lines) {
      await appendTranscriptSegment("bot_talk_time", {
        id,
        t,
        tEnd,
        speakerId,
        speaker: `Speaker ${speakerId.slice(-1)}`,
        text: `Line ${id}.`,
      });
    }
  });

  it("separates RSVP from who actually turned up, with time present", async () => {
    const { json } = await run("get_attendance", { meeting_id: "m_no_summary" });
    expect(json.rosterAvailable).toBe(true);
    expect(json.counts).toMatchObject({ invited: 3, accepted: 1, declined: 1, noReply: 1 });

    const ellis = json.attendees.find((a: { email: string }) => a.email === "ellis@codefox.ai");
    expect(ellis.attended).toBe(true);
    expect(ellis.minutesPresent).toBe(40); // 30 + 10 across two stretches
    expect(ellis.rejoins).toBe(1);

    const zoltan = json.attendees.find((a: { email: string }) => a.email === "zoltan@codefox.ai");
    expect(zoltan.attended).toBe(false);
    expect(zoltan.minutesPresent).toBeUndefined();
  });

  it("lists no-shows with their RSVP and drop-ins who were never invited", async () => {
    const { json } = await run("get_attendance", { meeting_id: "m_no_summary" });
    const noShowEmails = json.noShows.map((n: { email: string }) => n.email);
    expect(noShowEmails).toEqual(
      expect.arrayContaining(["zoltan@codefox.ai", "declined@partner.com"])
    );
    expect(json.noShows.find((n: { email: string }) => n.email === "declined@partner.com").rsvp)
      .toBe("declined");
    expect(json.dropIns).toEqual([
      expect.objectContaining({ name: "Unknown Guest", minutesPresent: 20 }),
    ]);
  });

  it("counts transcript lines so present-but-silent is distinguishable", async () => {
    // Untimed lines: line counts only, no talk time.
    const { json } = await run("get_attendance", { meeting_id: "m_no_summary" });
    expect(json.speakers).toEqual([
      { name: "Ellis Carver", turns: 3 },
      { name: "Unknown Guest", turns: 1 },
    ]);
  });

  it("adds talk time when every line is timed, and ranks by it rather than by lines", async () => {
    const { json } = await run("get_attendance", { meeting_id: "m_talk_time" });
    expect(json.speakers).toEqual([
      { name: "Ellis Carver", turns: 2, talkSec: 80, share: 0.889 },
      { name: "Hugo Salter", turns: 4, talkSec: 10, share: 0.111 },
    ]);
  });

  it("refuses to guess attendance when the bot never scraped a roster", async () => {
    const { json } = await run("get_attendance", { meeting_id: "m_pipeline_sync" });
    expect(json.rosterAvailable).toBe(false);
    expect(json.noShows).toBeUndefined(); // never invent no-shows from silence
    expect(json.counts.attended).toBeUndefined();
    expect(json.note).toMatch(/attendance is not/i);
    for (const a of json.attendees) expect(a.attended).toBeUndefined();
  });

  it("respects visibility", async () => {
    const { res } = await run("get_attendance", { meeting_id: "m_other_org" });
    expect(res.isError).toBe(true);
  });
});

describe("enhance_meeting", () => {
  it("queues Arctic's own summarizer for a meeting that has none", async () => {
    enqueueEnhanceMock.mockResolvedValue({
      id: "m_no_summary",
      enhancement: { state: "queued", updatedAt: "2026-08-12T10:00:00.000Z" },
    });
    const { json } = await run("enhance_meeting", { meeting_id: "m_no_summary" });
    expect(enqueueEnhanceMock).toHaveBeenCalledWith("m_no_summary");
    expect(json.state).toBe("queued");
    expect(json.transcriptSegments).toBe(4);
    expect(json.message).not.toMatch(/Arctic/); // name-free: correct on every white-labelled install;
    expect(json.message).not.toMatch(/Recall/i);
  });

  it("will not silently replace an existing summary", async () => {
    const { res } = await run("enhance_meeting", { meeting_id: "m_pipeline_sync" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/already has a summary/i);
    expect(enqueueEnhanceMock).not.toHaveBeenCalled();
  });

  it("replaces it when the caller explicitly forces", async () => {
    enqueueEnhanceMock.mockResolvedValue({
      id: "m_pipeline_sync",
      enhancement: { state: "queued", updatedAt: "2026-08-12T10:00:00.000Z" },
    });
    const { json } = await run("enhance_meeting", { meeting_id: "m_pipeline_sync", force: true });
    expect(enqueueEnhanceMock).toHaveBeenCalledWith("m_pipeline_sync");
    expect(json.state).toBe("queued");
  });

  it("reports the empty-transcript case instead of pretending it queued", async () => {
    enqueueEnhanceMock.mockResolvedValue(null); // below the queue's transcript floor
    const { res } = await run("enhance_meeting", { meeting_id: "m_no_summary" });
    expect(res.isError).toBe(true);
    // The one precondition sentence every Enhance door says (lib/enhance-readiness.ts).
    expect(res.content[0].text).toContain(
      "Nothing to enhance yet: this meeting has no transcript, or too little of one to write notes from.",
    );
  });

  it("checks visibility BEFORE touching the queue", async () => {
    // enqueueEnhance takes an unscoped id — this is the only thing between a
    // bearer token and another org's meetings.
    for (const id of ["m_other_org", "m_private_other"]) {
      const { res } = await run("enhance_meeting", { meeting_id: id });
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toMatch(/not found/i);
    }
    expect(enqueueEnhanceMock).not.toHaveBeenCalled();
  });

  // A re-run replaces the summary for everyone and brings back lines the owner
  // removed, so once one exists it is the owner's, as in the web route.
  const hugo: McpAuthCtx = { ...ellis, userId: "usr_hugo", email: "hugo@codefox.ai", tokenId: "mct_2" };

  it("refuses a non-owner's force, without pointing them at force=true", async () => {
    for (const args of [{ force: true }, {}]) {
      const { res } = await run("enhance_meeting", { meeting_id: "m_pipeline_sync", ...args }, hugo);
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toMatch(/Only the owner of "Deploy pipeline sync" can regenerate its summary/);
      expect(res.content[0].text).not.toMatch(/force=true/);
    }
    expect(enqueueEnhanceMock).not.toHaveBeenCalled();
  });

  it("still lets a non-owner who can see it write the first summary", async () => {
    enqueueEnhanceMock.mockResolvedValue({
      id: "m_no_summary",
      enhancement: { state: "queued", updatedAt: "2026-08-12T10:00:00.000Z" },
    });
    const { json } = await run("enhance_meeting", { meeting_id: "m_no_summary" }, hugo);
    expect(enqueueEnhanceMock).toHaveBeenCalledWith("m_no_summary");
    expect(json.state).toBe("queued");
  });
});

describe("note templates", () => {
  const hugo: McpAuthCtx = { ...ellis, userId: "usr_hugo", email: "hugo@codefox.ai", tokenId: "mct_2" };

  it("list_note_templates gives each id, title and section headings, standard first", async () => {
    const { json } = await run("list_note_templates", {});
    expect(json.templates[0]).toMatchObject({ id: "standard", sections: [] });
    const sales = json.templates.find((t: { id: string }) => t.id === "sales-discovery");
    expect(sales.title).toBe("Sales discovery");
    expect(sales.sections).toContain("Decision process");
    expect(json.templates).toHaveLength(9);
    expect(json.note).toMatch(/template_id/);
  });

  it("writes a first summary in the chosen template", async () => {
    enqueueEnhanceMock.mockResolvedValue({
      id: "m_no_summary",
      enhancement: { state: "queued", updatedAt: "2026-08-12T10:00:00.000Z" },
    });
    const { json } = await run("enhance_meeting", { meeting_id: "m_no_summary", template_id: " standup " });
    expect(enqueueEnhanceMock).toHaveBeenCalledWith("m_no_summary", { templateId: "standup", notesOnly: true });
    expect(json.template).toBe("Stand-up");
    expect(json.message).toMatch(/summary and notes are being generated/);
  });

  it("asks for force before rewriting existing notes, and says the summary stays", async () => {
    const { res } = await run("enhance_meeting", { meeting_id: "m_pipeline_sync", template_id: "standup" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/Pass force=true with template_id/);
    expect(res.content[0].text).toMatch(/keeps the summary and action items/);
    expect(enqueueEnhanceMock).not.toHaveBeenCalled();
  });

  it("with force, rewrites the notes only", async () => {
    enqueueEnhanceMock.mockResolvedValue({
      id: "m_pipeline_sync",
      enhancement: { state: "queued", scope: "notes", updatedAt: "2026-08-12T10:00:00.000Z" },
    });
    const { json } = await run("enhance_meeting", {
      meeting_id: "m_pipeline_sync",
      template_id: "project-sync",
      force: true,
    });
    expect(enqueueEnhanceMock).toHaveBeenCalledWith("m_pipeline_sync", { templateId: "project-sync", notesOnly: true });
    expect(json.message).toMatch(/rewritten in the "Project sync" template; the summary, decisions and action items stay/);
  });

  it("refuses an unknown template_id before anything is queued, naming the real ones", async () => {
    for (const template_id of ["board-deck", "", 3]) {
      const { res } = await run("enhance_meeting", { meeting_id: "m_no_summary", template_id });
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toMatch(/Unknown template_id .* list_note_templates .*standard, one-to-one/);
    }
    expect(enqueueEnhanceMock).not.toHaveBeenCalled();
  });

  it("keeps a template switch on written-up notes the owner's", async () => {
    const { res } = await run(
      "enhance_meeting",
      { meeting_id: "m_pipeline_sync", template_id: "standup", force: true },
      hugo,
    );
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/Only the owner of "Deploy pipeline sync"/);
    expect(enqueueEnhanceMock).not.toHaveBeenCalled();
  });
});

describe("find_person", () => {
  it("resolves a name query to people summaries", async () => {
    const { json } = await run("find_person", { query: "Hugo" });
    expect(json.people.length).toBeGreaterThan(0);
    expect(json.people[0].email).toBe("hugo@codefox.ai");
    expect(json.people[0].meetingCount).toBeGreaterThan(0);
  });

  it("resolves an email query to a person detail with recent meetings", async () => {
    const { json } = await run("find_person", { query: "hugo@codefox.ai" });
    expect(json.person.email).toBe("hugo@codefox.ai");
    expect(json.person.recentMeetings.length).toBeGreaterThan(0);
  });

  it("pages a name query: limit, a truncated flag, and a cursor that runs out", async () => {
    const all = (await run("find_person", { query: "codefox.ai", limit: 50 })).json;
    expect(all.people.length).toBeGreaterThan(1);
    expect(all.truncated).toBeUndefined();
    expect(all.nextCursor).toBeUndefined();
    const first = (await run("find_person", { query: "codefox.ai", limit: 1 })).json;
    expect(first.people).toHaveLength(1);
    expect(first.truncated).toBe(true);
    const second = (await run("find_person", { query: "codefox.ai", limit: 1, cursor: first.nextCursor })).json;
    expect(second.people[0].email).not.toBe(first.people[0].email);
  });

  it("an unknown address says where else to look", async () => {
    const { res } = await run("find_person", { query: "nobody@nowhere.test" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/search_meetings/);
  });
});

// The annotation contract. Behavioural hints are advisory in the protocol, but
// a client uses them to decide what to confirm with the user before calling —
// and the spec's defaults punish omission (destructiveHint and openWorldHint
// both default to TRUE). An unannotated read is therefore advertised as a
// destructive world-touching call. This test is what stops tool #11 from
// shipping that way.
describe("annotation contract", () => {
  it.each(recallToolset.map((t) => [t.def.name, t.def] as const))(
    "%s declares a title and explicit hints",
    (_name, def) => {
      expect(def.title?.trim()).toBeTruthy();
      expect(typeof def.annotations?.readOnlyHint).toBe("boolean");
      expect(typeof def.annotations?.openWorldHint).toBe("boolean");
      // A writer must say whether it destroys anything; a reader cannot.
      if (def.annotations?.readOnlyHint === false) {
        expect(typeof def.annotations?.destructiveHint).toBe("boolean");
      } else {
        expect(def.annotations?.destructiveHint).toBeUndefined();
      }
    },
  );
});

// The confirm contract (MCP lifecycle parity). A destructive tool names the id
// the caller must repeat back, and that id is a real argument of the tool — a
// gate pointing at an argument nobody passes would demand confirm="" and so
// confirm nothing.
//
// Exempt: the three singleton settings writers. They have no id to repeat (the
// organization is implied by the grant), and what they overwrite is put back
// by calling them again with the old value (get_settings, get_glossary); the
// same reason the web settings page saves without a dialog.
const CONFIRM_EXEMPT = new Set(["set_workspace_branding", "set_notetaker", "set_glossary"]);

describe("confirm contract", () => {
  it.each(
    recallToolset
      .filter((t) => t.def.annotations?.destructiveHint === true)
      .map((t) => [t.def.name, t.def] as const),
  )("%s declares a confirm gate on one of its own arguments", (name, def) => {
    if (CONFIRM_EXEMPT.has(name)) {
      expect(def.confirm).toBeUndefined();
      return;
    }
    expect(def.confirm?.arg).toBeTruthy();
    const props = (def.inputSchema as { properties: Record<string, unknown>; required?: string[] })
      .properties;
    expect(Object.keys(props)).toContain(def.confirm!.arg);
    expect((def.inputSchema as { required?: string[] }).required).toContain(def.confirm!.arg);
  });

  it("no non-destructive tool declares one", () => {
    for (const t of recallToolset) {
      if (t.def.annotations?.destructiveHint !== true) expect(t.def.confirm).toBeUndefined();
    }
  });
});

describe("lifecycle tools", async () => {
  const { handleMcpMessage } = await import("./mcp-server");
  const { getDb, getMeeting, upsertCalendarConnection, getCalendarConnection } = await import("./db");
  const { createMeetingLink, getMeetingLink } = await import("./meeting-links");

  const hugo: McpAuthCtx = {
    ...ellis,
    userId: "usr_hugo",
    email: "hugo@codefox.ai",
    tokenId: "mct_2",
  };
  const visible = (id: string) => getMeeting(id, ellis.orgId, ellis.userId, ellis.email, ellis.role);

  /** Through the protocol core, so the confirm gate is in the path. */
  async function rpcCall(name: string, args: Record<string, unknown>, ctx: McpAuthCtx = ellis) {
    const audit = vi.fn();
    const res = (await handleMcpMessage(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
      ctx,
      recallToolset,
      { audit },
    )) as { result: { isError?: boolean; content: { text: string }[] } };
    return { result: res.result, audit };
  }

  async function expectConfirmRequired(name: string, args: Record<string, unknown>, value: string) {
    const { result, audit } = await rpcCall(name, args);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(
      `Confirmation required: call again with confirm set to "${value}".`,
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ tool: name, status: "failed", errorCode: "confirmation_required" }),
    );
  }

  describe("enhance_meeting confirm", () => {
    it("asks for the echo only when force would replace a summary", async () => {
      enqueueEnhanceMock.mockResolvedValue({
        id: "m_no_summary",
        enhancement: { state: "queued", updatedAt: "2026-08-12T10:00:00.000Z" },
      });
      const first = await rpcCall("enhance_meeting", { meeting_id: "m_no_summary" });
      expect(first.result.isError).toBeUndefined();
      expect(enqueueEnhanceMock).toHaveBeenCalledWith("m_no_summary");
      await expectConfirmRequired(
        "enhance_meeting",
        { meeting_id: "m_pipeline_sync", force: true },
        "m_pipeline_sync",
      );
    });
  });

  describe("set_meeting_archived", () => {
    it("archives and restores for the owner, with no confirm", async () => {
      await upsertMeeting(base("m_arch", {}));
      const on = await rpcCall("set_meeting_archived", { meeting_id: "m_arch", archived: true });
      expect(on.result.isError).toBeUndefined();
      expect((await visible("m_arch"))?.archivedAt).toBeTruthy();
      const { json } = await run("set_meeting_archived", { meeting_id: "m_arch", archived: false });
      expect(json.archived).toBe(false);
      expect((await visible("m_arch"))?.archivedAt).toBeFalsy();
    });

    it("refuses a non-owner member", async () => {
      await upsertMeeting(base("m_arch2", {}));
      const { res } = await run("set_meeting_archived", { meeting_id: "m_arch2", archived: true }, hugo);
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toMatch(/Only the owner of .* can archive/);
      expect(res.content[0].text).toMatch(/Retrying will not help/);
    });

    it("refuses a manager who is not the owner", async () => {
      await upsertMeeting(base("m_arch3", {}));
      const admin: McpAuthCtx = { ...hugo, role: "admin" };
      const { res } = await run("set_meeting_archived", { meeting_id: "m_arch3", archived: true }, admin);
      expect(res.isError).toBe(true);
      expect((await visible("m_arch3"))?.archivedAt).toBeFalsy();
    });
  });

  describe("delete_meeting", () => {
    it("requires confirm, then deletes", async () => {
      await upsertMeeting(base("m_del", {}));
      await expectConfirmRequired("delete_meeting", { meeting_id: "m_del" }, "m_del");
      expect(await visible("m_del")).not.toBeNull();
      const ok = await rpcCall("delete_meeting", { meeting_id: "m_del", confirm: "m_del" });
      expect(ok.result.isError).toBeUndefined();
      expect(await visible("m_del")).toBeNull();
    });

    it("tells the CRM bridge, with the meeting as it was read before deletion", async () => {
      crmMocks.notifyCrmDeleted.mockClear();
      await upsertMeeting(base("m_del_crm", { title: "Gone soon" }));
      expect((await run("delete_meeting", { meeting_id: "m_del_crm", confirm: "m_del_crm" })).res.isError)
        .toBeUndefined();
      expect(crmMocks.notifyCrmDeleted).toHaveBeenCalledTimes(1);
      expect(crmMocks.notifyCrmDeleted.mock.calls[0]![0]).toMatchObject({
        id: "m_del_crm",
        title: "Gone soon",
        visibility: "org",
      });
    });

    it("refuses a non-owner member and a live meeting", async () => {
      await upsertMeeting(base("m_del2", {}));
      expect((await run("delete_meeting", { meeting_id: "m_del2" }, hugo)).res.isError).toBe(true);
      expect(await visible("m_del2")).not.toBeNull();
      const admin: McpAuthCtx = { ...hugo, role: "admin" };
      expect((await run("delete_meeting", { meeting_id: "m_del2", confirm: "m_del2" }, admin)).res.isError).toBe(true);
      expect(await visible("m_del2")).not.toBeNull();
      await upsertMeeting(base("m_del_live", { status: "in_call", botId: "bot_live_del" }));
      const live = await run("delete_meeting", { meeting_id: "m_del_live" });
      expect(live.res.isError).toBe(true);
      expect(live.res.content[0].text).toMatch(/stop_meeting_bot/);
    });
  });

  describe("stop_meeting_bot", () => {
    it("requires confirm, then stops and settles the meeting", async () => {
      await upsertMeeting(base("m_stop", { status: "in_call", botId: "bot_stop" }));
      await expectConfirmRequired("stop_meeting_bot", { meeting_id: "m_stop" }, "m_stop");
      expect(stopBotMock).not.toHaveBeenCalled();
      const ok = await rpcCall("stop_meeting_bot", { meeting_id: "m_stop", confirm: "m_stop" });
      expect(ok.result.isError).toBeUndefined();
      expect(stopBotMock).toHaveBeenCalledWith("bot_stop", undefined);
      expect(JSON.parse(ok.result.content[0].text).status).toBe("failed");
    });

    it("refuses a meeting the caller cannot see", async () => {
      await upsertMeeting(
        base("m_stop_private", { status: "in_call", visibility: "private", botId: "bot_p" }),
      );
      const { res } = await run("stop_meeting_bot", { meeting_id: "m_stop_private" }, hugo);
      expect(res.isError).toBe(true);
    });
  });

  describe("revoke_meeting_link", () => {
    it("requires confirm, then revokes for the owner", async () => {
      await upsertMeeting(base("m_link", {}));
      await createMeetingLink("m_link", ellis.userId, null);
      await expectConfirmRequired("revoke_meeting_link", { meeting_id: "m_link" }, "m_link");
      expect(await getMeetingLink("m_link")).not.toBeNull();
      const ok = await rpcCall("revoke_meeting_link", { meeting_id: "m_link", confirm: "m_link" });
      expect(JSON.parse(ok.result.content[0].text).revoked).toBe(true);
      expect(await getMeetingLink("m_link")).toBeNull();
    });

    it("refuses anyone but the owner, managers included", async () => {
      await upsertMeeting(base("m_link2", {}));
      await createMeetingLink("m_link2", ellis.userId, null);
      const admin: McpAuthCtx = { ...hugo, role: "admin" };
      expect((await run("revoke_meeting_link", { meeting_id: "m_link2" }, admin)).res.isError).toBe(true);
      expect(await getMeetingLink("m_link2")).not.toBeNull();
    });
  });

  describe("disconnect_calendar", () => {
    // Calendar tokens are encrypted at rest; the store refuses without a key.
    const previousSecret = process.env.AUTH_SECRET;
    beforeAll(async () => {
      process.env.AUTH_SECRET = "test-secret-for-at-rest-encryption";
      // calendar_connections references users and organizations.
      const db = getDb()!;
      await db`
        insert into organizations (id, domain, name) values (${ellis.orgId}, 'codefox.ai', 'Codefox')
        on conflict do nothing`;
      await db`
        insert into users (id, email, org_id, role) values
          (${ellis.userId}, ${ellis.email}, ${ellis.orgId}, 'member'),
          (${hugo.userId}, ${hugo.email}, ${hugo.orgId}, 'member')
        on conflict do nothing`;
    });
    afterAll(() => {
      if (previousSecret === undefined) delete process.env.AUTH_SECRET;
      else process.env.AUTH_SECRET = previousSecret;
    });
    const conn = (userId: string) => ({
      userId,
      orgId: ellis.orgId,
      provider: "google" as const,
      googleEmail: "ellis@codefox.ai",
      refreshToken: "rt",
      accessToken: null,
      tokenExpiry: null,
      autoJoin: true,
    });

    it("requires confirm, then disconnects the caller's own calendar", async () => {
      await upsertCalendarConnection(conn(ellis.userId));
      await expectConfirmRequired("disconnect_calendar", { provider: "google" }, "google");
      expect(await getCalendarConnection(ellis.userId)).not.toBeNull();
      const ok = await rpcCall("disconnect_calendar", { provider: "google", confirm: "google" });
      expect(ok.result.isError).toBeUndefined();
      expect(await getCalendarConnection(ellis.userId)).toBeNull();
    });

    it("refuses a provider that is not the connected one", async () => {
      await upsertCalendarConnection(conn(hugo.userId));
      const { res } = await run("disconnect_calendar", { provider: "microsoft" }, hugo);
      expect(res.isError).toBe(true);
      expect(await getCalendarConnection(hugo.userId)).not.toBeNull();
    });
  });

  const def = (name: string) => recallToolset.find((t) => t.def.name === name)!.def;
  const errText = (res: { isError?: boolean; content: { text: string }[] }) => {
    expect(res.isError).toBe(true);
    return res.content[0].text;
  };

  describe("dispatch_meeting_bot", () => {
    beforeEach(() => createBotMock.mockClear());

    it("is open-world and creates a meeting the caller owns, then points at get_meeting", async () => {
      expect(def("dispatch_meeting_bot").annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      });
      const { json } = await run("dispatch_meeting_bot", {
        url: "abc-defg-hij",
        title: "Pricing review",
        visibility: "private",
      });
      expect(createBotMock).toHaveBeenCalledWith(
        "https://meet.google.com/abc-defg-hij",
        expect.objectContaining({ meetingId: json.meetingId, meetingTitle: "Pricing review" }),
      );
      expect(json.status).toBe("scheduled");
      expect(json.visibility).toBe("private");
      expect(json.message).toMatch(/get_meeting/);
      expect(json.message).toMatch(/retry_meeting_bot/);
      const stored = await visible(json.meetingId);
      expect(stored?.createdBy).toBe(ellis.userId);
      expect(stored?.botId).toMatch(/^bot_dispatched_/);
    });

    it("refuses a link it cannot read, says what it takes, and sends nothing", async () => {
      const text = errText((await run("dispatch_meeting_bot", { url: "not a link" })).res);
      expect(text).toMatch(/Google Meet, Zoom or Teams/);
      expect(text).toMatch(/Nothing was dispatched/);
      expect(createBotMock).not.toHaveBeenCalled();
      expect(errText((await run("dispatch_meeting_bot", {})).res)).toMatch(/url is required/);
    });

    it("lists the visibility levels when given one it does not know", async () => {
      const text = errText(
        (await run("dispatch_meeting_bot", { url: "abc-defg-hij", visibility: "everyone" })).res,
      );
      expect(text).toMatch(/org, admins, private/);
      expect(createBotMock).not.toHaveBeenCalled();
    });

    it("on a full fleet says nothing was created, so calling again later is safe", async () => {
      const { BotCapacityError } = await import("./bot");
      createBotMock.mockRejectedValueOnce(new BotCapacityError());
      // Its own link: "Pricing review" above left a bot knocking on abc-defg-hij.
      const text = errText((await run("dispatch_meeting_bot", { url: "cap-acit-yyy" })).res);
      expect(text).toMatch(/no meeting was created/);
      expect(text).toMatch(/get_fleet_health/);
    });

    it("refuses a second bot on a link whose bot is still knocking", async () => {
      // lib/knock-guard.ts: a second bot sent this way added to
      // the knocks Meet was already refusing.
      await run("dispatch_meeting_bot", { url: "kno-ckkn-ock", title: "First knock" });
      createBotMock.mockClear();
      const text = errText((await run("dispatch_meeting_bot", { url: "kno-ckkn-ock" })).res);
      expect(text).toMatch(/already on its way into this call \("First knock"\)/);
      expect(text).toMatch(/Do not retry/);
      expect(createBotMock).not.toHaveBeenCalled();
    });
  });

  describe("retry_meeting_bot", () => {
    beforeEach(() => {
      createBotMock.mockClear();
      stopBotMock.mockClear();
    });

    it("stops the old bot, sends a fresh one, and keeps the meeting", async () => {
      expect(def("retry_meeting_bot").annotations?.openWorldHint).toBe(true);
      await upsertMeeting(
        base("m_retry", {
          status: "failed",
          botId: "bot_old",
          startedAt: new Date().toISOString(),
          durationSec: 0,
          // Its own link: dispatch tests above leave bots knocking on the default.
          meetingUrl: "https://meet.google.com/ret-ryre-try",
        }),
      );
      const { json, res } = await run("retry_meeting_bot", { meeting_id: "m_retry" }, hugo);
      expect(res.isError, res.content[0].text).toBeUndefined();
      expect(stopBotMock).toHaveBeenCalledWith("bot_old", undefined);
      expect(createBotMock).toHaveBeenCalledTimes(1);
      expect(json.status).toBe("scheduled");
      expect(json.replacedPreviousBot).toBe(true);
      expect(json.message).toMatch(/get_meeting/);
      expect((await visible("m_retry"))?.botId).toMatch(/^bot_dispatched_/);
    });

    it("refuses a call that ended hours ago and names the way out", async () => {
      await upsertMeeting(base("m_retry_old", { status: "done", startedAt: "2026-07-01T09:00:00.000Z" }));
      const text = errText((await run("retry_meeting_bot", { meeting_id: "m_retry_old" })).res);
      expect(text).toMatch(/dispatch_meeting_bot/);
      expect(createBotMock).not.toHaveBeenCalled();
    });

    it("refuses a meeting the caller cannot see, naming where ids come from", async () => {
      const text = errText((await run("retry_meeting_bot", { meeting_id: "m_other_org" })).res);
      expect(text).toMatch(/list_meetings or search_meetings/);
      expect(createBotMock).not.toHaveBeenCalled();
    });
  });

  describe("create_meeting_link", () => {
    it("creates the link for the owner, then hands the same one back", async () => {
      await upsertMeeting(base("m_newlink", {}));
      const first = (await rpcCall("create_meeting_link", { meeting_id: "m_newlink" })).result;
      expect(first.isError).toBeUndefined();
      const a = JSON.parse(first.content[0].text);
      expect(a.created).toBe(true);
      expect(a.url).toMatch(/\/s\/[A-Za-z0-9_-]+$/);
      const b = (await run("create_meeting_link", { meeting_id: "m_newlink" })).json;
      expect(b.created).toBe(false);
      expect(b.url).toBe(a.url);
      expect(b.message).toMatch(/rotate=true/);
    });

    it("asks for confirm only when rotating, then replaces the URL", async () => {
      await upsertMeeting(base("m_rotlink", {}));
      const original = (await run("create_meeting_link", { meeting_id: "m_rotlink" })).json.url;
      await expectConfirmRequired("create_meeting_link", { meeting_id: "m_rotlink", rotate: true }, "m_rotlink");
      const rotated = await rpcCall("create_meeting_link", {
        meeting_id: "m_rotlink",
        rotate: true,
        confirm: "m_rotlink",
      });
      const json = JSON.parse(rotated.result.content[0].text);
      expect(json.rotated).toBe(true);
      expect(json.url).not.toBe(original);
      expect(`${json.url}`.endsWith((await getMeetingLink("m_rotlink"))!.token)).toBe(true);
    });

    it("refuses anyone but the owner, managers included, and says retrying will not help", async () => {
      await upsertMeeting(base("m_link3", {}));
      const admin: McpAuthCtx = { ...hugo, role: "admin" };
      const text = errText((await run("create_meeting_link", { meeting_id: "m_link3" }, admin)).res);
      expect(text).toMatch(/Only the owner/);
      expect(text).toMatch(/Retrying will not help/);
      expect(await getMeetingLink("m_link3")).toBeNull();
    });

    it("refuses an expiry in the past with the accepted format", async () => {
      await upsertMeeting(base("m_link4", {}));
      const text = errText(
        (await run("create_meeting_link", { meeting_id: "m_link4", expires_at: "2001-01-01" })).res,
      );
      expect(text).toMatch(/ISO 8601/);
      expect(await getMeetingLink("m_link4")).toBeNull();
    });
  });

  describe("email_meeting_notes", () => {
    beforeEach(() => {
      emailMocks.configured = true;
      emailMocks.send.mockClear();
    });

    it("is kept by name but refuses every call and sends nothing, to anyone", async () => {
      expect(def("email_meeting_notes").confirm).toEqual({ arg: "meeting_id" });
      for (const recipients of [["ellis@codefox.ai"], ["stranger@example.com"]]) {
        const res = await rpcCall("email_meeting_notes", {
          meeting_id: "m_pipeline_sync",
          recipients,
          include: ["summary", "notes", "transcript"],
          confirm: "m_pipeline_sync",
        });
        expect(res.result.isError).toBe(true);
        expect(res.result.content[0].text).toMatch(/never sent by email/);
        expect(res.result.content[0].text).toMatch(/Nothing was sent/);
      }
      expect(emailMocks.send).not.toHaveBeenCalled();
    });
  });

  describe("update_meeting", () => {
    beforeEach(() => {
      emailMocks.configured = true;
      emailMocks.send.mockClear();
    });

    it("lets the owner rename, re-level and re-share, and tells only the newly shared", async () => {
      expect(def("update_meeting").annotations).toMatchObject({ idempotentHint: true, destructiveHint: false });
      await upsertMeeting(base("m_upd", { sharedWith: ["old@partner.com"] }));
      const { json } = await run("update_meeting", {
        meeting_id: "m_upd",
        title: "  Renamed sync ",
        visibility: "private",
        shared_with: ["old@partner.com", "New@Partner.com", "not-an-address"],
      });
      expect(json.saved).toEqual(["title", "visibility", "shared_with"]);
      expect(json.sharedWith).toEqual(["old@partner.com", "new@partner.com"]);
      expect(json.newlyShared).toEqual(["new@partner.com"]);
      expect(json.droppedFromSharedWith.entries).toEqual(["not-an-address"]);
      const stored = await visible("m_upd");
      expect(stored).toMatchObject({ title: "Renamed sync", visibility: "private", visibilitySource: "user" });
      await vi.waitFor(() => expect(emailMocks.send).toHaveBeenCalledTimes(1));
      expect((emailMocks.send.mock.calls[0]![0] as { recipients: string[] }).recipients).toEqual([
        "new@partner.com",
      ]);
    });

    it("saves the meeting page's other fields through the PATCH route's own rules", async () => {
      await upsertMeeting(base("m_upd_page", { rawNotes: "old" }));
      // The owner's notes are a person's to type: no tool puts the agent's words into them.
      const props = (def("update_meeting").inputSchema as { properties: Record<string, unknown> }).properties;
      expect(props).not.toHaveProperty("notes");
      const { json } = await run("update_meeting", {
        meeting_id: "m_upd_page",
        speaker_names: { "Speaker 1": "Hugo Salter" },
        dismiss_share_nudge: true,
      });
      expect(json.saved).toEqual(["speaker_names", "dismiss_share_nudge"]);
      expect(json.speakerNames).toEqual({ "Speaker 1": "Hugo Salter" });
      const stored = await visible("m_upd_page");
      expect(stored).toMatchObject({ rawNotes: "old", speakerNames: { "Speaker 1": "Hugo Salter" } });
      expect(stored?.shareNudgeDismissedAt).toBeTruthy();
      // A notes argument, if a client sends one anyway, changes nothing.
      expect(errText((await run("update_meeting", { meeting_id: "m_upd_page", notes: "agent words" })).res)).toMatch(
        /Nothing to update/,
      );
      // The route's own gates: auto-join is the owner's, and only while upcoming.
      const theirs = errText((await run("update_meeting", { meeting_id: "m_upd_page", auto_join: "join" }, hugo)).res);
      expect(theirs).toMatch(/Only the owner/);
      expect(theirs).toMatch(/HTTP 403/);
      const join = errText((await run("update_meeting", { meeting_id: "m_upd_page", auto_join: "skip" })).res);
      expect(join).toMatch(/only be overridden while the meeting is upcoming/);
      expect(errText((await run("update_meeting", { meeting_id: "m_upd_page", auto_join: "maybe" })).res)).toMatch(
        /auto_join must be/,
      );
      expect((await visible("m_upd_page"))?.rawNotes).toBe("old");
    });

    it("lets only the owner rename it or move who can see it", async () => {
      await upsertMeeting(base("m_upd2", {}));
      const rename = errText((await run("update_meeting", { meeting_id: "m_upd2", title: "Theirs now" }, hugo)).res);
      expect(rename).toMatch(/Only the owner/);
      expect((await visible("m_upd2"))?.title).toBe("Meeting m_upd2");
      const vis = errText((await run("update_meeting", { meeting_id: "m_upd2", visibility: "private" }, hugo)).res);
      expect(vis).toMatch(/Only the owner/);
      const share = errText(
        (await run("update_meeting", { meeting_id: "m_upd2", shared_with: ["x@y.co"] }, hugo)).res,
      );
      expect(share).toMatch(/Only the owner/);
      expect((await visible("m_upd2"))?.visibility).toBe("org");
    });

    it("hands the CRM bridge the meeting before and after, whatever moved", async () => {
      crmMocks.notifyCrmUpdated.mockClear();
      await upsertMeeting(base("m_upd_crm", {}));
      await run("update_meeting", { meeting_id: "m_upd_crm", title: "Renamed" });
      await run("update_meeting", { meeting_id: "m_upd_crm", visibility: "private" });
      expect(crmMocks.notifyCrmUpdated).toHaveBeenCalledTimes(2);
      const [rename, move] = crmMocks.notifyCrmUpdated.mock.calls;
      expect(rename![0]).toMatchObject({ id: "m_upd_crm", title: "Meeting m_upd_crm" });
      expect(rename![1]).toMatchObject({ id: "m_upd_crm", title: "Renamed" });
      expect(move![0]).toMatchObject({ title: "Renamed", visibility: "org" });
      expect(move![1]).toMatchObject({ title: "Renamed", visibility: "private" });
    });

    it("names the accepted values and the fields it takes", async () => {
      await upsertMeeting(base("m_upd3", {}));
      expect(errText((await run("update_meeting", { meeting_id: "m_upd3" })).res)).toMatch(
        /title, visibility, shared_with/,
      );
      expect(errText((await run("update_meeting", { meeting_id: "m_upd3", visibility: "public" })).res)).toMatch(
        /org, admins, private/,
      );
      expect(errText((await run("update_meeting", { meeting_id: "m_upd3", shared_with: "a@b.co" })).res)).toMatch(
        /get_meeting → sharedWith/,
      );
    });
  });

  describe("set_action_item_done", () => {
    it("ticks an item named by the index get_action_items gives, echoing its text", async () => {
      await upsertMeeting(
        base("m_ticks", {
          summary: {
            tldr: "Ticks.",
            decisions: [],
            actionItems: [
              { id: "t1", text: "First thing", owner: "Ellis", done: false },
              { id: "t2", text: "Second thing", owner: "Ellis", done: false },
            ],
            topics: [],
          },
        }),
      );
      const listed = (await run("get_action_items", { assignee: "ellis" })).json.items.find(
        (i: { meetingId: string; text: string }) => i.meetingId === "m_ticks" && i.text === "Second thing",
      );
      expect(listed).toMatchObject({ index: 1, itemId: "t2" });

      const { json } = await run("set_action_item_done", { meeting_id: "m_ticks", index: listed.index, done: true }, hugo);
      expect(json).toMatchObject({ index: 1, text: "Second thing", done: true, changed: true });
      const stored = await visible("m_ticks");
      expect(stored?.summary?.actionItems.map((a) => a.done)).toEqual([false, true]);

      // Idempotent: the same call again changes nothing and says so.
      expect((await run("set_action_item_done", { meeting_id: "m_ticks", index: 1, done: true })).json.changed).toBe(false);
      // get_meeting carries the same index.
      const meeting = (await run("get_meeting", { meeting_id: "m_ticks" })).json;
      expect(meeting.summary.actionItems[1]).toMatchObject({ index: 1, id: "t2" });
    });

    it("ticks the item it was given after a re-run of Enhance moved it, and hides the tombstones", async () => {
      const { assignActionItemIds, mergeSummary, withRemovedActionItem } = await import("./action-items");
      const recap = (...texts: string[]) => ({
        tldr: "Ticks.",
        decisions: [],
        actionItems: assignActionItemIds(texts.map((text) => ({ text }))),
        topics: [],
      });
      const first = recap("Book legal", "Send the SOW");
      await upsertMeeting(base("m_rerun", { summary: first }));
      const listed = (await run("get_action_items", {})).json.items.find(
        (i: { meetingId: string; text: string }) => i.meetingId === "m_rerun" && i.text === "Send the SOW",
      );
      expect(listed.index).toBe(1);

      // Enhance runs again between the read and the tick: the items come back
      // in a new order, and the owner had removed one, so index 1 is now
      // another item.
      const removed = withRemovedActionItem(first, first.actionItems[0]);
      await upsertMeeting(base("m_rerun", { summary: mergeSummary(removed, recap("send the SOW", "Chase the invoice", "Book legal")) }));

      const { json } = await run("set_action_item_done", {
        meeting_id: "m_rerun",
        index: listed.index,
        item_id: listed.itemId,
        done: true,
      });
      expect(json).toMatchObject({ index: 0, itemId: listed.itemId, text: "send the SOW", changed: true });
      const meeting = (await run("get_meeting", { meeting_id: "m_rerun" })).json;
      expect(meeting.summary.actionItems.map((a: { text: string; done: boolean }) => [a.text, a.done])).toEqual([
        ["send the SOW", true],
        ["Chase the invoice", false],
      ]);
      expect(meeting.summary).not.toHaveProperty("removedActionItemIds");
    });

    it("gives the valid index range, and points at enhance_meeting when there is no summary", async () => {
      await upsertMeeting(
        base("m_ticks2", {
          summary: { tldr: "", decisions: [], actionItems: [{ id: "x", text: "Only", done: false }], topics: [] },
        }),
      );
      expect(errText((await run("set_action_item_done", { meeting_id: "m_ticks2", index: 4, done: true })).res))
        .toMatch(/from 0 to 0/);
      expect(errText((await run("set_action_item_done", { meeting_id: "m_no_summary", index: 0, done: true })).res))
        .toMatch(/enhance_meeting/);
    });
  });

  describe("failure texts that used to stop at the failure", () => {
    it("a calendar read that fails is a retryable error, never 'no calendar'", async () => {
      calendarFault.fail = true;
      try {
        const text = errText((await run("disconnect_calendar", { provider: "google" })).res);
        expect(text).toMatch(/safe to retry/);
        expect(text).not.toMatch(/No calendar is connected/);
      } finally {
        calendarFault.fail = false;
      }
    });

    it("a missing reminder names list_reminders", async () => {
      expect(errText((await run("cancel_reminder", { reminder_id: "rem_nope" })).res)).toMatch(/list_reminders/);
    });
  });
});

describe("download_recording", () => {
  // The bot-service is replaced by a fetch stub; what matters is whether the
  // tool reads the file at all, and what it hands back.
  const fetchMock = vi.fn(
    async (_url: string) =>
      new Response(new Uint8Array([1, 2, 3, 4]), { headers: { "content-length": "4", "content-type": "video/mp4" } })
  );
  const recording = (id: string, sizeBytes: number) => ({
    id,
    startedAt: "2026-07-28T09:00:05.000Z",
    durationSec: 600,
    sizeBytes,
  });
  const errText = (res: { isError?: boolean; content: { text: string }[] }) => {
    expect(res.isError).toBe(true);
    return res.content[0].text;
  };

  beforeAll(async () => {
    await upsertMeeting(
      base("m_rec_small", {
        botId: "bot_rec_small",
        botOrigin: "http://bot.test",
        recordings: [recording("seg1", 4), recording("seg2", 4)],
      })
    );
    await upsertMeeting(
      base("m_rec_big", {
        botId: "bot_rec_big",
        botOrigin: "http://bot.test",
        recordings: [recording("seg1", 500 * 1024 * 1024)],
      })
    );
    await upsertMeeting(
      base("m_rec_private_other", {
        visibility: "private",
        createdBy: "usr_other",
        botId: "bot_rec_private",
        botOrigin: "http://bot.test",
        recordings: [recording("seg1", 4)],
      })
    );
  });
  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterAll(() => vi.unstubAllGlobals());

  it("attaches a small recording inline, read from the bot that holds it", async () => {
    // callTool, not run: a file result's text is a summary line plus a note, not one JSON value.
    const res = await callTool(ellis, "download_recording", { meeting_id: "m_rec_small", recording_id: "seg2" });
    expect(res.isError).toBeFalsy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("http://bot.test/recordings/bot_rec_small-seg2");
    expect(res.structuredContent).toMatchObject({
      meetingId: "m_rec_small",
      recordingId: "seg2",
      mimeType: "video/mp4",
      bytes: 4,
      inline: true,
    });
    expect(String(res.structuredContent?.url)).toMatch(/\/api\/meetings\/m_rec_small\/recording\?rec=seg2$/);
    expect(res.attachments?.[0].resource).toMatchObject({
      mimeType: "video/mp4",
      blob: Buffer.from([1, 2, 3, 4]).toString("base64"),
    });
  });

  it("answers a recording over 10 MB with the link only, never reading the file", async () => {
    const res = await callTool(ellis, "download_recording", { meeting_id: "m_rec_big" });
    expect(res.isError).toBeFalsy();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.attachments).toBeUndefined();
    expect(res.structuredContent).toMatchObject({ recordingId: "seg1", bytes: 500 * 1024 * 1024, inline: false });
    expect(String(res.structuredContent?.url)).toMatch(/\/api\/meetings\/m_rec_big\/recording\?rec=seg1$/);
    expect(res.content[0].text).toMatch(/not attached/);
  });

  it("trusts the bot's Content-Length over a stored size that undersold the file", async () => {
    const big = 20 * 1024 * 1024;
    fetchMock.mockImplementationOnce(
      async () => new Response(new Uint8Array([0]), { headers: { "content-length": String(big) } })
    );
    const res = await callTool(ellis, "download_recording", { meeting_id: "m_rec_small" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.attachments).toBeUndefined();
    expect(res.structuredContent).toMatchObject({ recordingId: "seg1", bytes: big, inline: false });
  });

  it("refuses a meeting the caller cannot see, like the other meeting tools", async () => {
    for (const meeting_id of ["m_rec_private_other", "m_other_org"]) {
      const { res } = await run("download_recording", { meeting_id });
      expect(res.isError).toBe(true);
      expect(errText(res)).toMatch(/not found \(or not visible to you\)/i);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("names the recordings there are when the id is wrong, and says when there are none", async () => {
    expect(errText((await run("download_recording", { meeting_id: "m_rec_small", recording_id: "nope" })).res)).toMatch(
      /seg1, seg2/
    );
    expect(errText((await run("download_recording", { meeting_id: "m_private_mine" })).res)).toMatch(
      /no screen recording/
    );
  });
});

// What a connected client may have cached from tools/list: every tool name and
// the parameters it may send. Rules and re-recording: packages/shared/src/mcp/contract.ts.
describe("MCP tool contract", () => {
  it("ships nothing an already-connected client would trip over", () => {
    const file = fileURLToPath(new URL("./mcp-contract.json", import.meta.url));
    const check = checkContractFile(file, recallToolset.map((t) => t.def), process.env.UPDATE_MCP_CONTRACT === "1");
    expect(check.breaks).toEqual([]);
    expect(check.gaps, RECORD_HINT).toEqual([]);
  });
});
