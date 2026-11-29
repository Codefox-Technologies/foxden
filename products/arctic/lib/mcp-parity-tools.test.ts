import { beforeEach, describe, expect, it, vi } from "vitest";
import { UNTRUSTED_CONTENT_NOTE } from "@codefox/shared/mcp/tool-kit.ts";
import type { McpAuthCtx } from "./mcp-suite-token";
import type { McpToolResult, McpToolset } from "./mcp-server";

vi.mock("server-only", () => ({}));

/**
 * The tools that close the parity gaps (mcp-parity.json): each runs the route's
 * own code (lib/*-handlers.ts, lib/bot-connect.ts, the Sidecar features' route
 * modules). Those have their own tests through the routes; here only what the
 * tool adds matters: the request it builds from its arguments, the session it
 * passes, and how the route's answer comes back to the agent.
 */

const json = (body: unknown, status = 200) => Response.json(body, { status });

const handlers = vi.hoisted(() => ({
  bookingOverviewRoute: vi.fn(),
  createBookingTypeRoute: vi.fn(),
  updateBookingTypeRoute: vi.fn(),
  deleteBookingTypeRoute: vi.fn(),
  cancelBookingRoute: vi.fn(),
  calendarEventsRoute: vi.fn(),
  connectIcsRoute: vi.fn(),
  syncCalendarNowRoute: vi.fn(),
  importPhotosRoute: vi.fn(),
  askMeetingRoute: vi.fn(),
  recordingControlRoute: vi.fn(),
  redactMeetingRoute: vi.fn(),
  getCorrectionsRoute: vi.fn(),
  undoCorrectionRoute: vi.fn(),
  patchOrganizationRoute: vi.fn(),
  setRecapEmailRoute: vi.fn(),
  setGlossaryRoute: vi.fn(),
  failuresRoute: vi.fn(),
  updatesStatusRoute: vi.fn(),
  applyUpdateRoute: vi.fn(),
  autoUpdateRoute: vi.fn(),
  connectStatusRoute: vi.fn(),
  connectActionRoute: vi.fn(),
}));
vi.mock("./booking-handlers", () => handlers);
vi.mock("./calendar-handlers", () => handlers);
vi.mock("./meeting-handlers", () => handlers);
vi.mock("./settings-handlers", () => handlers);
vi.mock("./bot-connect", () => handlers);

const providers = vi.hoisted(() => ({ configured: true }));
vi.mock("./calendar-provider", () => ({ providerConfigured: () => providers.configured }));

const feed = vi.hoisted(() => ({
  feedOf: vi.fn(async () => ({ unread: 1, data: [{ id: "n1", title: "Weekly sync" }] })),
  markRead: vi.fn(async () => 2),
  clearFeed: vi.fn(async () => 3),
  preferencesOf: vi.fn(async () => ({ topics: [{ id: "notes_ready", inbox: true }], digest: null })),
  applyPreferences: vi.fn(async () => {}),
}));
vi.mock("./notifications", () => feed);

const features = vi.hoisted(() => ({ sidecar: false, assist: false, brand: false }));
vi.mock("../features/sidecar/config", () => ({ isSidecarEnabled: () => features.sidecar }));
vi.mock("../features/sidecar/agent-assist/config", () => ({ isAgentAssistEnabled: () => features.assist }));
vi.mock("../features/sidecar/brand-moment/config", () => ({ isBrandMomentEnabled: () => features.brand }));
const assist = vi.hoisted(() => ({ postAgentAssistRoute: vi.fn(), getAgentAssistRoute: vi.fn() }));
vi.mock("../features/sidecar/agent-assist/server", () => assist);

const relay = vi.hoisted(() => ({ bugReportResponse: vi.fn() }));
vi.mock("@codefox/shared/contracts/bug-report", () => relay);
vi.mock("./bug-report", () => ({ bugReportDestination: () => ({ origin: "https://pulse.test", secret: "s" }) }));

const { bookingToolset } = await import("./mcp-booking");
const { calendarToolset } = await import("./mcp-calendar");
const { meetingActionsToolset } = await import("./mcp-meeting-actions");
const { workspaceToolset } = await import("./mcp-workspace");
const all: McpToolset = [...bookingToolset, ...calendarToolset, ...meetingActionsToolset, ...workspaceToolset];

const ellis: McpAuthCtx = {
  userId: "usr_ellis",
  orgId: "org_codefox_ai",
  email: "ellis@codefox.ai",
  role: "member",
  clientName: "Claude",
  tokenId: "mct_1",
};

async function call(name: string, args: Record<string, unknown> = {}): Promise<McpToolResult> {
  const tool = all.find((t) => t.def.name === name);
  if (!tool) throw new Error(`no such tool: ${name}`);
  return tool.handler(ellis, args);
}
const text = (r: McpToolResult) => r.content.map((c) => ("text" in c ? c.text : "")).join("\n");
const bodyOf = async (req: unknown) => (req as Request).json();

beforeEach(() => {
  for (const fn of Object.values(handlers)) fn.mockReset();
  for (const fn of Object.values(assist)) fn.mockReset();
  relay.bugReportResponse.mockReset();
  features.sidecar = features.assist = features.brand = false;
  providers.configured = true;
});

describe("the route's answer, as the agent reads it", () => {
  it("passes the caller's own session and returns the route's JSON", async () => {
    handlers.bookingOverviewRoute.mockResolvedValue(json({ available: true, types: [] }));
    const r = await call("list_booking_links");
    expect(handlers.bookingOverviewRoute).toHaveBeenCalledWith({
      userId: "usr_ellis",
      orgId: "org_codefox_ai",
      role: "member",
      email: "ellis@codefox.ai",
    });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(r.content[0]!.type === "text" ? r.content[0]!.text : "")).toEqual({ available: true, types: [] });
    // Guests' names and notes are someone else's words.
    expect(text(r)).toContain(UNTRUSTED_CONTENT_NOTE);
  });

  it("turns a refusal into the route's sentence, its status and the next step", async () => {
    handlers.updatesStatusRoute.mockResolvedValue(json({ error: "Managers only" }, 403));
    const r = await call("get_updates_status");
    expect(r.isError).toBe(true);
    expect(text(r)).toBe("Managers only. (HTTP 403.) Retrying will not help.");
  });
});

describe("booking links", () => {
  it("sends the link's settings as the route's body", async () => {
    handlers.createBookingTypeRoute.mockResolvedValue(json({ id: "bt_1", url: "https://arctic.test/b/ellis-intro" }, 201));
    await call("create_booking_link", { title: "Intro", duration_min: 45, time_zone: "Europe/London", crm_lead: true });
    const [session, req] = handlers.createBookingTypeRoute.mock.calls[0]!;
    expect(session.userId).toBe("usr_ellis");
    expect(await bodyOf(req)).toEqual({ title: "Intro", durationMin: 45, timeZone: "Europe/London", crmLead: true });
  });

  it("asks for what is missing before reaching the route", async () => {
    expect(text(await call("create_booking_link", {}))).toMatch(/title is required/);
    expect(text(await call("update_booking_link", { booking_link_id: "bt_1" }))).toMatch(/Nothing to change/);
    expect(text(await call("cancel_booking", {}))).toMatch(/booking_id is required/);
    expect(handlers.createBookingTypeRoute).not.toHaveBeenCalled();
    expect(handlers.updateBookingTypeRoute).not.toHaveBeenCalled();
  });

  it("deletes and cancels by id", async () => {
    handlers.deleteBookingTypeRoute.mockResolvedValue(json({ ok: true }));
    handlers.cancelBookingRoute.mockResolvedValue(json({ ok: true, calendarUpdated: true }));
    await call("delete_booking_link", { booking_link_id: "bt_9" });
    await call("cancel_booking", { booking_id: "bk_3" });
    expect(handlers.deleteBookingTypeRoute.mock.calls[0]![1]).toBe("bt_9");
    expect(handlers.cancelBookingRoute.mock.calls[0]![1]).toBe("bk_3");
  });
});

describe("calendar", () => {
  it("answers Google or Microsoft with the address that starts the consent screen", async () => {
    const r = JSON.parse(text(await call("connect_calendar", { provider: "microsoft", purpose: "booking" })));
    expect(r.url).toMatch(/\/api\/calendar\/connect\?provider=microsoft&extras=booking$/);
    providers.configured = false;
    expect(text(await call("connect_calendar", { provider: "google" }))).toMatch(/not configured/);
  });

  it("never takes a private iCal address: it sends the person to paste it themselves", async () => {
    const r = JSON.parse(text(await call("connect_calendar", { provider: "ics", ics_url: "https://cal.test/private.ics" })));
    expect(r.url).toMatch(/\/settings\/calendar$/);
    expect(JSON.stringify(r)).not.toContain("private.ics");
  });

  it("reads events for the window it is given", async () => {
    expect(text(await call("list_calendar_events", { from: "2026-12-01" }))).toMatch(/from and to are required/);
    handlers.calendarEventsRoute.mockResolvedValue(json({ events: [], connected: true }));
    const r = await call("list_calendar_events", { from: "2026-12-01", to: "2026-12-08" });
    const url = new URL((handlers.calendarEventsRoute.mock.calls[0]![1] as Request).url);
    expect(url.searchParams.get("from")).toBe("2026-12-01");
    expect(url.searchParams.get("to")).toBe("2026-12-08");
    expect(text(r)).toContain(UNTRUSTED_CONTENT_NOTE);
  });
});

describe("meeting page buttons", () => {
  it("returns the Ask box's answer as words from the room", async () => {
    handlers.askMeetingRoute.mockResolvedValue(new Response("They chose the canary.", { headers: { "content-type": "text/plain" } }));
    const r = await call("ask_meeting", { meeting_id: "m_1", question: "What did they choose?" });
    expect(JSON.parse(r.content[0]!.type === "text" ? r.content[0]!.text : "")).toEqual({
      meetingId: "m_1",
      answer: "They chose the canary.",
    });
    expect(text(r)).toContain(UNTRUSTED_CONTENT_NOTE);
    expect(await bodyOf(handlers.askMeetingRoute.mock.calls[0]![1])).toMatchObject({ question: "What did they choose?" });
  });

  it("names the part to remove in the route's own shape", async () => {
    handlers.redactMeetingRoute.mockResolvedValue(json({ meeting: {} }));
    await call("remove_meeting_part", { meeting_id: "m_1", target: "transcript", segment_ids: ["s1", "s2"] });
    await call("remove_meeting_part", { meeting_id: "m_1", target: "summary", field: "actionItems", item_id: "a1" });
    expect(await bodyOf(handlers.redactMeetingRoute.mock.calls[0]![1])).toEqual({ target: "transcript", segIds: ["s1", "s2"] });
    expect(await bodyOf(handlers.redactMeetingRoute.mock.calls[1]![1])).toEqual({ target: "summary", field: "actionItems", id: "a1" });
    handlers.redactMeetingRoute.mockResolvedValue(json({ error: "Bad request" }, 400));
    expect(text(await call("remove_meeting_part", { meeting_id: "m_1", target: "notes" }))).toMatch(/Name the part to remove/);
  });

  it("starts and stops the recorder", async () => {
    expect(text(await call("set_meeting_recording", { meeting_id: "m_1", recording: "pause" }))).toMatch(/start" or "stop/);
    handlers.recordingControlRoute.mockResolvedValue(json({ ok: true, state: "recording" }));
    await call("set_meeting_recording", { meeting_id: "m_1", recording: "start" });
    expect(await bodyOf(handlers.recordingControlRoute.mock.calls[0]![1])).toEqual({ recording: "start" });
  });

  it("says a Sidecar feature is not on this install rather than loading it", async () => {
    for (const name of ["get_sidecar", "operate_sidecar", "get_agent_assist", "operate_agent_assist", "get_brand_moment"]) {
      expect(text(await call(name, { meeting_id: "m_1", type: "start", action: "present" }))).toMatch(/not part of this install/);
    }
  });

  it("drives Agent Assist with exactly the keys its closed parser takes, as the caller", async () => {
    features.assist = true;
    assist.postAgentAssistRoute.mockResolvedValue(json({ state: { armed: true } }));
    await call("operate_agent_assist", { meeting_id: "m_1", type: "card", card_id: "c1", card_action: "useful", call_type: "other" });
    const [req, ctx, caller] = assist.postAgentAssistRoute.mock.calls[0]!;
    expect(await bodyOf(req)).toEqual({ type: "card", cardId: "c1", action: "useful" });
    expect(await ctx.params).toEqual({ id: "m_1" });
    expect(caller.userId).toBe("usr_ellis");
  });
});

describe("the rest of the workspace", () => {
  it("reads and tends YOUR bell", async () => {
    expect(text(await call("list_notifications"))).toContain(UNTRUSTED_CONTENT_NOTE);
    await call("mark_notifications_read", { ids: ["n1", 4] });
    expect(feed.markRead).toHaveBeenCalledWith("usr_ellis", ["n1"]);
    expect(text(await call("clear_notifications", {}))).toMatch(/which must be/);
    expect(text(await call("clear_notifications", { which: "listed" }))).toMatch(/send ids/);
    await call("clear_notifications", { which: "all", ids: ["n1"] });
    expect(feed.clearFeed).toHaveBeenLastCalledWith("usr_ellis", undefined);
  });

  it("sets only the bell topics the route accepts", async () => {
    await call("set_notification_preferences", { inbox: { notes_ready: false } });
    expect(feed.applyPreferences).toHaveBeenCalledWith("usr_ellis", { email: {}, inbox: { notes_ready: false } });
    expect(text(await call("set_notification_preferences", { inbox: { nope: true } }))).toMatch(/Nothing was saved/);
  });

  it("maps each write's arguments to its route's body", async () => {
    for (const fn of [handlers.patchOrganizationRoute, handlers.setRecapEmailRoute, handlers.applyUpdateRoute, handlers.autoUpdateRoute, handlers.connectActionRoute, handlers.setGlossaryRoute]) {
      fn.mockResolvedValue(json({ ok: true }));
    }
    await call("rename_company", { name: "Codefox" });
    await call("set_recap_email", { invitees: true });
    await call("apply_update", { tag: " v0.3.0 " });
    await call("set_auto_update", { enabled: false });
    const signIn = await call("sign_in_notetaker_account", { action: "start", account: "zoom", email: "bot@x.co", password: "p", totp_secret: "ABC", allow_member: true });
    await call("set_glossary", { entries: [{ term: "Codefox", sounds_like: ["code fox"] }] });
    expect(await bodyOf(handlers.patchOrganizationRoute.mock.calls[0]![1])).toEqual({ name: "Codefox" });
    expect(await bodyOf(handlers.setRecapEmailRoute.mock.calls[0]![1])).toEqual({ invitees: true });
    expect(await bodyOf(handlers.applyUpdateRoute.mock.calls[0]![1])).toEqual({ tag: "v0.3.0" });
    expect(await bodyOf(handlers.autoUpdateRoute.mock.calls[0]![1])).toEqual({ autoUpdate: false });
    // No password or authenticator secret passes through a tool, even when one is sent.
    expect(await bodyOf(handlers.connectActionRoute.mock.calls[0]![1])).toEqual({
      action: "start",
      account: "zoom",
      email: "bot@x.co",
      allowMember: true,
    });
    expect(JSON.parse(text(signIn)).connectPage).toMatch(/\/connect\?account=zoom$/);
    expect(text(await call("sign_in_notetaker_account", { action: "code", code: "123456" }))).toMatch(/typed by a person/);
    expect(await bodyOf(handlers.setGlossaryRoute.mock.calls[0]![1])).toEqual({
      entries: [{ term: "Codefox", soundsLike: ["code fox"] }],
    });
    expect(text(await call("apply_update", {}))).toMatch(/tag is required/);
  });

  it("reports a bug as the signed-in person, and says plainly when nothing was sent", async () => {
    relay.bugReportResponse.mockResolvedValue(json({ ref: "FOX-1", duplicate: false }));
    const r = await call("report_bug", { kind: "bug", severity: "low", description: "The calendar is blank today." });
    expect(JSON.parse(text(r))).toEqual({ ref: "FOX-1", duplicate: false });
    const [req, opts] = relay.bugReportResponse.mock.calls[0]!;
    expect(opts).toMatchObject({ source: "recall", orgId: "org_codefox_ai", reporter: { email: "ellis@codefox.ai" } });
    expect(await bodyOf(req)).toMatchObject({ kind: "bug", severity: "low", context: { capturedAt: expect.any(String) } });
    relay.bugReportResponse.mockResolvedValue(json({ error: "not_configured" }, 503));
    expect(text(await call("report_bug", { kind: "bug", severity: "low", description: "x".repeat(20) }))).toMatch(/not set up/);
  });
});
