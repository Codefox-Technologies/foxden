import { beforeEach, expect, it, vi } from "vitest";

const SECRET = vi.hoisted(() => {
  process.env.CODEFOX_AUTH_FEED_SECRET = "cape-feed-secret-0123456789abcdef-0123";
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
  return process.env.CODEFOX_AUTH_FEED_SECRET;
});
const { sql } = await import("@/lib/db/client");
const { newId } = await import("@/lib/ids");
const { callFixture } = await import("@/lib/test/calls");
const { callSubject, dayIn, readTodayAnswer } = await import("@codefox/shared/contracts/today.ts");
const { todayRead } = await import("@codefox/shared/suite/admin-messages.ts");
const { adminAsks } = await import("@codefox/shared/testing/suite-door.ts");
const admin = adminAsks((await import("@/app/api/suite/call/route")).POST, "cape", SECRET);

const HOUR = 3_600_000;
let f: Awaited<ReturnType<typeof callFixture>>;
let ada: string, sam: string;
const ask = (user: string, zone = "UTC", secret = SECRET) => admin(todayRead, { user, zone }, secret);
const read = async (user: string, zone?: string) => readTodayAnswer(await (await ask(user, zone)).json())!.items;
let calls = 0;
async function interaction() {
  return (await f.customerCall("CA" + String(++calls).padStart(32, "1"))).plan.interactionId;
}
async function missed(by: string | null, at = new Date()) {
  const row = { id: newId("wli"), tenant_id: f.tenantId, client_id: "cli_calls", interaction_id: await interaction(), kind: "missed", reason: "timed-out",
    state: by ? "claimed" : "open", claimed_by: by, claimed_at: by ? at.toISOString() : null, created_at: at.toISOString() };
  await sql`INSERT INTO worklist_items ${sql(row as never)}`;
  return row;
}
async function callback(owner: string | null, dueAt: Date) {
  const id = newId("cbk");
  await sql`INSERT INTO callbacks ${sql({ id, tenant_id: f.tenantId, client_id: "cli_calls", interaction_id: await interaction(), e164: "+27820000001", number_id: "num_calls", purpose: "reply",
    owner_kind: owner ? "user" : "team", owner_user_id: owner, due_at: dueAt.toISOString(), zone: "Africa/Johannesburg", zone_source: "number", created_by: ada } as never)}`;
  return id;
}

beforeEach(async () => { f = await callFixture(); ada = await f.user("ada@example.com", "Ada"); sam = await f.user("sam@example.com", "Sam"); });

it("refuses a request Admin did not sign", async () => {
  expect((await ask(ada, "UTC", "another-secret-0123456789abcdef-01234")).status).toBe(401);
});

it("answers what a person took and the callbacks that are theirs, never a colleague's or the team's", async () => {
  const taken = await missed(ada, new Date(Date.now() - 48 * HOUR));
  await missed(sam);
  await missed(null);
  const due = await callback(ada, new Date(Date.now() - HOUR));
  await callback(sam, new Date(Date.now() - HOUR));
  await callback(null, new Date(Date.now() - HOUR));
  await callback(ada, new Date(Date.now() + 72 * HOUR));
  const items = await read(ada);
  expect(items.map(i => i.id)).toEqual([taken.id, due]);
  expect(items[0]).toMatchObject({ kind: "missed_call", overdue: true, href: "/worklist?tab=missed&show=mine", of: callSubject(taken.interaction_id) });
  expect(items[1]).toMatchObject({ kind: "callback", overdue: true });
  await sql`UPDATE users SET deactivated_at = now() WHERE id = ${ada}`;
  expect(await read(ada)).toEqual([]);
});

it("follows the day of the zone sent", async () => {
  // Kiritimati's day is the first to end anywhere: a callback in its last minute is on it, one just after is not.
  const { end } = dayIn("Pacific/Kiritimati", new Date());
  const last = await callback(ada, new Date(end.getTime() - 1000));
  const next = await callback(ada, new Date(end.getTime() + 1000));
  expect((await read(ada, "Pacific/Kiritimati")).map(i => i.id)).toEqual([last]);
  // Pago Pago is 25 hours behind, so its day ends an hour after one of Kiritimati's: for one hour of the 24 that is the
  // day before, and it holds neither; for the rest it holds both.
  const pagoEnds = dayIn("Pacific/Pago_Pago", new Date()).end.getTime();
  expect((await read(ada, "Pacific/Pago_Pago")).map(i => i.id)).toEqual(end.getTime() + 1000 < pagoEnds ? [last, next] : []);
});
