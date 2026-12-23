import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/access/actor";
import { addDays } from "@/lib/core/capacity/time";
import { todayIn } from "@/lib/core/query/list";
import { applyNow } from "@/lib/changesets/proposals";
import { myWorkItems } from "@/lib/core/mywork/my-work";
import { searchRecords } from "@/lib/core/search/search";
import { configureInPlace, undoInPlace } from "@/lib/ui/configure";
import { configureWorkspace } from "@/lib/ui/workspace-config";
import { createRecord } from "@/lib/core/records/commands";
import { createView } from "@/lib/core/views/commands";
import { withCommandTx } from "@/lib/db/tx";
import { resetDb } from "@/lib/test/db";
import { makeBoard, makePrincipal, makeStatus, makeType, read, run, seedWorkspace, type Seed } from "@/lib/test/factories";
import type { BoardRow } from "@/lib/core/types";
import { listProjects, readProject, workByPerson } from "./projects";

describe("projects", () => {
  let seed: Seed, lead: Actor, jonah: Actor, guest: Actor;
  const boards: Record<string, BoardRow> = {};
  const today = todayIn("Europe/London");
  const at = (days: number) => addDays(today, days);

  beforeAll(async () => {
    await resetDb();
    seed = await seedWorkspace();
    lead = await makePrincipal(seed, { name: "Ruth" });
    jonah = await makePrincipal(seed, { name: "Jonah" });
    guest = await makePrincipal(seed, { kind: "guest" });
    const task = await makeType(seed, "task", "TSK", [
      { key: "due", name: "Due", type: "date" }, { key: "owner", name: "Owner", type: "person" },
      { key: "phase", name: "Phase", type: "select", options: { choices: ["Plan", "Order", "Install"].map((label) => ({ label })) as never } },
    ]);
    await makeStatus(seed, task.id, "status", [{ key: "todo", category: "open" }, { key: "done", category: "done" }, { key: "dropped", category: "cancelled" }]);
    for (const [key, visibility] of [["late", "org"], ["fine", "org"], ["finished", "org"], ["empty", "org"], ["secret", "private"]] as const)
      boards[key] = await makeBoard(seed, task.id, key, { owner: lead, visibility });
    await withCommandTx((tx) => createView(tx, seed.admin, { board: "late", key: "tasks", name: "Tasks", kind: "table",
      definition: { filter: null, sort: [], groupBy: { field: "phase" }, columns: ["title"] } }));
    const add = (board: string, title: string, status: string, due: number, owner?: Actor, phase?: string) =>
      run(lead, (ctx) => createRecord(ctx, { board, title, values: { status, due: at(due), ...(owner ? { owner: owner.principal.id } : {}), ...(phase ? { phase } : {}) } }));
    await add("late", "Surveyed", "done", -9, jonah, "Plan");
    await add("late", "Order the beams", "todo", -2, jonah, "Order");
    await add("late", "Install", "todo", 9, undefined, "Install");
    await add("late", "Not doing this", "dropped", -30, jonah, "Plan");
    await add("fine", "Agree the layout", "todo", 4, lead);
    await add("finished", "Handed over", "done", -1, lead);
    await add("secret", "Project Falcon", "todo", -5, lead);
  });

  it("lists boards late first, counts only what counts, and leaves out a board the reader does not hold", async () => {
    const seen = async (who: Actor) => (await read((tx) => listProjects(tx, who))).projects;
    expect((await seen(jonah)).map((p) => [p.key, p.state, p.done, p.total, p.late, p.next])).toEqual([
      ["late", "late", 1, 3, 1, "Order the beams"], ["fine", "open", 0, 1, 0, "Agree the layout"],
      ["empty", "empty", 0, 0, 0, null], ["finished", "done", 1, 1, 0, null],
    ]);
    expect((await seen(jonah))[0]).toMatchObject({ start: at(-9), end: at(9), lead: "Ruth" });
    expect((await seen(lead)).map((p) => p.key)).toContain("secret");
    expect(await seen(guest)).toEqual([]);
  });

  it("gives each person their open work, and nothing of a private board, not even in the counts", async () => {
    const seen = async (who: Actor, only?: string) => (await read((tx) => workByPerson(tx, who, only))).people.map((p) => [p.name, p.late, p.open, p.tasks.map((t) => t.title)]);
    expect(await seen(jonah)).toEqual([["Jonah", 1, 1, ["Order the beams"]], ["Ruth", 0, 1, ["Agree the layout"]], [null, 0, 1, ["Install"]]]);
    expect(await seen(lead, lead.principal.id)).toEqual([["Ruth", 1, 2, ["Project Falcon", "Agree the layout"]]]);
    expect(await seen(guest)).toEqual([]);
  });

  it("takes an archived board's work out of everything that gathers work, and puts it back", async () => {
    const seen = async () => ({
      projects: (await read((tx) => listProjects(tx, jonah))).projects.map((p) => p.key).includes("late"),
      people: (await read((tx) => workByPerson(tx, jonah))).people.some((p) => p.tasks.some((t) => t.title === "Order the beams")),
      mine: (await read((tx) => myWorkItems(tx, jonah))).items.some((i) => i.title === "Order the beams"),
      search: (await read((tx) => searchRecords(tx, jonah, { q: "beams" }))).total > 0,
    });
    const all = { projects: true, people: true, mine: true, search: true }, none = { projects: false, people: false, mine: false, search: false };
    const archive = (who: Actor) => configureInPlace(who, { board: "late", operations: [{ op: "archive_board", key: "late" }] });
    const restore = (who: Actor) => configureWorkspace(who, { operations: [{ op: "restore_board", key: "late" }] });
    expect(await seen()).toEqual(all);
    expect((await archive(jonah)).data).toMatchObject({ status: "proposed" });
    expect(await configureInPlace(lead, { board: "fine", operations: [{ op: "archive_board", key: "late" }] })).toMatchObject({ code: "validation" });
    expect(await seen()).toEqual(all);
    const done = (await archive(lead)).data!;
    expect(done.status).toBe("applied");
    expect(await seen()).toEqual(none);
    expect((await restore(jonah)).data).toMatchObject({ status: "proposed" });
    expect(await seen()).toEqual(none);
    expect((await undoInPlace(lead, { revision: (done as { revision: number }).revision })).data).toMatchObject({ status: "applied" });
    expect(await seen()).toEqual(all);
    expect((await archive(seed.admin)).data).toMatchObject({ status: "applied" });
    expect((await restore(lead)).data).toMatchObject({ status: "applied" });
    expect(await seen()).toEqual(all);
  });

  it("tells one board as the list does, its phases in order, and no phases by a field the reader cannot see", async () => {
    const one = (who: Actor, key = "late") => read((tx) => readProject(tx, who, boards[key]!));
    const seen = await one(jonah);
    expect(seen).toMatchObject({ lead: "Ruth", total: 3, late: 1, end: at(9), state: "late" });
    expect(seen.phases.map((p) => [p.name, p.start, p.end, p.done, p.late])).toEqual([
      ["Plan", at(-9), at(-9), 1, false], ["Order", at(-8), at(-2), 0, true], ["Install", at(-1), at(9), 0, false],
    ]);
    expect((await one(jonah, "fine")).phases).toEqual([]);
    await expect(one(jonah, "secret")).rejects.toMatchObject({ code: "not_found" });
    // A rule on a type with a private board can only be proposed by its owner, so the board is opened up first.
    await withCommandTx((tx) => tx.execute(sql`UPDATE board SET visibility = 'org' WHERE id = ${boards.secret!.id}`));
    await applyNow(seed.admin, { operations: [{ op: "create_field_rule", key: "no_phase", objectType: "task", field: "phase", access: "hidden", appliesTo: ["members"] }] as never });
    expect(await one(jonah)).toMatchObject({ total: 3, late: 1, phases: [] });
  });
});
