import { afterAll, beforeEach, expect, it, vi } from "vitest";

const SECRET = vi.hoisted(() => {
  process.env.CODEFOX_AUTH_FEED_SECRET = "growth-feed-secret-0123456789abcdef-0123";
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
  return process.env.CODEFOX_AUTH_FEED_SECRET;
});
const { sql } = await import("drizzle-orm");
const { readTodayAnswer } = await import("@codefox/shared/contracts/today.ts");
const { resetDb, closeOwner } = await import("@/lib/test/db");
const { closeDb, getDb } = await import("@/lib/db/client");
const { contacts, enrolmentSteps, outreachDomains, outreachMailboxes, users } = await import("@/lib/db/schema");
const { todayRead } = await import("@codefox/shared/suite/admin-messages.ts");
const { adminAsks } = await import("@codefox/shared/testing/suite-door.ts");
const admin = adminAsks((await import("@/app/api/suite/call/route")).POST, "growth", SECRET);

const db = getDb();
const DAY = 86_400_000;
const STEPS = [
  { id: "stp_note", kind: "linkedin", after_days: 0, action: "connect", text: "Glad to connect.", due_within_days: 3 },
  { id: "stp_task", kind: "task", after_days: 1, words: "Send the brochure", due_within_days: 0 },
  { id: "stp_call", kind: "call", after_days: 1, note: "" },
];
const ask = (user: string, zone = "UTC", secret = SECRET) => admin(todayRead, { user, zone }, secret);
const read = async (user: string, zone?: string) => readTodayAnswer(await (await ask(user, zone)).json())!.items;
const step = async (id: string, owner: "ada" | "sam", kind: "linkedin" | "task" | "call", dueAt: Date, state: "open" | "done" = "open") => {
  await db.insert(enrolmentSteps).values({ id, enrolmentId: `enr_${owner}`, stepId: { linkedin: "stp_note", task: "stp_task", call: "stp_call" }[kind], kind, state, dueAt });
};

beforeEach(async () => {
  await resetDb();
  const D = "outreach.larkmoor.test";
  await db.insert(users).values([{ id: "usr_ada", email: "ada@larkmoor.test", name: "Ada", role: "admin" }, { id: "usr_sam", email: "sam@larkmoor.test", name: "Sam", role: "member" }]);
  await db.insert(contacts).values({ id: "con_ana", email: "ana@fallow.test", normalizedEmail: "ana@fallow.test", firstName: "Ana", lastName: "Reid", company: "Fallow", source: "added" } as never);
  await db.insert(outreachDomains).values({ id: "dom_out", domain: D, organisation: D, status: "passing", dkimSelector: "google", checks: {} as never, createdBy: "usr_ada" });
  await db.execute(sql`INSERT INTO sequences (id, name, time_zone) VALUES ('seq_ada', 'Spring', 'UTC'), ('seq_sam', 'Autumn', 'UTC')`);
  await db.execute(sql`INSERT INTO sequence_versions (id, sequence_id, number, state, definition, fingerprint) SELECT replace(id, 'seq_', 'sqv_'), id, 1, 'live', ${JSON.stringify({ version: 1, steps: STEPS })}::text::jsonb, ${"0".repeat(64)} FROM sequences`);
  for (const who of ["ada", "sam"]) {
    await db.insert(outreachMailboxes).values({ id: `mbx_${who}`, domainId: "dom_out", address: `${who}@${D}`, ownerId: `usr_${who}`, provider: "practice", state: "active", createdBy: "usr_ada" });
    await db.execute(sql`
      INSERT INTO enrolments (id, sequence_id, version_id, contact_id, address, mailbox_id, state, basis, region, rule_version_id, address_kind, subscriber, entered_via)
      SELECT ${`enr_${who}`}, ${`seq_${who}`}, ${`sqv_${who}`}, 'con_ana', 'ana@fallow.test', ${`mbx_${who}`}, 'active', 'cold', 'GB', r.id, 'named', 'corporate', 'screen' FROM (SELECT id FROM outreach_rule_versions LIMIT 1) r`);
  }
});
afterAll(async () => {
  await closeOwner();
  await closeDb();
});

it("refuses a request Admin did not sign", async () => {
  expect((await ask("usr_ada", "UTC", "another-secret-0123456789abcdef-01234")).status).toBe(401);
});

it("answers a person's own steps and calls, and never a colleague's, not even to a manager", async () => {
  const now = Date.now();
  await step("ens_late", "ada", "task", new Date(now - 3 * DAY));
  await step("ens_open", "ada", "linkedin", new Date(now - DAY));
  await step("ens_call", "ada", "call", new Date(now - 2 * DAY));
  await step("ens_sam", "sam", "task", new Date(now - 3 * DAY));
  const items = await read("usr_ada");
  const last = new Date(now - 3 * DAY).toISOString().slice(0, 10);
  expect(items).toMatchObject([
    { id: "ens_late", kind: "task", title: "Outreach task for Ana Reid", detail: "Send the brochure", due: last, overdue: true, href: "/outreach#by-hand" },
    { id: "ens_call", kind: "call", title: "Call Ana Reid", detail: "Fallow", due: null, since: new Date(now - 2 * DAY).toISOString(), overdue: false },
    { id: "ens_open", kind: "message", title: "Connect with Ana Reid on LinkedIn", due: null, since: new Date(now - DAY).toISOString(), overdue: false },
  ]);
  expect((await read("usr_sam")).map((i) => i.id)).toEqual(["ens_sam"]);
  expect(await read("usr_nobody")).toEqual([]);
});

it("leaves out a step that is done, and a person who stopped", async () => {
  await step("ens_done", "ada", "task", new Date(Date.now() - DAY), "done");
  await step("ens_late", "ada", "call", new Date(Date.now() - DAY));
  await db.execute(sql`UPDATE enrolments SET state = 'stopped', stop_reason = 'person', stopped_at = now() WHERE id = 'enr_ada'`);
  expect(await read("usr_ada")).toEqual([]);
});
