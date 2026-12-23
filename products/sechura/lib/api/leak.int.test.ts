import { beforeAll, describe, expect, it } from "vitest";
import { withCommandTx } from "@/lib/db/tx";
import { addField } from "@/lib/core/schema/commands";
import { createRecord } from "@/lib/core/records/commands";
import type { BoardRow, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import type { Actor } from "@/lib/access/actor";
import { resetDb } from "@/lib/test/db";
import { addMember, allowParents, makeBoard, makePrincipal, makeStatus, makeType, run, seedWorkspace, type Seed } from "@/lib/test/factories";
import { keyFor, mcp, rest, tool } from "@/lib/test/api";
import { applyFolderOp } from "@/lib/core/workspace/folders";
import { sql } from "drizzle-orm";
import { NOT_FOUND_TEXT } from "./errors";

/**
 * A private board's records never come back over REST or MCP to anyone who can't read them, and an
 * unreadable record is `not_found`, byte-identical to a missing one, never `forbidden`. Every probe runs
 * for a member, an ADMIN (private excludes admins), a guest and an agent. The owner is the positive
 * control.
 */
const GHOST = "01900000-0000-7000-8000-000000000000";

describe("REST and MCP never leak a private board", () => {
  let seed: Seed;
  let owner: Actor, outsider: Actor, admin: Actor, guest: Actor, agent: Actor, assignee: Actor;
  let job: ObjectTypeDef;
  let priv: BoardRow;
  let secret: RecordRow, assigned: RecordRow, open: RecordRow, secretChild: RecordRow, orphan: RecordRow;
  const keys = new Map<Actor, string>();
  let nonReaders: Array<[string, string]>; // [label, key]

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
    await makeStatus(seed, job.id, "status", [{ key: "todo" }, { key: "done", category: "done" }]);
    await makeStatus(seed, job.id, "billing", [{ key: "unbilled" }, { key: "billed", category: "done" }]);
    await allowParents(seed, job.id, [job.id]);
    await withCommandTx((tx) => addField(tx, seed.system, { objectTypeId: job.id, key: "rel", name: "Related", type: "link", options: { targetObjectTypeId: job.id } }));
    priv = await makeBoard(seed, job.id, "secret_jobs", { owner, visibility: "private" });
    await makeBoard(seed, job.id, "jobs", { owner, visibility: "org" });
    secret = await run(owner, (ctx) => createRecord(ctx, { board: "secret_jobs", title: "Project Falcon", values: { note: "classified" } }));
    assigned = await run(owner, (ctx) => createRecord(ctx, { board: "secret_jobs", title: "Assigned", values: { owners: [assignee.principal.id] } }));
    open = await run(owner, (ctx) => createRecord(ctx, { board: "jobs", title: "Open job", values: { rel: [secret.id] } }));
    secretChild = await run(owner, (ctx) => createRecord(ctx, { board: "secret_jobs", title: "Falcon child", parentId: open.id }));
    orphan = await run(owner, (ctx) => createRecord(ctx, { board: "jobs", title: "Under Falcon", parentId: secret.id }));
    for (const a of [owner, outsider, admin, guest, agent, assignee]) keys.set(a, await keyFor(seed, a));
    nonReaders = [["member", keys.get(outsider)!], ["admin", keys.get(admin)!], ["guest", keys.get(guest)!], ["agent", keys.get(agent)!]];
  });

  const titles = (records: Array<{ title: string }>) => records.map((r) => r.title).sort();
  const everyNonReader = async (fn: (label: string, key: string) => Promise<void>) => {
    for (const [label, key] of nonReaders) await fn(label, key);
  };

  it("get: a private record is a 404 byte-identical to a missing one, by id and by display id", async () => {
    await everyNonReader(async (label, key) => {
      const ghost = await rest(key, "GET", `/api/v1/records/${GHOST}`);
      expect(ghost.status, label).toBe(404);
      expect(ghost.json).toMatchObject({ code: "not_found", detail: NOT_FOUND_TEXT });
      for (const ref of [secret.id, secret.displayId, secret.id.toUpperCase()]) {
        const r = await rest(key, "GET", `/api/v1/records/${ref}`);
        expect(r.status, `${label} ${ref}`).toBe(404);
        expect(r.text, `${label} ${ref}`).toBe(ghost.text);
      }
      expect((await rest(key, "GET", "/api/v1/records/JOB-9999")).text).toBe(ghost.text);
      expect((await rest(key, "GET", "/api/v1/records/not-a-record")).text).toBe(ghost.text);

      const mGhost = await tool(key, "get_record", { record: GHOST });
      const mSecret = await tool(key, "get_record", { record: secret.displayId });
      expect(mGhost.isError && mSecret.isError, label).toBe(true);
      expect(mSecret.text).toBe(mGhost.text);
      expect(mSecret.data).toEqual(mGhost.data);
      expect(mSecret.text).toBe(`not_found: ${NOT_FOUND_TEXT}`);
    });
  });

  it("get: the owner reads it (positive control) and a participant reads only their record", async () => {
    const own = await rest(keys.get(owner)!, "GET", `/api/v1/records/${secret.displayId}`);
    expect(own.status).toBe(200);
    expect(own.json.title).toBe("Project Falcon");
    const k = keys.get(assignee)!;
    expect((await rest(k, "GET", `/api/v1/records/${assigned.id}`)).json.title).toBe("Assigned");
    expect((await rest(k, "GET", `/api/v1/records/${secret.id}`)).status).toBe(404);
  });

  it("list: the private board's key is not_found exactly like a board that doesn't exist", async () => {
    await everyNonReader(async (label, key) => {
      const ghost = await rest(key, "GET", "/api/v1/records?board=no_such_board");
      const r = await rest(key, "GET", `/api/v1/records?board=${priv.key}`);
      expect(r.status, label).toBe(404);
      expect(r.text, label).toBe(ghost.text);
      const m = await tool(key, "find_records", { board: priv.key });
      expect(m.text).toBe((await tool(key, "find_records", { board: "no_such_board" })).text);
    });
  });

  it("list by object type, search and sort return only readable records", async () => {
    await everyNonReader(async (label, key) => {
      const all = await rest(key, "GET", "/api/v1/records?object_type=job&limit=100");
      if (label === "guest" || label === "agent") {
        // Named on no board: the type itself is not_found, like a missing one.
        expect(all.status, label).toBe(404);
        expect(all.text).toBe((await rest(key, "GET", "/api/v1/records?object_type=no_such_type")).text);
        expect((await tool(key, "query_records", { object_type: "job", search: "falcon" })).isError).toBe(true);
        return;
      }
      expect(all.status, label).toBe(200);
      expect(titles(all.json.records), label).toEqual(["Open job", "Under Falcon"]);
      const search = await tool(key, "query_records", { object_type: "job", search: "falcon" });
      expect(titles(search.data.records), label).toEqual(["Under Falcon"]);
      const sorted = await rest(key, "POST", "/api/v1/records/query", { object_type: "job", sort: [{ attr: "title", dir: "desc" }] });
      expect(sorted.json.records.map((r: { title: string }) => r.title), label).toEqual(["Under Falcon", "Open job"]);
      expect(JSON.stringify(all.json)).not.toMatch(/Falcon child|Project Falcon|classified|Assigned/);
    });
    const own = await rest(keys.get(owner)!, "GET", "/api/v1/records?object_type=job&limit=100");
    expect(titles(own.json.records)).toEqual(["Assigned", "Falcon child", "Open job", "Project Falcon", "Under Falcon"]);
  });

  it("counts: group_by counts cover readable records only", async () => {
    for (const key of [keys.get(outsider)!, keys.get(admin)!]) {
      const r = await rest(key, "POST", "/api/v1/records/query", { object_type: "job", group_by: { attr: "board" } });
      expect(r.json.groups).toEqual([{ key: "jobs", count: 2 }]);
      const s = await tool(key, "query_records", { object_type: "job", group_by: { field: "status" } });
      expect(s.data.groups).toEqual([{ key: "todo", count: 2 }]);
    }
    const own = await rest(keys.get(owner)!, "POST", "/api/v1/records/query", { object_type: "job", group_by: { attr: "board" } });
    expect(own.json.groups).toEqual(expect.arrayContaining([{ key: "jobs", count: 2 }, { key: "secret_jobs", count: 3 }]));
    // The participant counts only the record they're named on.
    const p = await rest(keys.get(assignee)!, "POST", "/api/v1/records/query", { board: "jobs", group_by: { attr: "board" } });
    expect(p.json.groups).toEqual([{ key: "jobs", count: 2 }]);
  });

  it("linked conditions can't probe a private target", async () => {
    for (const key of [keys.get(outsider)!, keys.get(admin)!]) {
      const q = async (where: unknown) => titles((await rest(key, "POST", "/api/v1/records/query", { board: "jobs", where })).json.records);
      expect(await q({ linked: { field: "rel", quantifier: "any", where: { op: "contains", left: { field: "note" }, right: "classified" } } })).toEqual([]);
      expect(await q({ linked: { field: "rel", count: { op: "gt", value: 0 } } })).toEqual([]);
      expect(await q({ op: "contains", left: { field: "rel" }, right: secret.id })).toEqual([]);
      expect(await q({ op: "is_empty", left: { field: "rel" } })).toEqual(["Open job", "Under Falcon"]);
      const m = await tool(key, "query_records", { board: "jobs", where: { linked: { field: "rel", quantifier: "any", where: { op: "eq", left: { attr: "title" }, right: "Project Falcon" } } } });
      expect(m.data.records).toEqual([]);
    }
    const own = await rest(keys.get(owner)!, "POST", "/api/v1/records/query", { board: "jobs", where: { op: "contains", left: { field: "rel" }, right: secret.id } });
    expect(titles(own.json.records)).toEqual(["Open job"]);
  });

  it("the parent attribute can't probe a hidden parent, in a filter or a group", async () => {
    for (const key of [keys.get(outsider)!, keys.get(admin)!]) {
      const q = async (body: Record<string, unknown>) => (await rest(key, "POST", "/api/v1/records/query", { board: "jobs", ...body })).json;
      expect((await q({ where: { op: "eq", left: { attr: "parent" }, right: secret.id } })).records).toEqual([]);
      expect((await q({ where: { op: "in", left: { attr: "parent" }, right: [secret.id.toUpperCase(), GHOST] } })).records).toEqual([]);
      const g = await q({ group_by: { attr: "parent" } });
      expect(g.groups).toEqual([{ key: null, count: 2 }]);
      expect(JSON.stringify(g)).not.toContain(secret.id);
    }
    const own = await rest(keys.get(owner)!, "POST", "/api/v1/records/query", { board: "jobs", where: { op: "eq", left: { attr: "parent" }, right: secret.id } });
    expect(titles(own.json.records)).toEqual(["Under Falcon"]);
  });

  it("links, children and parents of a readable record omit the private ones", async () => {
    for (const key of [keys.get(outsider)!, keys.get(admin)!]) {
      const r = await rest(key, "GET", `/api/v1/records/${open.displayId}`);
      expect(r.json.links.rel).toEqual([]);
      expect(r.json.children).toEqual([]);
      const o = await tool(key, "get_record", { record: orphan.id });
      expect(o.data.parentId).toBeNull();
      const list = await rest(key, "GET", "/api/v1/records?board=jobs");
      expect(list.json.records.find((x: { id: string }) => x.id === orphan.id).parentId).toBeNull();
      expect(r.text + o.text + list.text).not.toContain(secret.id);
      expect(r.text).not.toContain(secretChild.id);
    }
    const own = await rest(keys.get(owner)!, "GET", `/api/v1/records/${open.displayId}`);
    expect(own.json.links.rel.map((l: { id: string }) => l.id)).toEqual([secret.id]);
    expect(own.json.children.map((l: { id: string }) => l.id)).toEqual([secretChild.id]);
    expect((await rest(keys.get(owner)!, "GET", `/api/v1/records/${orphan.id}`)).json.parentId).toBe(secret.id);
  });

  it("every write against a private record answers the same 404 as a missing one, never forbidden, never a hint", async () => {
    await everyNonReader(async (label, key) => {
      const probes: Array<[string, string, (id: string) => string, unknown]> = [
        ["PATCH", "update", (id) => `/api/v1/records/${id}`, { title: "x" }],
        ["PATCH", "update bad field", (id) => `/api/v1/records/${id}`, { values: { nope: 1 } }],
        ["PATCH", "update stale", (id) => `/api/v1/records/${id}`, { title: "x", expected_version: 99 }],
        ["POST", "move stage", (id) => `/api/v1/records/${id}/move`, { stage: "done" }],
        ["POST", "move stage bad", (id) => `/api/v1/records/${id}/move`, { stage: "done", status_field: "nope" }],
        ["POST", "move board", (id) => `/api/v1/records/${id}/move`, { board: "jobs" }],
        ["POST", "link", (id) => `/api/v1/records/${id}/links`, { field: "rel", target: open.id }],
        ["POST", "link bad field", (id) => `/api/v1/records/${id}/links`, { field: "nope", target: open.id }],
        ["POST", "comment", (id) => `/api/v1/records/${id}/comments`, { body: "hi" }],
        ["POST", "archive", (id) => `/api/v1/records/${id}/archive`, undefined],
        ["POST", "restore", (id) => `/api/v1/records/${id}/restore`, undefined],
      ];
      for (const [method, what, path, body] of probes) {
        const ghost = await rest(key, method, path(GHOST), body);
        const hit = await rest(key, method, path(secret.id), body);
        expect(ghost.status, `${label} ${what} (ghost)`).toBe(404);
        expect(hit.status, `${label} ${what}`).toBe(404);
        expect(hit.text, `${label} ${what}`).toBe(ghost.text);
      }
      const ghostLink = await rest(key, "POST", `/api/v1/records/${open.id}/links`, { field: "rel", target: GHOST });
      const privLink = await rest(key, "POST", `/api/v1/records/${open.id}/links`, { field: "rel", target: secret.displayId });
      if (label === "member" || label === "admin") {
        expect(privLink.status, label).toBe(404);
        expect(privLink.text).toBe(ghostLink.text);
        const unlink = await rest(key, "DELETE", `/api/v1/records/${open.id}/links?field=rel&target=${secret.id}`);
        expect(unlink.text).toBe((await rest(key, "DELETE", `/api/v1/records/${open.id}/links?field=rel&target=${GHOST}`)).text);
        const viaUpdate = await rest(key, "PATCH", `/api/v1/records/${open.id}`, { values: { rel: [secret.id] } });
        expect(viaUpdate.text).toBe((await rest(key, "PATCH", `/api/v1/records/${open.id}`, { values: { rel: [GHOST] } })).text);
      }
      const underGhost = await rest(key, "POST", "/api/v1/records", { board: "jobs", title: "x", parent: GHOST });
      const underPriv = await rest(key, "POST", "/api/v1/records", { board: "jobs", title: "x", parent: secret.id });
      expect(underPriv.text, label).toBe(underGhost.text);
      const onGhost = await rest(key, "POST", "/api/v1/records", { board: "no_such_board", title: "x" });
      const onPriv = await rest(key, "POST", "/api/v1/records", { board: priv.key, title: "x" });
      expect(onPriv.status, label).toBe(404);
      expect(onPriv.text, label).toBe(onGhost.text);
    });
  });

  it("MCP write tools answer the same text for a private record as for a missing one", async () => {
    await everyNonReader(async (label, key) => {
      const calls: Array<[string, (r: string) => Record<string, unknown>]> = [
        ["update_record", (r) => ({ record: r, title: "x" })],
        ["move_record_stage", (r) => ({ record: r, stage: "done" })],
        ["move_record_board", (r) => ({ record: r, board: "jobs" })],
        ["link_records", (r) => ({ record: r, field: "nope", target: open.id })],
        ["unlink_records", (r) => ({ record: r, field: "rel", target: open.id })],
        ["comment_on_record", (r) => ({ record: r, body: "hi" })],
        ["archive_record", (r) => ({ record: r })],
      ];
      for (const [name, args] of calls) {
        const ghost = await tool(key, name, args(GHOST));
        const hit = await tool(key, name, args(secret.displayId));
        expect(hit.isError, `${label} ${name}`).toBe(true);
        expect(hit.text, `${label} ${name}`).toBe(ghost.text);
        expect(hit.text).toBe(`not_found: ${NOT_FOUND_TEXT}`);
      }
    });
  });

  it("describe_workspace names no private board, and nothing of the owner's is changed by the probes", async () => {
    await everyNonReader(async (label, key) => {
      const d = await tool(key, "describe_workspace");
      expect(JSON.stringify(d.data), label).not.toContain(priv.key);
    });
    const r = await rest(keys.get(owner)!, "GET", `/api/v1/records/${secret.id}`);
    expect(r.json).toMatchObject({ title: "Project Falcon", version: 1, archivedAt: null, values: { note: "classified", status: "todo" } });
    // A guest or agent with no board at all sees no type either.
    const g = await rest(keys.get(guest)!, "GET", "/api/v1/records?object_type=job");
    const ghostType = await rest(keys.get(guest)!, "GET", "/api/v1/records?object_type=no_such_type");
    expect(g.status).toBe(404);
    expect(g.text).toBe(ghostType.text);
  });

  it("describe_workspace names a folder only to somebody who arranges folders or reads a board in it", async () => {
    await withCommandTx(async (tx) => {
      for (const key of ["shared", "falcon_deal"]) await applyFolderOp(tx, seed.workspaceId, { op: "create_folder", key, name: key });
      for (const [folder, board] of [["shared", "jobs"], ["falcon_deal", priv.key]])
        await tx.execute(sql`UPDATE board SET folder_id = (SELECT id FROM board_folder WHERE key = ${folder}) WHERE key = ${board}`);
    });
    const jobs = (await withCommandTx((tx) => tx.execute(sql`SELECT id FROM board WHERE key = 'jobs'`)) as unknown as Array<{ id: string }>)[0]!.id;
    const inside = await makePrincipal(seed, { kind: "guest" });
    await addMember(seed, jobs, inside);
    const named = async (key: string) => [
      ...new Set([(await tool(key, "describe_workspace")).data, (await rest(key, "GET", "/api/v1/workspace")).json]
        .map((d) => d.folders.map((f: { key: string }) => f.key).sort().join())),
    ];
    expect(await named(keys.get(guest)!)).toEqual([""]);
    expect(await named(await keyFor(seed, inside))).toEqual(["shared"]);
    expect(await named(await keyFor(seed, owner))).toEqual(["falcon_deal,shared"]);
  });

  it("the raw MCP envelope for a private record matches a missing one byte for byte (modulo the rpc id)", async () => {
    const key = keys.get(admin)!;
    const strip = (t: string) => t.replace(/"id":\d+/, "");
    const a = await mcp(key, "tools/call", { name: "get_record", arguments: { record: secret.id } });
    const b = await mcp(key, "tools/call", { name: "get_record", arguments: { record: GHOST } });
    expect(strip(a.text)).toBe(strip(b.text));
  });
});
