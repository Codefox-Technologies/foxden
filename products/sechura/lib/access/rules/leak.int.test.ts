import { beforeAll, describe, expect, it } from "vitest";
import { applyNow } from "@/lib/changesets/proposals";
import { fieldHistory, recordActivity } from "@/lib/core/card/history";
import { attachFile, listFiles, readFile } from "@/lib/core/card/files";
import { listInbox } from "@/lib/core/inbox/inbox";
import { myWorkItems } from "@/lib/core/mywork/my-work";
import { groupCounts, groupSummaries, listRecordIds, listRecords } from "@/lib/core/query/list";
import { createRecord, moveRecordStage, updateRecord } from "@/lib/core/records/commands";
import { duplicateRecord } from "@/lib/core/records/duplicate";
import { getRecord } from "@/lib/core/records/read";
import { searchRecords } from "@/lib/core/search/search";
import type { Condition } from "@/lib/core/query/ast";
import { buildViewTable } from "@/lib/io/export";
import { resetDb } from "@/lib/test/db";
import { makeBoard, makeType, read, run } from "@/lib/test/factories";
import { withCommandTx } from "@/lib/db/tx";
import { drainJobs } from "@/lib/test/jobs";
import { keyFor, rest, tool } from "@/lib/test/api";
import type { Actor } from "@/lib/access/actor";
import { hitDetails } from "@/lib/ui/search-view";
import { hide, ids, rworld, type RWorld } from "./test-world";

/**
 * A record a rule leaves out is answered exactly like a missing one on every surface, and a hidden field
 * is absent everywhere, with the same answer as a field that doesn't exist. Participants keep their grant;
 * field rules apply to them too.
 */
let w: RWorld;
beforeAll(async () => {
  await resetDb();
  w = await rworld();
});

const list = (a: Actor, filter?: Condition, search?: string, boards = [w.jobs.id]) => read((tx) => listRecords(tx, a, { boardIds: boards, filter, search }));
const HIDDEN = ["rate", "internal", "total", "auditor", "docs"];

describe("record rules: only restrict, never touch a participant's grant", () => {
  it("lists and counts: Mo reads North jobs plus those he is named on; Owen (the board's owner) North only", async () => {
    expect(ids((await list(w.mo)).rows)).toEqual(ids([w.j1, w.j3, w.j4]));
    expect(ids((await list(w.owen)).rows)).toEqual(ids([w.j1]));
    for (const a of [w.seed.admin, w.fi, w.gus, w.agent]) expect(ids((await list(a)).rows)).toEqual(ids([w.j1, w.j2, w.j3, w.j4]));
    expect((await read((tx) => listRecordIds(tx, w.mo, { boardIds: [w.jobs.id] }, 100))).total).toBe(3);
    const counts = await read((tx) => groupCounts(tx, w.mo, { boardIds: [w.jobs.id] }, { field: "region" }));
    expect(counts).toEqual([{ key: "North", count: 1 }, { key: "South", count: 2 }]);
  });

  it("get is not_found, exactly like a record that doesn't exist", async () => {
    await expect(read((tx) => getRecord(tx, w.mo, w.j2.id))).rejects.toMatchObject({ code: "not_found" });
    await expect(read((tx) => getRecord(tx, w.owen, w.j3.id))).rejects.toMatchObject({ code: "not_found" });
    await expect(read((tx) => getRecord(tx, w.mo, "01900000-0000-7000-8000-000000000000"))).rejects.toMatchObject({ code: "not_found" });
    expect((await read((tx) => getRecord(tx, w.mo, w.j3.id))).record.title).toBe("Job three");
  });

  it("a readable record's links and project lists omit what the rule leaves out", async () => {
    const p1 = await read((tx) => getRecord(tx, w.mo, w.p1.id));
    expect(p1.links.jobs!.map((l) => l.title)).toEqual(["Job one"]);
    const mine = await list(w.mo, { op: "contains", left: { field: "jobs" }, right: w.j2.id }, undefined, [w.projects.id]);
    expect(mine.rows).toEqual([]);
  });

  it("writes: a change can't move a record out of the writer's reach, and a hidden record is not_found", async () => {
    await expect(run(w.mo, (ctx) => updateRecord(ctx, { recordId: w.j1.id, set: { region: "South" } }))).rejects.toMatchObject({ code: "forbidden" });
    await expect(run(w.mo, (ctx) => createRecord(ctx, { board: "jobs", title: "South job", values: { region: "South" } }))).rejects.toMatchObject({ code: "forbidden" });
    await expect(run(w.mo, (ctx) => updateRecord(ctx, { recordId: w.j2.id, set: { note: "x" } }))).rejects.toMatchObject({ code: "not_found" });
    // His own (participant) record stays his to change, though the rule doesn't admit it.
    await run(w.mo, (ctx) => updateRecord(ctx, { recordId: w.j3.id, set: { note: "charlie 2" } }));
  });
});

describe("field rules: a hidden field is absent everywhere, participants included", () => {
  it("values: never a key in a list, a get or a command's result", async () => {
    for (const r of (await list(w.mo)).rows) for (const k of HIDDEN) expect(r.values).not.toHaveProperty(k);
    for (const r of (await list(w.gus)).rows) for (const k of HIDDEN) expect(r.values).not.toHaveProperty(k);
    const g = await read((tx) => getRecord(tx, w.mo, w.j4.id)); // a participant through the hidden field itself
    for (const k of HIDDEN) expect(g.record.values).not.toHaveProperty(k);
    const mine = await run(w.mo, (ctx) => updateRecord(ctx, { recordId: w.j1.id, set: { note: "alpha 2" } }));
    for (const k of HIDDEN) expect(mine.values).not.toHaveProperty(k);
    const fi = await read((tx) => getRecord(tx, w.fi, w.j1.id));
    expect(fi.record.values).toMatchObject({ rate: 1000, internal: "zulu secret", total: 20 }); // formulas read money in major units
  });

  it("filters, sorts and groups on a hidden field are refused exactly like an unknown field", async () => {
    const unknown = await list(w.mo, { op: "gt", left: { field: "nope" }, right: 1 }).catch((e) => e);
    expect(unknown).toMatchObject({ code: "validation" });
    for (const f of ["rate", "total", "internal"]) {
      const e = await list(w.mo, { op: "is_not_empty", left: { field: f } }).catch((x) => x);
      expect(e).toMatchObject({ code: "validation", message: `"${f}" isn't a field of Job.` });
      await expect(read((tx) => listRecords(tx, w.mo, { boardIds: [w.jobs.id], sort: [{ operand: { field: f }, dir: "asc" }] }))).rejects.toMatchObject({ code: "validation" });
      await expect(read((tx) => groupCounts(tx, w.mo, { boardIds: [w.jobs.id] }, { field: f }))).rejects.toMatchObject({ code: "validation" });
    }
    // A summary of a hidden field is simply not there (summaries skip what doesn't fit).
    const s = await read((tx) => groupSummaries(tx, w.mo, { boardIds: [w.jobs.id] }, { field: "region" }, { sum: ["rate", "hours"], stats: [{ key: "rate", agg: "max" }] }));
    for (const g of s) { expect(g.sums).not.toHaveProperty("rate"); expect(g.stats ?? {}).not.toHaveProperty("rate:max"); }
    // Fi filters on it freely.
    expect(ids((await list(w.fi, { op: "gt", left: { field: "rate" }, right: 2500 })).rows)).toEqual(ids([w.j3, w.j4]));
  });

  it("search: no match on, and no snippet from, a hidden field; no hit from a hidden record", async () => {
    expect((await list(w.mo, undefined, "zulu")).rows).toEqual([]);
    expect((await list(w.fi, undefined, "zulu")).rows.map((r) => r.title)).toEqual(["Job one"]);
    expect((await read((tx) => searchRecords(tx, w.mo, { q: "zulu" }))).total).toBe(0);
    expect((await read((tx) => searchRecords(tx, w.mo, { q: "bravo" }))).total).toBe(0);
    const fi = await read((tx) => searchRecords(tx, w.fi, { q: "zulu" }));
    expect(fi.hits.map((h) => h.snippet?.fieldKey)).toEqual(["internal"]);
  });

  it("search: the face on a result is never the person of a hidden field", async () => {
    const t = await makeType(w.seed, "case", "CAS", [{ key: "reporter", name: "Reporter", type: "person" }]);
    await makeBoard(w.seed, t.id, "cases");
    await run(w.seed.admin, (ctx) => createRecord(ctx, { board: "cases", title: "Xylophone complaint", values: { reporter: w.owen.principal.id } }));
    await applyNow(w.seed.admin, { operations: [hide("no_reporter", "reporter", "case")] as never });
    const face = async (a: Actor) => read(async (tx) => [...(await hitDetails(tx, a, (await searchRecords(tx, a, { q: "xylophone" })).hits)).values()].map((d) => d.person));
    expect(await face(w.fi)).toEqual(["Owen"]);
    expect(await face(w.mo)).toEqual([null]);
  });

  it("history: a hidden field's changes are omitted, not masked; its own history is refused like an unknown field", async () => {
    await run(w.seed.admin, (ctx) => updateRecord(ctx, { recordId: w.j1.id, set: { rate: 1100 } }));
    await run(w.seed.admin, (ctx) => updateRecord(ctx, { recordId: w.j1.id, set: { rate: 1200, note: "alpha 3" } }));
    const mo = await read((tx) => recordActivity(tx, w.mo, w.j1.id));
    const changed = mo.entries.flatMap((e) => e.changes.map((c) => ("field" in c ? c.field : c.attr)));
    for (const k of HIDDEN) expect(changed).not.toContain(k);
    expect(changed).toContain("note");
    expect(JSON.stringify(mo)).not.toContain("1100");
    await expect(read((tx) => fieldHistory(tx, w.mo, w.j1.id, "rate"))).rejects.toMatchObject({ code: "validation", message: `"rate" isn't a field of Job.` });
    const fi = await read((tx) => fieldHistory(tx, w.fi, w.j1.id, "rate"));
    expect(fi.entries.length).toBeGreaterThanOrEqual(2);
  });

  it("writes: a hidden field is refused like an unknown one; a read-only one by name", async () => {
    const unknownField = await run(w.mo, (ctx) => updateRecord(ctx, { recordId: w.j1.id, set: { nope: 1 } })).catch((e) => e);
    const hidden = await run(w.mo, (ctx) => updateRecord(ctx, { recordId: w.j1.id, set: { rate: 1 } })).catch((e) => e);
    expect(hidden).toMatchObject({ code: "validation", message: `"rate" isn't a field of Job.` });
    expect(unknownField.message).toBe(`"nope" isn't a field of Job.`);
    await expect(run(w.mo, (ctx) => createRecord(ctx, { board: "jobs", title: "x", values: { region: "North", internal: "y" } }))).rejects.toMatchObject({ code: "validation" });
    await expect(run(w.mo, (ctx) => updateRecord(ctx, { recordId: w.j1.id, set: { code: "C9" } }))).rejects.toMatchObject({ code: "forbidden", message: "Code is read-only for you." });
    await expect(run(w.mo, (ctx) => updateRecord(ctx, { recordId: w.j1.id, clear: ["code"] }))).rejects.toMatchObject({ code: "forbidden" });
    await run(w.seed.admin, (ctx) => updateRecord(ctx, { recordId: w.j1.id, set: { code: "C2" } }));
    await run(w.gus, (ctx) => updateRecord(ctx, { recordId: w.j1.id, set: { code: "C3" } }));
  });

  it("a duplicate by Mo copies only what he may set, and says so", async () => {
    const d = await run(w.mo, (ctx) => duplicateRecord(ctx, { recordId: w.j1.id }));
    expect(d.cleared).toContain("Code");
    const copy = await read((tx) => getRecord(tx, w.fi, d.record.id));
    expect(copy.record.values).toMatchObject({ region: "North", rate: null, internal: null, code: null });
  });

  it("stage entry rules that read a hidden field refuse the mover, whatever its value", async () => {
    await applyNow(w.seed.admin, { operations: [{ op: "update_stage", objectType: "job", field: "status", key: "done", set: { entryRule: { op: "gt", left: { field: "rate" }, right: 0 } } }] });
    await expect(run(w.mo, (ctx) => moveRecordStage(ctx, { recordId: w.j1.id, statusField: "status", stage: "done" }))).rejects.toMatchObject({ code: "stage_entry_rule" });
    await run(w.fi, (ctx) => moveRecordStage(ctx, { recordId: w.j1.id, statusField: "status", stage: "done" }));
    await run(w.fi, (ctx) => moveRecordStage(ctx, { recordId: w.j1.id, statusField: "status", stage: "open" }));
    await applyNow(w.seed.admin, { operations: [{ op: "update_stage", objectType: "job", field: "status", key: "done", set: { entryRule: null } }] });
  });

  it("files in a hidden file field: not listed, not_found by id, not attachable", async () => {
    const upload = { name: "rates.pdf", contentType: "application/pdf", bytes: new TextEncoder().encode("%PDF secret rates") };
    const f = await run(w.seed.admin, (ctx) => attachFile(ctx, { recordId: w.j1.id, field: "docs", upload }));
    const plain = await run(w.seed.admin, (ctx) => attachFile(ctx, { recordId: w.j1.id, upload: { ...upload, name: "card.pdf" } }));
    expect((await read((tx) => listFiles(tx, w.mo, w.j1.id))).map((x) => x.name)).toEqual(["card.pdf"]);
    await expect(read((tx) => readFile(tx, w.mo, f.id))).rejects.toMatchObject({ code: "not_found" });
    expect((await read((tx) => readFile(tx, w.mo, plain.id))).name).toBe("card.pdf");
    await expect(run(w.mo, (ctx) => attachFile(ctx, { recordId: w.j1.id, field: "docs", upload }))).rejects.toMatchObject({ code: "validation", message: `"docs" isn't a field of Job.` });
    expect((await read((tx) => listFiles(tx, w.fi, w.j1.id))).map((x) => x.name).sort()).toEqual(["card.pdf", "rates.pdf"]);
  });

  it("notifications and My Work never tell of a hidden field: no 'assigned' through it, no item named by it", async () => {
    const j5 = await run(w.seed.admin, (ctx) => createRecord(ctx, { board: "jobs", title: "Job five", values: { region: "South" } }));
    await run(w.seed.admin, (ctx) => updateRecord(ctx, { recordId: j5.id, set: { auditor: w.mo.principal.id } }));
    await run(w.seed.admin, (ctx) => updateRecord(ctx, { recordId: w.j2.id, set: { auditor: w.fi.principal.id } }));
    await drainJobs();
    // Job three's Owner (visible) told him at creation; job four's and job five's Auditor (hidden) never do.
    const mo = await read((tx) => listInbox(tx, w.mo));
    expect(mo.items.filter((i) => i.kind === "assigned").map((i) => i.recordId)).toEqual([w.j3.id]);
    const fi = await read((tx) => listInbox(tx, w.fi));
    expect(fi.items.some((i) => i.kind === "assigned" && i.recordId === w.j2.id)).toBe(true);
    // Mo still READS job five (a participant), but My Work doesn't list it: only the hidden field names him.
    expect((await read((tx) => getRecord(tx, w.mo, j5.id))).record.title).toBe("Job five");
    const work = await read((tx) => myWorkItems(tx, w.mo));
    expect(work.items.map((i) => i.recordId)).toContain(w.j3.id);
    expect(work.items.map((i) => i.recordId)).not.toContain(j5.id);
    expect(work.items.map((i) => i.recordId)).not.toContain(w.j4.id);
    // Owner (a visible participant field) does notify.
    const j6 = await run(w.seed.admin, (ctx) => createRecord(ctx, { board: "jobs", title: "Job six", values: { region: "South" } }));
    await run(w.seed.admin, (ctx) => updateRecord(ctx, { recordId: j6.id, set: { owner: w.mo.principal.id } }));
    await drainJobs();
    expect((await read((tx) => listInbox(tx, w.mo))).items.filter((i) => i.kind === "assigned").map((i) => i.recordId)).toEqual([j6.id, w.j3.id]);
  });

  it("exports: no hidden column, no hidden record", async () => {
    const t = await buildViewTable(w.mo, { board: "jobs", view: { filter: null, sort: [{ operand: { attr: "number" }, dir: "asc" }], groupBy: null, columns: ["number", "title", "region", "rate", "internal", "code", "total"] } });
    expect(t.headers).toEqual(["ID", "Title", "Region", "Code"]);
    expect(t.rows.map((r) => r[1])).toEqual(expect.arrayContaining(["Job one", "Job three", "Job four"]));
    expect(t.rows.map((r) => r[1])).not.toContain("Job two");
    expect(JSON.stringify(t)).not.toMatch(/zulu|yankee|1100|2000/);
    const all = await buildViewTable(w.mo, { board: "jobs", view: { filter: null, sort: [], groupBy: null, columns: [] } });
    for (const h of ["Rate", "Internal", "Total", "Auditor", "Docs"]) expect(all.headers).not.toContain(h);
  });
});

describe("REST and MCP go through the same decision", () => {
  it("describe_workspace leaves hidden fields out and marks read-only ones", async () => {
    const key = await keyFor(w.seed, w.mo);
    const r = await rest(key, "GET", "/api/v1/workspace");
    const job = r.json.objectTypes.find((t: { key: string }) => t.key === "job");
    const keys = job.fields.map((f: { key: string }) => f.key);
    for (const k of HIDDEN) expect(keys).not.toContain(k);
    expect(job.fields.find((f: { key: string }) => f.key === "code").readOnly).toBe(true);
    const fiKey = await keyFor(w.seed, w.fi);
    const fj = (await rest(fiKey, "GET", "/api/v1/workspace")).json.objectTypes.find((t: { key: string }) => t.key === "job");
    expect(fj.fields.map((f: { key: string }) => f.key)).toContain("rate");
  });

  it("REST and MCP reads: no hidden value, no hidden record; writes refused as in the app", async () => {
    const key = await keyFor(w.seed, w.mo);
    const one = await rest(key, "GET", `/api/v1/records/${w.j1.id}`);
    expect(one.status).toBe(200);
    expect(JSON.stringify(one.json)).not.toMatch(/zulu|"rate"|"internal"|"total"/);
    expect((await rest(key, "GET", `/api/v1/records/${w.j2.id}`)).status).toBe(404);
    const got = await tool(key, "get_record", { record: w.j1.id });
    expect(JSON.stringify(got)).toContain("Job one");
    expect(JSON.stringify(got)).not.toMatch(/zulu|"rate"/);
    expect(JSON.stringify(await tool(key, "get_record", { record: w.j2.id }))).toContain("not_found");
    const found = await tool(key, "query_records", { board: "jobs", where: { op: "gt", left: { field: "rate" }, right: 0 } });
    expect(JSON.stringify(found)).toContain("isn't a field");
    const upd = await tool(key, "update_record", { record: w.j1.id, values: { rate: 5 } });
    expect(JSON.stringify(upd)).toContain("isn't a field");
    const rules = await tool(key, "list_access_rules", {});
    expect(JSON.stringify(rules)).not.toMatch(/no_rate|no_internal|"rate"/);
    expect(JSON.stringify(rules)).toContain("north_only");
  });
});

describe("a role bundle keeps its limits on someone suspended", () => {
  it("they stay in it when it is saved again, and can't be added to another", async () => {
    const { sql } = await import("drizzle-orm");
    const { makePrincipal } = await import("@/lib/test/factories");
    const zed = await makePrincipal(w.seed, { name: "Zed" });
    const email = zed.principal.email!;
    await applyNow(w.seed.admin, { operations: [{ op: "create_role_bundle", key: "limited", name: "Limited", capabilities: ["records.read"], members: [email] }] });
    await withCommandTx((tx) => tx.execute(sql`UPDATE principal SET deactivated_at = now() WHERE id = ${zed.principal.id}`));
    await applyNow(w.seed.admin, { operations: [{ op: "update_role_bundle", key: "limited", set: { name: "Limited still", members: [email] } }] });
    const caps = await read((tx) => tx.execute(sql`SELECT bundle_capabilities AS c FROM principal WHERE id = ${zed.principal.id}`));
    expect((caps as unknown as Array<{ c: string[] }>)[0]!.c).toEqual(["records.read"]);
    await expect(applyNow(w.seed.admin, { operations: [{ op: "create_role_bundle", key: "other", name: "Other", members: [email] }] })).rejects.toMatchObject({ code: "validation" });
  });
});

describe("the app's pages lay out only what the reader may see", () => {
  it("board page: no hidden column; a view that sorts by one isn't offered; a URL filter on one falls back", async () => {
    const { createView } = await import("@/lib/core/views/commands");
    const { loadBoardPage } = await import("@/lib/ui/board-data");
    const { loadRecordCard } = await import("@/lib/ui/record-card");
    await withCommandTx((tx) => createView(tx, w.seed.system, {
      board: "jobs", key: "by_rate", name: "By rate", kind: "table",
      definition: { filter: null, sort: [{ operand: { field: "rate" }, dir: "desc" }], groupBy: null, columns: ["number", "title", "rate", "region"] },
    }));
    await withCommandTx((tx) => createView(tx, w.seed.system, {
      board: "jobs", key: "plain", name: "Plain", kind: "table",
      definition: { filter: null, sort: [], groupBy: null, columns: ["number", "title", "rate", "internal", "region", "code"] },
    }));
    const mo = await read((tx) => loadBoardPage(tx, w.mo, "jobs", { view: "by_rate" }));
    expect(mo.views.map((v) => v.key)).not.toContain("by_rate");
    expect(mo.notice).toContain("can't see");
    expect(mo.view.definition.columns).not.toContain("rate");
    for (const k of HIDDEN) expect(mo.defs.fields.map((f) => f.key)).not.toContain(k);
    expect(mo.defs.fields.find((f) => f.key === "code")!.readOnly).toBe(true);
    for (const r of mo.table!.rows) for (const k of HIDDEN) expect(r.values).not.toHaveProperty(k);
    const url = await read((tx) => loadBoardPage(tx, w.mo, "jobs", { view: "plain", f: Buffer.from(JSON.stringify({ op: "gt", left: { field: "rate" }, right: 0 })).toString("base64url") }));
    expect(url.view.key).toBe("plain");
    expect(url.state.filter).toBeNull();
    const fi = await read((tx) => loadBoardPage(tx, w.fi, "jobs", { view: "by_rate" }));
    expect(fi.view.key).toBe("by_rate");
    expect(fi.defs.fields.map((f) => f.key)).toContain("rate");
    const card = await read((tx) => loadRecordCard(tx, w.mo, w.j4.id));
    for (const k of HIDDEN) expect(card.defs.fields.map((f) => f.key)).not.toContain(k);
    expect(JSON.stringify(card)).not.toMatch(/4000/);
  });

  // A reader saves the view as they see it; what they couldn't see stays as it was.
  it("a reader denied a column saves a sort on a shared view: that column, its width and its footer stay for everyone", async () => {
    const { createView } = await import("@/lib/core/views/commands");
    const { loadBoardPage } = await import("@/lib/ui/board-data");
    const { saveView } = await import("@/lib/ui/views");
    const { definitionFrom } = await import("@/lib/ui/view-state");
    const { getProposal, approveProposal, applyProposal } = await import("@/lib/changesets/proposals");
    await withCommandTx((tx) => createView(tx, w.seed.system, {
      board: "jobs", key: "rated", name: "Rated", kind: "table",
      definition: { filter: null, sort: [], groupBy: null, columns: ["number", "title", "rate", "note"], widths: { rate: 222, note: 150 }, summaries: { rate: "sum" } },
    }));
    const page = await read((tx) => loadBoardPage(tx, w.mo, "jobs", { view: "rated", s: "a.title.asc" }));
    expect(page.view.definition.columns).toEqual(["number", "title", "note"]);
    const sent = await saveView(w.mo, { board: "jobs", key: "rated", name: "Rated", kind: "table", definition: definitionFrom(page.state, page.view.definition) });
    const id = sent.details!.proposalId as string;
    const p = await getProposal(w.owen, id);
    const approved = await approveProposal(w.owen, { proposalId: id, version: p.version, hash: p.hash });
    await applyProposal(w.owen, { proposalId: id, version: approved.version });
    const fi = await read((tx) => loadBoardPage(tx, w.fi, "jobs", { view: "rated" }));
    expect(fi.view.definition).toMatchObject({
      sort: [{ operand: { attr: "title" }, dir: "asc" }], columns: ["number", "title", "rate", "note"], widths: { rate: 222, note: 150 }, summaries: { rate: "sum" },
    });
  });

  // A form's own wording for a question is configuration about that field.
  it("a form's label and help for a hidden question don't reach the reader, on any tab of the board", async () => {
    const { createView } = await import("@/lib/core/views/commands");
    const { loadBoardPage } = await import("@/lib/ui/board-data");
    await withCommandTx((tx) => createView(tx, w.seed.system, {
      board: "jobs", key: "intake", name: "Intake", kind: "form",
      definition: { filter: null, sort: [], groupBy: null, columns: ["title"], form: {
        fields: ["note", "rate"], heading: "Ask", intro: "", titleLabel: "Title", submitLabel: "Send", thanks: "Thanks",
        labels: { rate: "Day rate (Xenon tier)", note: "Anything else" }, help: { rate: "Quote the Xenon margin" } } },
    }));
    for (const view of ["intake", "plain"]) {
      const mo = await read((tx) => loadBoardPage(tx, w.mo, "jobs", { view }));
      const form = mo.views.find((v) => v.key === "intake")!.definition.form!;
      expect(form.fields).toEqual(["note"]);
      expect(form.labels).toEqual({ note: "Anything else" });
      expect(JSON.stringify(mo)).not.toMatch(/Xenon/);
    }
    const fi = await read((tx) => loadBoardPage(tx, w.fi, "jobs", { view: "intake" }));
    expect(fi.view.definition.form!.labels!.rate).toBe("Day rate (Xenon tier)");
  });
});
