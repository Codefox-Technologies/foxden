import { beforeAll, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { addDays } from "@/lib/core/mywork/my-work";
import { createRecord } from "@/lib/core/records/commands";
import { withCommandTx } from "@/lib/db/tx";
import { resetDb } from "@/lib/test/db";
import { makeBoard, makePrincipal, makeStatus, makeType, run, seedWorkspace } from "@/lib/test/factories";
import { workMonth } from "./month";

const today = new Date().toISOString().slice(0, 10);
let ruth: Awaited<ReturnType<typeof makePrincipal>>;
const add = (board: string, title: string, values: Record<string, unknown>) => run(ruth, (ctx) => createRecord(ctx, { board, title, values }));

beforeAll(async () => {
  await resetDb();
  const seed = await seedWorkspace();
  ruth = await makePrincipal(seed, { name: "Ruth" });
  const task = await makeType(seed, "task", "TSK", [{ key: "due", name: "Due", type: "date" }]);
  await makeStatus(seed, task.id, "status", [{ key: "todo", category: "open" }, { key: "done", category: "done" }]);
  const person = await makeType(seed, "person", "PER", [{ key: "birthday", name: "Birthday", type: "date" }]);
  await makeBoard(seed, task.id, "site", { owner: ruth, visibility: "org" });
  await makeBoard(seed, task.id, "secret", { owner: ruth, visibility: "private" });
  await makeBoard(seed, task.id, "old", { owner: ruth, visibility: "org" });
  await makeBoard(seed, person.id, "people", { owner: ruth, visibility: "org" });
});

it("counts unfinished work past its deadline on every board in use, and no date that is not a deadline", async () => {
  expect(await workMonth()).toEqual({ work_late: { now: { count: 0 } } });
  const [late, later] = [addDays(today, -3), addDays(today, 3)];
  await add("site", "Order the beams", { status: "todo", due: late });
  await add("secret", "Project Falcon", { status: "todo", due: late });
  await add("site", "Finished", { status: "done", due: late });
  await add("site", "Not yet", { status: "todo", due: later });
  await add("site", "No date", { status: "todo" });
  await add("people", "Jonah", { birthday: "1990-01-01" });
  await add("old", "On a board put away", { status: "todo", due: late });
  await withCommandTx((tx) => tx.execute(sql`UPDATE board SET archived_at = now() WHERE key = 'old'`));
  expect(await workMonth()).toEqual({ work_late: { now: { count: 2 } } });
});
