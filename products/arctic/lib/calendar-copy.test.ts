import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sealCalendarKey } from "@codefox/shared/contracts/arctic-fennec.ts";
import { googleScopesFor, microsoftScopesFor } from "@codefox/shared/integrations/scopes";
import { calendarCopy, calendarWith } from "@codefox/shared/suite/app-messages.ts";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";
import { fakeCalendars } from "../tests/fake-calendars";

/**
 * A calendar connected in Fennec, taken over here, through the real door, a fake Google and Microsoft and a real
 * Postgres. What must hold: it works without its person connecting again; nobody else sees or hears anything because
 * of it, whatever the company's default; and it never comes back once they end it.
 */
vi.mock("server-only", () => ({}));
/** The sync a copy starts a moment later: here each test runs it itself. */
const kicked = vi.hoisted(() => vi.fn());
vi.mock("./sync", async (original) => ({ ...(await original<typeof import("./sync")>()), kickCalendar: kicked }));
const SECRET = "arctic-fennec-pair-secret-0123456789abcdef";
for (const [key, value] of Object.entries({
  AUTH_SECRET: "test-secret-for-calendar-tokens-0123456789",
  FENNEC_ORIGIN: "https://fennec.example.test",
  CRM_WEBHOOK_URL: "https://fennec.example.test/api/webhooks/arctic",
  CRM_WEBHOOK_SECRET: SECRET,
  GOOGLE_CLIENT_ID: "google-app",
  GOOGLE_CLIENT_SECRET: "test",
  ENTRA_CLIENT_ID: "microsoft-app",
  ENTRA_CLIENT_SECRET: "test",
}))
  vi.stubEnv(key, value);

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const db = await import("./db");
await db.applySchema();
const { POST } = await import("../app/api/suite/call/route");
const { disconnectCalendar } = await import("./calendar-org");
const { syncOneConnection } = await import("./sync");
const { setOrgDefaultSharing } = await import("./org-settings");
const door = askerOf(POST, "recall", { fennec: SECRET });
const world = fakeCalendars();
vi.stubGlobal("fetch", world.fetch);
afterAll(() => testDb.drop());
const sql = db.getDb()!;
const HOUR = 3_600_000;
const BASE = Math.ceil(Date.now() / HOUR) * HOUR;
const at = (hours: number) => new Date(BASE + hours * HOUR).toISOString();
const ANN = "ann@a.test";

beforeEach(async () => {
  for (const table of ["meetings", "org_settings", "calendar_copies", "calendar_connections", "inbox_notices", "users", "organizations"]) await sql.unsafe(`delete from ${table}`);
  await sql`insert into organizations (id, domain, name) values ('org_a', 'a.test', 'A')`;
  await sql`insert into users (id, email, org_id, role) values ('u_ann', ${ANN}, 'org_a', 'member')`;
  world.accounts.clear();
  world.refresh.clear();
});

describe.each(["google", "microsoft"] as const)("%s", (provider) => {
  const granted: string[] = provider === "google" ? googleScopesFor(["gmail", "calendar", "directory"]) : microsoftScopesFor(["mail", "calendar", "directory"]);
  const calendar: string[] = provider === "google" ? googleScopesFor(["calendar"]) : microsoftScopesFor(["calendar"]);
  const copy = async (over: { scopes?: string[]; sealed?: string } = {}) => {
    const said = await door("fennec", calendarCopy, { email: ANN, provider, account: ANN, scopes: granted, sealed: sealCalendarKey(SECRET, ANN, "fennec-key"), ...over });
    if (!said.ok) throw new Error(JSON.stringify(said));
    return said.data.copied;
  };
  const wanted = async () => {
    const said = await door("fennec", calendarWith, { readers: [ANN], from: at(0), to: at(1), people: [], known: [] });
    return said.ok && { wanted: said.data.readers[0]!.wanted, client: said.data.clients![provider] };
  };
  const works = () => world.refresh.set("fennec-key", { accessToken: "t_ann" });

  it("follows the calendar, keeps it to its person whatever the company shares, and tells them once", async () => {
    works();
    world.accounts.set("t_ann", { events: [{ id: "e1", start: at(3), organizer: { email: ANN, self: true }, attendees: [{ email: ANN, self: true }, { email: "bob@a.test" }] }] });
    await setOrgDefaultSharing("org_a", "org", "u_ann");
    expect(await wanted()).toEqual({ wanted: true, client: `${provider}-app` });
    expect(await copy()).toBe(true);
    expect(kicked).toHaveBeenLastCalledWith("u_ann");
    const conn = (await db.getCalendarConnection("u_ann"))!;
    expect(conn).toMatchObject({ provider, googleEmail: ANN, autoJoinRule: "none", autoShareRule: "none" });
    // Nothing here may take the grant for one that reads mail.
    expect([...conn.grantedScopes!].sort()).toEqual([...calendar].sort());
    expect((await syncOneConnection(conn)).errors).toEqual([]);
    expect([...(await sql`select visibility, status from meetings`)]).toEqual([{ visibility: "private", status: "upcoming" }]);
    expect([...(await sql`select user_id, href from inbox_notices`)]).toEqual([{ user_id: "u_ann", href: "/settings/calendar" }]);
    expect(await copy()).toBe(false);
    expect(await sql`select 1 from inbox_notices`).toHaveLength(1);
  });

  it("never brings back a calendar its person disconnected, before this or after", async () => {
    works();
    await copy();
    await disconnectCalendar("u_ann");
    expect(await wanted()).toMatchObject({ wanted: false });
    expect(await copy()).toBe(false);
    expect(await db.getCalendarConnection("u_ann")).toBeNull();

    // Disconnected before disconnects were noted: a meeting made from their calendar is still there.
    await sql`delete from calendar_copies`;
    expect(await wanted()).toMatchObject({ wanted: true });
    world.accounts.set("t_ann", { events: [{ id: "e1", start: at(3) }] });
    await copy();
    await syncOneConnection((await db.getCalendarConnection("u_ann"))!);
    await sql`delete from calendar_connections`;
    await sql`delete from calendar_copies`;
    expect(await wanted()).toMatchObject({ wanted: false });
  });

  it("takes no key it cannot use, and asks again only after a failure that may pass", async () => {
    expect(await copy({ sealed: sealCalendarKey("another-secret-0123456789abcdef", ANN, "fennec-key") })).toBe(false);
    expect(await copy({ sealed: sealCalendarKey(SECRET, "bob@a.test", "fennec-key") })).toBe(false);
    expect(await copy({ scopes: granted.filter((s) => !/calendar/i.test(s)) })).toBe(false);
    world.refresh.set("fennec-key", { status: 503, body: {} });
    expect(await copy()).toBe(false);
    expect(await wanted()).toMatchObject({ wanted: true });
    world.refresh.delete("fennec-key");
    expect(await copy()).toBe(false);
    expect(await wanted()).toMatchObject({ wanted: false });
    expect(await db.getCalendarConnection("u_ann")).toBeNull();
  });

  it("leaves a calendar connected here alone, and gives none to somebody who left", async () => {
    works();
    await db.upsertCalendarConnection({ userId: "u_ann", orgId: "org_a", provider: "google", googleEmail: "own@a.test", refreshToken: "own", accessToken: null, tokenExpiry: null, autoJoin: false });
    expect(await wanted()).toMatchObject({ wanted: false });
    expect(await copy()).toBe(false);
    expect(await db.getCalendarConnection("u_ann")).toMatchObject({ googleEmail: "own@a.test", refreshToken: "own" });
    await sql`delete from calendar_connections`;
    await sql`update users set deactivated_at = ${at(0)}`;
    expect(await copy()).toBe(false);
  });
});
