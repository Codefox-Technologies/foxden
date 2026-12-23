import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { getDb } from "@/lib/db/client";
import { rows, withCommandTx } from "@/lib/db/tx";
import { addField, boardsWithoutOwner, createBoard, setBoardMember, setBoardOwner, setBoardVisibility } from "@/lib/core/schema/commands";
import {
  createRecord, linkRecords, moveRecordBoard, updateRecord, archiveRecord,
} from "@/lib/core/records/commands";
import { getRecord } from "@/lib/core/records/read";
import { groupCounts, listRecords } from "@/lib/core/query/list";
import type { Condition } from "@/lib/core/query/ast";
import type { BoardRow, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { createSession } from "@/lib/auth/session";
import { setPreference } from "@/lib/core/preferences/store";
import { LiveHub } from "@/lib/live/hub";
import { resetDb } from "@/lib/test/db";
import { addMember, allowParents, makeBoard, makePrincipal, makeType, read, run, seedWorkspace, type Seed } from "@/lib/test/factories";
import type { Actor } from "./actor";

/**
 * A private board's records are NEVER returned to a non-member: not by list, get, group counts, search,
 * linked conditions, link lists, children, or the error a command gives.
 */
describe("private boards never leak", () => {
  let seed: Seed;
  let owner: Actor, outsider: Actor, admin: Actor, guest: Actor, agent: Actor, assignee: Actor;
  let job: ObjectTypeDef;
  let priv: BoardRow, pub: BoardRow;
  let secret: RecordRow, secretChild: RecordRow, assigned: RecordRow, open: RecordRow, visibleClient: RecordRow;

  beforeAll(async () => {
    await resetDb();
    seed = await seedWorkspace();
    owner = await makePrincipal(seed, { name: "Owner" });
    outsider = await makePrincipal(seed, { name: "Outsider" });
    admin = await makePrincipal(seed, { name: "Other admin", role: "admin" });
    assignee = await makePrincipal(seed, { name: "Assignee" });
    guest = await makePrincipal(seed, { kind: "guest" });
    agent = await makePrincipal(seed, { kind: "agent" });
    job = await makeType(seed, "job", "JOB", [
      { key: "note", name: "Note", type: "text" },
      { key: "owners", name: "Owners", type: "people", options: { participant: true } },
    ]);
    await allowParents(seed, job.id, [job.id]);
    await withCommandTx((tx) => addField(tx, seed.system, { objectTypeId: job.id, key: "rel", name: "Related", type: "link", options: { targetObjectTypeId: job.id } }));
    priv = await makeBoard(seed, job.id, "secret_jobs", { owner, visibility: "private" });
    pub = await makeBoard(seed, job.id, "jobs", { owner, visibility: "org" });
    secret = await run(owner, (ctx) => createRecord(ctx, { board: "secret_jobs", title: "Project Falcon", values: { note: "classified" } }));
    assigned = await run(owner, (ctx) => createRecord(ctx, { board: "secret_jobs", title: "Assigned", values: { owners: [assignee.principal.id] } }));
    open = await run(owner, (ctx) => createRecord(ctx, { board: "jobs", title: "Open job", values: { rel: [secret.id] } }));
    secretChild = await run(owner, (ctx) => createRecord(ctx, { board: "secret_jobs", title: "Falcon child", parentId: open.id }));
    visibleClient = await run(owner, (ctx) => createRecord(ctx, { board: "jobs", title: "Visible" }));
  });

  const titles = (r: { rows: RecordRow[] }) => r.rows.map((x) => x.title).sort();
  const list = (a: Actor, boardIds: string[], filter?: Condition, search?: string) =>
    read((tx) => listRecords(tx, a, { boardIds, filter, search }));

  it("list, group counts and search return nothing from the private board", async () => {
    // A board the actor reads nothing on is answered like an unknown id.
    for (const a of [outsider, admin, guest, agent]) {
      await expect(list(a, [priv.id])).rejects.toMatchObject({ code: "not_found" });
      await expect(read((tx) => groupCounts(tx, a, { boardIds: [priv.id] }, { attr: "board" }))).rejects.toMatchObject({ code: "not_found" });
      await expect(list(a, [priv.id, pub.id], undefined, "falcon")).rejects.toMatchObject({ code: "not_found" });
    }
    for (const a of [outsider, admin]) expect(titles(await list(a, [pub.id], undefined, "falcon"))).toEqual([]);
    expect(titles(await list(owner, [priv.id]))).toEqual(["Assigned", "Falcon child", "Project Falcon"]);
  });

  it("get is not_found, the same answer as a record that doesn't exist", async () => {
    for (const a of [outsider, admin, guest, agent]) {
      await expect(read((tx) => getRecord(tx, a, secret.id))).rejects.toMatchObject({ code: "not_found" });
      await expect(read((tx) => getRecord(tx, a, "01900000-0000-7000-8000-000000000000"))).rejects.toMatchObject({ code: "not_found" });
    }
  });

  it("linked conditions and link operators can't probe a private target", async () => {
    const f = (c: Condition) => list(outsider, [pub.id], c);
    expect(titles(await f({ linked: { field: "rel", quantifier: "any", where: { op: "contains", left: { field: "note" }, right: "classified" } } }))).toEqual([]);
    expect(titles(await f({ linked: { field: "rel", count: { op: "gt", value: 0 } } }))).toEqual([]);
    expect(titles(await f({ op: "contains", left: { field: "rel" }, right: secret.id }))).toEqual([]);
    expect(titles(await f({ op: "is_empty", left: { field: "rel" } }))).toEqual(["Open job", "Visible"]);
    expect(titles(await list(owner, [pub.id], { op: "contains", left: { field: "rel" }, right: secret.id }))).toEqual(["Open job"]);
  });

  it("a readable record's links and children omit private records", async () => {
    const v = await read((tx) => getRecord(tx, outsider, open.id));
    expect(v.links.rel).toEqual([]);
    expect(v.children).toEqual([]);
    const o = await read((tx) => getRecord(tx, owner, open.id));
    expect(o.links.rel!.map((l) => l.title)).toEqual(["Project Falcon"]);
    expect(o.children.map((c) => c.title)).toEqual(["Falcon child"]);
  });

  it("commands answer not_found for private records and boards, and change nothing", async () => {
    const before = await rows<{ n: number }>(getDb() as never, sql`SELECT count(*)::int AS n FROM record_event`);
    await expect(run(outsider, (ctx) => updateRecord(ctx, { recordId: secret.id, title: "pwned" }))).rejects.toMatchObject({ code: "not_found" });
    await expect(run(admin, (ctx) => archiveRecord(ctx, { recordId: secret.id }))).rejects.toMatchObject({ code: "not_found" });
    await expect(run(outsider, (ctx) => createRecord(ctx, { board: "secret_jobs", title: "x" }))).rejects.toMatchObject({ code: "not_found" });
    await expect(run(outsider, (ctx) => createRecord(ctx, { board: priv.id, title: "x" }))).rejects.toMatchObject({ code: "not_found" });
    await expect(run(outsider, (ctx) => createRecord(ctx, { board: "jobs", title: "x", parentId: secret.id }))).rejects.toMatchObject({ code: "not_found" });
    await expect(run(outsider, (ctx) => linkRecords(ctx, { recordId: visibleClient.id, field: "rel", targetId: secret.id }))).rejects.toMatchObject({ code: "not_found" });
    await expect(run(outsider, (ctx) => createRecord(ctx, { board: "jobs", title: "x", values: { rel: [secret.id] } }))).rejects.toMatchObject({ code: "not_found" });
    await expect(run(outsider, (ctx) => moveRecordBoard(ctx, { recordId: visibleClient.id, toBoard: "secret_jobs" }))).rejects.toMatchObject({ code: "not_found" });
    // A command's own validation (an unknown field key) runs only after the read check.
    await expect(run(outsider, (ctx) => linkRecords(ctx, { recordId: secret.id, field: "nope", targetId: visibleClient.id }))).rejects.toMatchObject({ code: "not_found" });
    // The owner of a board governs membership; others don't even learn it exists.
    await expect(withCommandTx((tx) => setBoardMember(tx, outsider, { boardId: priv.id, principalId: outsider.principal.id, preset: "edit_all" }))).rejects.toMatchObject({ code: "not_found" });
    await expect(withCommandTx((tx) => setBoardVisibility(tx, admin, { boardId: priv.id, visibility: "org" }))).rejects.toMatchObject({ code: "not_found" });
    // A name a private board holds is refused in the very words of one anybody can see.
    const taken = (key: string) => withCommandTx((tx) => createBoard(tx, admin, { key, name: "N", objectTypeId: job.id, visibility: "org", editPreset: "edit_all" }))
      .then(() => "made", (e: Error) => e.message.replace(key, "KEY"));
    expect(await taken("secret_jobs")).toContain("is taken");
    expect(await taken("secret_jobs")).toBe(await taken("jobs"));
    const after = await rows<{ n: number }>(getDb() as never, sql`SELECT count(*)::int AS n FROM record_event`);
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  it("replacing a link set keeps edges the editor can't see", async () => {
    await run(outsider, (ctx) => updateRecord(ctx, { recordId: open.id, set: { rel: [visibleClient.id] } }));
    const o = await read((tx) => getRecord(tx, owner, open.id));
    expect(o.links.rel!.map((l) => l.title).sort()).toEqual(["Project Falcon", "Visible"]);
  });

  it("a named participant reads the record (list and get) but can't edit it; followers-only access doesn't exist", async () => {
    expect(titles(await list(assignee, [priv.id]))).toEqual(["Assigned"]);
    await expect(read((tx) => getRecord(tx, assignee, assigned.id))).resolves.toBeTruthy();
    await expect(run(assignee, (ctx) => updateRecord(ctx, { recordId: assigned.id, title: "x" }))).rejects.toMatchObject({ code: "forbidden" });
    await expect(read((tx) => getRecord(tx, assignee, secret.id))).rejects.toMatchObject({ code: "not_found" });
  });

  it("guests and agents see only boards they are named on", async () => {
    await expect(list(guest, [pub.id])).rejects.toMatchObject({ code: "not_found" });
    await addMember(seed, pub.id, guest, "view_comment");
    expect(titles(await list(guest, [pub.id]))).toEqual(["Open job", "Visible"]);
    await expect(run(guest, (ctx) => updateRecord(ctx, { recordId: open.id, title: "x" }))).rejects.toMatchObject({ code: "forbidden" });
    await expect(list(agent, [pub.id])).rejects.toMatchObject({ code: "not_found" });
  });

  it("a member can't move a record out of their own reach (checked after the change)", async () => {
    await addMember(seed, priv.id, outsider, "edit_all");
    const mine = await run(outsider, (ctx) => createRecord(ctx, { board: "jobs", title: "Mine" }));
    await run(outsider, (ctx) => moveRecordBoard(ctx, { recordId: mine.id, toBoard: "secret_jobs" }));
    // The "admins" board is readable to admins only: a member can't move a record there.
    const adm = await makeBoard(seed, job.id, "admin_jobs", { owner, visibility: "admins" });
    await expect(run(outsider, (ctx) => moveRecordBoard(ctx, { recordId: mine.id, toBoard: adm.key }))).rejects.toMatchObject({ code: "not_found" });
  });

  it("the SQL predicate and the yes/no decision agree for every actor and record", async () => {
    const all = await rows<{ id: string }>(getDb() as never, sql`SELECT id FROM record_index`);
    for (const a of [owner, outsider, admin, guest, agent, assignee, seed.admin]) {
      // Board by board: a board the actor reads nothing on is not_found, i.e. lists nothing.
      const listed = new Set<string>();
      for (const b of [priv.id, pub.id])
        for (const r of await list(a, [b]).then((x) => x.rows, (e) => (e.code === "not_found" ? [] : Promise.reject(e)))) listed.add(r.id);
      for (const { id } of all) {
        const ok = await read((tx) => getRecord(tx, a, id)).then(() => true, () => false);
        expect([a.principal.name, id, listed.has(id)]).toEqual([a.principal.name, id, ok]);
      }
    }
  });

  it("an open page is told of a notice only when its person can read what it is about", async () => {
    const hub = new LiveHub({ appSecret: "s".repeat(32) });
    const stream = async (a: Actor) => {
      const { token } = await withCommandTx((tx) => createSession(tx, a.principal.id, "magic_link"));
      const reader = hub.open({ sessionHash: sha256Hex(token), principalId: a.principal.id, workspaceId: seed.workspaceId }).getReader();
      const got = { text: "" };
      void (async () => { for (;;) { const r = await reader.read(); if (r.done) return; got.text += new TextDecoder().decode(r.value); } })();
      await vi.waitFor(() => expect(got.text).toContain("event: hello"));
      return got;
    };
    const [mine, theirs] = [await stream(owner), await stream(admin)];
    await hub.poll();
    for (const a of [owner, admin]) for (const about of [secret.id, { boardId: priv.id }]) await hub.notice(a.principal.id, about);
    await vi.waitFor(() => expect(mine.text.match(/event: notice\ndata: \{\}\n\n/g)).toHaveLength(2));
    expect(theirs.text).not.toContain("notice");
    // Told of what they can read, so the silence above was the check and not a dead stream.
    await hub.notice(admin.principal.id, open.id);
    await vi.waitFor(() => expect(theirs.text).toContain("event: notice\ndata: {}\n\n"));
    hub.closeAll();
  });

  it("a private board without an owner gives a manager its name and nothing more, until they own it", async () => {
    const leaver = await makePrincipal(seed, { name: "Leaver" });
    const orphan = await makeBoard(seed, job.id, "orphan_jobs", { owner: leaver, visibility: "private" });
    const hidden = await run(leaver, (ctx) => createRecord(ctx, { board: "orphan_jobs", title: "Orphan secret" }));
    const listed = (a: Actor) => read((tx) => boardsWithoutOwner(tx, a));
    const give = (a: Actor, to: Actor) => withCommandTx((tx) => setBoardOwner(tx, a, { boardId: orphan.id, ownerId: to.principal.id }));
    // While somebody owns it, a manager can't learn it exists or take it.
    expect(await listed(admin)).toEqual([]);
    await expect(give(admin, admin)).rejects.toMatchObject({ code: "not_found" });
    await withCommandTx((tx) => tx.execute(sql`UPDATE principal SET deactivated_at = now() WHERE id = ${leaver.principal.id}`));
    expect(await listed(admin)).toEqual([{ id: orphan.id, name: orphan.name }]);
    expect(await listed(outsider)).toEqual([]);
    await expect(list(admin, [orphan.id])).rejects.toMatchObject({ code: "not_found" });
    await expect(read((tx) => getRecord(tx, admin, hidden.id))).rejects.toMatchObject({ code: "not_found" });
    await expect(give(outsider, outsider)).rejects.toMatchObject({ code: "not_found" });
    await expect(give({ ...admin, recentAuth: false }, outsider)).rejects.toMatchObject({ code: "reauth_required" });
    await expect(give(admin, guest)).rejects.toMatchObject({ code: "validation" });
    // Naming someone else opens it to them alone, and tells them even with notices about shared boards off; the log says so without its name.
    await withCommandTx((tx) => setPreference(tx, outsider, "notifications", { kinds: { shared: { inbox: false } } }));
    await give(admin, outsider);
    expect(titles(await list(outsider, [orphan.id]))).toEqual(["Orphan secret"]);
    await expect(list(admin, [orphan.id])).rejects.toMatchObject({ code: "not_found" });
    expect(await listed(admin)).toEqual([]);
    expect(await rows(getDb() as never, sql`SELECT actor_id, subject_id, detail FROM security_event WHERE kind = 'board.owner_changed'`))
      .toEqual([{ actor_id: admin.principal.id, subject_id: outsider.principal.id, detail: { board: "a private board" } }]);
    expect(await rows(getDb() as never, sql`SELECT recipient_id FROM notification WHERE board_id = ${orphan.id}`)).toEqual([{ recipient_id: outsider.principal.id }]);
    // Its owner hands it on and stays on it, no longer deciding.
    await give(outsider, admin);
    expect(titles(await list(admin, [orphan.id]))).toEqual(["Orphan secret"]);
    expect(titles(await list(outsider, [orphan.id]))).toEqual(["Orphan secret"]);
    await expect(give(outsider, outsider)).rejects.toMatchObject({ code: "not_found" });
  });
});
