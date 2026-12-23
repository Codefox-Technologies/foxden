import { afterAll, beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./access", () => ({ removals: async () => null }));

/**
 * Links never cross to another organisation or to somebody switched off, a booked meeting stays where its
 * guest was invited, and asking twice changes nothing more.
 */

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const { applySchema, getDb } = await import("./db");
await applySchema();
const { handOver, holdingsOf } = await import("./hand-over");

afterAll(() => testDb.drop());

const NOW = new Date("2026-12-22T10:00:00.000Z");

beforeEach(async () => {
  const db = getDb()!;
  await db`delete from bookings`;
  await db`delete from booking_types`;
  await db`delete from activity_log`;
  await db`delete from users`;
  await db`delete from organizations`;
  await db`insert into organizations (id, domain, name) values ('org_a', 'a.test', 'A'), ('org_b', 'b.test', 'B')`;
  await db`insert into users (id, email, org_id, role, deactivated_at) values
    ('u_sam', 'sam@a.test', 'org_a', 'member', '2026-12-21T00:00:00.000Z'),
    ('u_ann', 'ann@a.test', 'org_a', 'member', null),
    ('u_off', 'off@a.test', 'org_a', 'member', '2026-12-01T00:00:00.000Z'),
    ('u_bob', 'bob@b.test', 'org_b', 'admin', null)`;
  await db`insert into booking_types (id, user_id, org_id, slug, title, duration_min, time_zone, hours) values
    ('bt_1', 'u_sam', 'org_a', 'sam-intro', 'Intro', 30, 'UTC', '{}'::jsonb),
    ('bt_2', 'u_sam', 'org_a', 'sam-demo', 'Demo', 45, 'UTC', '{}'::jsonb),
    ('bt_3', 'u_bob', 'org_b', 'bob-intro', 'Intro', 30, 'UTC', '{}'::jsonb)`;
  await db`insert into bookings (id, type_id, user_id, org_id, title, starts_at, ends_at, guest_name, guest_email, status, cancel_token_hash) values
    ('bk_next', 'bt_1', 'u_sam', 'org_a', 'Intro', '2026-12-24T09:00:00.000Z', '2026-12-24T09:30:00.000Z', 'Guest', 'guest@example.com', 'confirmed', 'h1'),
    ('bk_past', 'bt_1', 'u_sam', 'org_a', 'Intro', '2026-12-01T09:00:00.000Z', '2026-12-01T09:30:00.000Z', 'Guest', 'guest@example.com', 'confirmed', 'h2'),
    ('bk_gone', 'bt_1', 'u_sam', 'org_a', 'Intro', '2026-12-25T09:00:00.000Z', '2026-12-25T09:30:00.000Z', 'Guest', 'guest@example.com', 'cancelled', 'h3')`;
});

const owners = async () => Object.fromEntries((await getDb()!<{ id: string; user_id: string }[]>`select id, user_id from booking_types order by id`).map((r) => [r.id, r.user_id]));

it("counts a person's links and the meetings still to come, and says the meetings would stay", async () => {
  expect(await holdingsOf("u_sam", NOW)).toEqual({
    person: "off",
    holdings: [
      { kind: "booking_links", count: 2, private: 0, left: null },
      { kind: "meetings", count: 1, private: 0, left: "guests_would_be_told" },
    ],
  });
  expect(await holdingsOf("u_nobody", NOW)).toBeNull();
});

it("gives the links to a colleague, leaves every booked meeting with its host, and does nothing more when asked again", async () => {
  const first = await handOver({ person: "u_sam", to: "u_ann" }, NOW);
  expect(first).toEqual([
    { kind: "booking_links", moved: 2, private: 0, left: 0, reason: null },
    { kind: "meetings", moved: 0, private: 0, left: 1, reason: "guests_would_be_told" },
  ]);
  expect(await owners()).toEqual({ bt_1: "u_ann", bt_2: "u_ann", bt_3: "u_bob" });
  const db = getDb()!;
  expect((await db<{ user_id: string }[]>`select distinct user_id from bookings`).map((r) => r.user_id)).toEqual(["u_sam"]);
  expect(await db`select action, actor_id, subject_id from activity_log`).toEqual([{ action: "booking_link.handed_over", actor_id: null, subject_id: "u_ann" }]);

  expect(await handOver({ person: "u_sam", to: "u_ann" }, NOW)).toMatchObject([{ kind: "booking_links", moved: 0 }, { kind: "meetings", left: 1 }]);
  expect(await db`select count(*)::int as n from activity_log`).toEqual([{ n: 1 }]);
});

it("moves nothing to another organisation, to somebody switched off, or to nobody", async () => {
  for (const to of ["u_bob", "u_off", "u_nobody"]) {
    expect(await handOver({ person: "u_sam", to }, NOW)).toEqual({ error: "unknown_receiver" });
  }
  expect(await owners()).toEqual({ bt_1: "u_sam", bt_2: "u_sam", bt_3: "u_bob" });
});
