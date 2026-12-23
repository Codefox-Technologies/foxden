import { sql } from "drizzle-orm";
import { beforeAll, expect, it, vi } from "vitest";

const SECRET = vi.hoisted(() => {
  process.env.CODEFOX_AUTH_FEED_SECRET = "sechura-feed-secret-0123456789abcdef-012";
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
  return process.env.CODEFOX_AUTH_FEED_SECRET;
});
const { dayIn, readTodayAnswer, readTodayDoneAnswer } = await import("@codefox/shared/contracts/today.ts");
const { addDays } = await import("@/lib/core/mywork/my-work");
const { createRecord } = await import("@/lib/core/records/commands");
const { withCommandTx } = await import("@/lib/db/tx");
const { resetDb } = await import("@/lib/test/db");
const { makeBoard, makePrincipal, makeStatus, makeType, run, seedWorkspace } = await import("@/lib/test/factories");
const { todayRead, todayTick } = await import("@codefox/shared/suite/admin-messages.ts");
const { adminAsks } = await import("@codefox/shared/testing/suite-door.ts");
const admin = adminAsks((await import("@/app/api/suite/call/route")).POST, "sechura", SECRET);
type Actor = Awaited<ReturnType<typeof makePrincipal>>;

const ask = (user: string, zone = "UTC", secret = SECRET) => admin(todayRead, { user, zone }, secret);
const read = async (who: Actor, zone?: string) => readTodayAnswer(await (await ask(who.principal.id, zone)).json())!.items;
const today = dayIn("UTC", new Date()).date;
let ruth: Actor, jonah: Actor, falcon: string;
const add = (board: string, title: string, due: string | null, owner: Actor | null = jonah, status = "todo") =>
  run(ruth, (ctx) => createRecord(ctx, { board, title, values: { status, ...(due ? { due } : {}), ...(owner ? { owner: owner.principal.id } : {}) } }));

beforeAll(async () => {
  await resetDb();
  const seed = await seedWorkspace();
  ruth = await makePrincipal(seed, { name: "Ruth" });
  jonah = await makePrincipal(seed, { name: "Jonah" });
  const task = await makeType(seed, "task", "TSK", [{ key: "due", name: "Due", type: "date" }, { key: "owner", name: "Owner", type: "person" }]);
  await makeStatus(seed, task.id, "status", [{ key: "todo", category: "open" }, { key: "done", category: "done" }]);
  await makeBoard(seed, task.id, "site", { owner: ruth, visibility: "org" });
  await makeBoard(seed, task.id, "secret", { owner: ruth, visibility: "private" });
  await add("site", "Order the beams", addDays(today, -2));
  await add("site", "Far off", addDays(today, 9));
  await add("site", "No date", null);
  await add("site", "Handed over", addDays(today, -2), jonah, "done");
  await add("site", "Nobody's", addDays(today, -2), null);
  await add("site", "Ruth's", addDays(today, -2), ruth);
  // Named on it, on a board he does not hold.
  falcon = (await add("secret", "Project Falcon", addDays(today, -2))).id;
});

it("refuses a request Admin did not sign", async () => {
  expect((await ask(jonah.principal.id, "UTC", "another-secret-0123456789abcdef-01234")).status).toBe(401);
});

it("answers a person's own unfinished work due by today, on boards they may open", async () => {
  const items = await read(jonah);
  expect(items).toMatchObject([{ kind: "task", title: "Order the beams", due: addDays(today, -2), overdue: true }]);
  expect(items[0]!.href).toBe(`/records/${items[0]!.id}`);
  expect((await read(ruth)).map((i) => i.title)).toEqual(["Ruth's"]);
});

const tick = async (who: Actor, id: string, done = true) => readTodayDoneAnswer(await admin(todayTick, { user: who.principal.id, id, done }));
const titles = async (who: Actor) => (await read(who)).map((i) => i.title);

it("ticks a person's own work off, and puts it back in the stage it left", async () => {
  const [item] = await read(jonah);
  expect(item!.can).toEqual(["done"]);
  expect(await tick(jonah, item!.id)).toEqual({ changed: [`${item!.id}@todo`] });
  expect(await titles(jonah)).toEqual([]);
  // Asked twice, it changes nothing.
  expect(await tick(jonah, item!.id)).toEqual({ changed: [] });
  expect(await tick(jonah, `${item!.id}@todo`, false)).toEqual({ changed: [`${item!.id}@done`] });
  expect(await titles(jonah)).toEqual(["Order the beams"]);
});

it("refuses to tick what is not theirs, or is on a board they cannot open", async () => {
  const [hers] = await read(ruth);
  expect(await tick(jonah, hers!.id)).toBe("gone");
  expect(await tick(jonah, falcon)).toBe("gone");
  expect(await tick(jonah, "not-a-record")).toBe("gone");
  expect(await titles(ruth)).toEqual(["Ruth's"]);
});

it("follows the day of the zone sent, and answers nothing for somebody switched off", async () => {
  // Kiritimati is always a day further on than Pago Pago, 25 hours behind it.
  const ahead = dayIn("Pacific/Kiritimati", new Date()).date;
  await add("site", "Tomorrow, or today", ahead);
  expect((await read(jonah, "Pacific/Kiritimati")).map((i) => [i.title, i.overdue])).toContainEqual(["Tomorrow, or today", false]);
  expect((await read(jonah, "Pacific/Pago_Pago")).map((i) => i.title)).not.toContain("Tomorrow, or today");
  await withCommandTx((tx) => tx.execute(sql`UPDATE principal SET deactivated_at = now() WHERE id = ${jonah.principal.id}`));
  expect(await read(jonah)).toEqual([]);
});
