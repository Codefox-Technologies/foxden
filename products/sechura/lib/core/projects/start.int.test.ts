import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/access/actor";
import { approveProposal, applyProposal, listProposals, proposeChanges, withdrawProposal } from "@/lib/changesets/proposals";
import { rows, withCommandTx } from "@/lib/db/tx";
import { resetDb } from "@/lib/test/db";
import { makeClientAccount, makePrincipal, read, seedWorkspace, type Seed } from "@/lib/test/factories";
import { startProject, type ProjectInput } from "./start";

describe("start a project", () => {
  let seed: Seed, sam: Actor, ravi: Actor, guest: Actor;
  const made = () => read((tx) => rows<{ name: string; visibility: string; owner_id: string }>(tx, sql`SELECT name, visibility, owner_id FROM board ORDER BY name`));
  const tasksOn = (board: string) => read(async (tx) => {
    const [t] = await rows<{ table_name: string }>(tx, sql`SELECT t.table_name FROM board b JOIN object_type t ON t.id = b.object_type_id WHERE b.key = ${board}`);
    return rows<{ title: string }>(tx, sql`SELECT title FROM ${sql.identifier(t!.table_name)} ORDER BY number`);
  });
  const project = (title: string, extra: Partial<ProjectInput> = {}): ProjectInput =>
    ({ once: randomUUID(), title, visibility: "org", tasks: [{ title: "Order the beams", who: sam.principal.id, due: "2027-01-05" }, { title: "Fit them" }], ...extra });

  beforeAll(async () => {
    await resetDb();
    seed = await seedWorkspace();
    sam = await makePrincipal(seed, { name: "Sam" });
    // Ravi's role leaves out creating boards.
    const r = await makePrincipal(seed, { name: "Ravi" });
    ravi = { ...r, principal: { ...r.principal, bundleCapabilities: ["records.read", "records.write", "config.propose"] } };
    guest = await makePrincipal(seed, { kind: "guest" });
  });

  it("makes one project from two presses at once, and a third", async () => {
    const input = project("Racking");
    const [a, b] = await Promise.all([startProject(seed.admin, input), startProject(seed.admin, input)]);
    expect([a, b, await startProject(seed.admin, input)]).toEqual(Array(3).fill({ board: "racking", waiting: false }));
    expect((await made()).map((x) => x.name)).toEqual(["Racking"]);
    expect((await tasksOn("racking")).map((t) => t.title)).toEqual(["Order the beams", "Fit them"]);
  });

  it("makes a member's project at once, theirs, once from two presses", async () => {
    const input = project("Sam's own", { visibility: "private", tasks: [{ title: "Call Ravi", who: ravi.principal.id }] });
    expect(await Promise.all([startProject(sam, input), startProject(sam, input)])).toEqual(Array(2).fill({ board: "sam_s_own", waiting: false }));
    expect((await made()).filter((x) => x.name === "Sam's own")).toEqual([{ name: "Sam's own", visibility: "private", owner_id: sam.principal.id }]);
    expect((await tasksOn("sam_s_own")).map((t) => t.title)).toEqual(["Call Ravi"]);
    expect(await listProposals(seed.admin, { status: "open" })).toEqual([]);
  });

  it("asks a manager to confirm it's them only for a project that names a client", async () => {
    const stale: Actor = { ...seed.admin, recentAuth: false };
    expect(await startProject(stale, project("Yard", { tasks: [] }))).toEqual({ board: "yard", waiting: false });
    expect((await made()).find((x) => x.name === "Yard")).toMatchObject({ owner_id: seed.admin.principal.id });
    await makeClientAccount(seed, { key: "velmora", name: "Velmora" });
    await expect(startProject(stale, project("Velmora yard", { client: "velmora", tasks: [] }))).rejects.toMatchObject({ code: "reauth_required" });
    expect((await made()).map((x) => x.name)).not.toContain("Velmora yard");
    expect(await listProposals(seed.admin, { status: "open" })).toEqual([]);
  });

  it("lets nobody apply an ordinary change set, or somebody else's project, unapproved", async () => {
    const id = randomUUID();
    const operations = [
      { op: "create_object_type", key: "sneak", name: "Sneak", numberPrefix: "SNK" },
      { op: "create_board", key: "sneaky", name: "Sneaky", objectType: "sneak", visibility: "org", editPreset: "edit_all" },
    ];
    await proposeChanges(sam, { summary: "Start the project Sneaky", operations }, { id });
    await expect(applyProposal(sam, { proposalId: id, version: 1 })).rejects.toMatchObject({ code: "forbidden" });
    // Named to the sheet as an earlier press of its own, it is still not a project the sheet composed.
    await expect(startProject(sam, project("Sneaky", { once: id, tasks: [] }))).rejects.toMatchObject({ code: "forbidden" });
    const waiting = randomUUID();
    await startProject(ravi, project("Ravi waits", { once: waiting, tasks: [] }));
    for (const who of [ravi, sam, seed.admin]) await expect(applyProposal(who, { proposalId: waiting, version: 1 })).rejects.toThrow();
    await withdrawProposal(ravi, { proposalId: waiting });
    expect((await made()).map((x) => x.name)).not.toEqual(expect.arrayContaining(["Sneaky"]));
    expect((await made()).map((x) => x.name)).not.toEqual(expect.arrayContaining(["Ravi waits"]));
  });

  it("holds the project of someone who can't create boards for a manager, tasks and all, and refuses a guest and a member's client", async () => {
    await expect(startProject(guest, project("Guest job", { tasks: [] }))).rejects.toMatchObject({ code: "forbidden" });
    await expect(startProject(sam, project("Client job", { client: "velmora" }))).rejects.toMatchObject({ code: "forbidden" });
    expect(await startProject(ravi, project("Ravi's job", { visibility: "private" }))).toEqual({ board: "ravi_s_job", waiting: true });
    expect((await made()).map((x) => x.name)).not.toContain("Ravi's job");
    const [p] = await listProposals(seed.admin, { status: "open" });
    expect(p!.review.changes.map((c) => c.text)).toContain('Add the task "Order the beams" for Sam, due 5 Jan 2027');
    await approveProposal(seed.admin, { proposalId: p!.id, version: p!.version, hash: p!.hash });
    await applyProposal(seed.admin, { proposalId: p!.id, version: p!.version });
    expect((await made()).find((x) => x.name === "Ravi's job")).toMatchObject({ visibility: "private", owner_id: seed.admin.principal.id });
    expect((await tasksOn("ravi_s_job")).map((t) => t.title)).toEqual(["Order the beams", "Fit them"]);
    expect(await read((tx) => rows(tx, sql`SELECT 1 FROM board_member m JOIN board b ON b.id = m.board_id WHERE b.key = 'ravi_s_job' AND m.principal_id = ${ravi.principal.id}`))).toHaveLength(1);
  });

  it("makes nothing when a task cannot be made: no board without its tasks", async () => {
    await startProject(ravi, project("Half"));
    // The second task is spoiled where it waits, so the record command refuses it after the board and the first task are written.
    await withCommandTx((tx) => tx.execute(sql`
      UPDATE config_proposal SET review = jsonb_set(review, '{tasks,1,title}', '""') WHERE status = 'open'`));
    const [p] = await listProposals(seed.admin, { status: "open" });
    await approveProposal(seed.admin, { proposalId: p!.id, version: p!.version, hash: p!.hash });
    await expect(applyProposal(seed.admin, { proposalId: p!.id, version: p!.version })).rejects.toThrow();
    expect((await made()).map((x) => x.name)).not.toContain("Half");
    expect(await read((tx) => rows(tx, sql`SELECT 1 FROM object_type WHERE name = 'Half task'`))).toEqual([]);
  });
});
