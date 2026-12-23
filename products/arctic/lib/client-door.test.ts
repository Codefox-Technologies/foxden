import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { doorHolds, doorOpen } from "@codefox/shared/suite/client-door-messages.ts";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";
import { createTestDatabase } from "../tests/pg";
import type { Meeting } from "./types";

vi.mock("server-only", () => ({}));

/**
 * Meeting notes at the client door. The attack is the owner's own link: made for one person outside, it must not show
 * the notes to everybody who was invited until the owner says so.
 */
const testDb = await createTestDatabase();
Object.assign(process.env, {
  AUTH_SECRET: "client-door-test-secret-0123456789abcdef",
  APP_URL: "https://arctic.example.test",
  LIBRARY_ORIGIN: "https://docs.example.test",
  LIBRARY_ARCTIC_SECRET: "arctic-library-pair-secret-0123456789abcdef",
});
const db = await import("./db");
await db.applySchema();
const { createMeetingLink, revokeMeetingLink, setMeetingLinkForClients } = await import("./meeting-links");
const { clientsInvited } = await import("./client-door");
const { POST } = await import("../app/api/suite/call/route");
const ask = askerOf(POST, "recall", { library: process.env.LIBRARY_ARCTIC_SECRET! });
const raw = db.getDb()!;
const mona = "mona@santini.test";
const person = (email: string, over = {}) => ({ email, displayName: email.split("@")[0], responseStatus: "accepted" as const, isOrgMember: false, ...over });

function meeting(id: string, over: Partial<Meeting> = {}): Meeting {
  return {
    id, orgId: "org_example_test", createdBy: "u_owner", botId: `bot_${id}`, visibility: "org", title: `Meeting ${id}`, platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij", startedAt: "2026-11-04T10:00:00.000Z", durationSec: 1800, status: "done",
    participants: [], invitedAttendees: [person("Mona@Santini.test")], rawNotes: "", enhancedNotes: "", transcript: [], summary: null, ...over,
  };
}
const shared = async (email = mona) => {
  const said = await ask("library", doorHolds, { email, companyIds: ["cmp_1"] });
  if (!said.ok) throw new Error(JSON.stringify(said));
  return said.data.shared.map((m) => m.id);
};
const open = (id: string, email = mona) => ask("library", doorOpen, { email, companyIds: ["cmp_1"], what: "shared", id });

beforeEach(async () => {
  await raw`delete from meetings`;
});
afterAll(() => testDb.drop());

it("shows an invited client the notes only once the owner ticks it, and stops with the link", async () => {
  await db.upsertMeeting(meeting("m1"));
  const link = await createMeetingLink("m1", "u_owner", null);
  expect(await shared()).toEqual([]);
  expect(await open("m1")).toMatchObject({ data: { state: "gone" } });
  await setMeetingLinkForClients("m1", true);
  expect(await ask("library", doorHolds, { email: mona, companyIds: ["cmp_1"] })).toEqual({ ok: true, data: { waiting: [], shared: [{ id: "m1", title: "Meeting m1", detail: expect.stringContaining("2026") }] } });
  expect(await open("m1")).toEqual({ ok: true, data: { state: "open", url: `https://arctic.example.test/s/${link!.token}` } });
  // A new link is a new decision.
  await createMeetingLink("m1", "u_owner", null);
  expect(await shared()).toEqual([]);
  await setMeetingLinkForClients("m1", true);
  await revokeMeetingLink("m1");
  expect(await shared()).toEqual([]);
});

it("shows it to nobody who was not invited or declined, past its end, or at Only you", async () => {
  await db.upsertMeeting(meeting("m_no", { invitedAttendees: [person("pia@santini.test")] }));
  await db.upsertMeeting(meeting("m_declined", { invitedAttendees: [person(mona, { responseStatus: "declined" })] }));
  await db.upsertMeeting(meeting("m_late"));
  await db.upsertMeeting(meeting("m_private"));
  for (const id of ["m_no", "m_declined", "m_private"]) await createMeetingLink(id, "u_owner", null);
  await createMeetingLink("m_late", "u_owner", "2020-01-01T00:00:00.000Z");
  for (const id of ["m_no", "m_declined", "m_late", "m_private"]) await setMeetingLinkForClients(id, true);
  await db.upsertMeeting(meeting("m_private", { visibility: "private" }));
  expect(await shared()).toEqual([]);
  expect(await open("m_no")).toMatchObject({ data: { state: "gone" } });
  expect(await shared("pia@santini.test")).toEqual(["m_no"]);
});

it("offers the choice only where somebody from outside was invited", () => {
  expect(clientsInvited(meeting("m"))).toEqual(["Mona"]);
  expect(clientsInvited(meeting("m", { visibility: "private" }))).toEqual([]);
  expect(clientsInvited(meeting("m", { invitedAttendees: [person("ann@example.test", { isOrgMember: true })] }))).toEqual([]);
});
