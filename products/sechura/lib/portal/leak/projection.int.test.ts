import { beforeEach, describe, expect, it } from "vitest";
import { commentOnRecord } from "@/lib/core/card/comments";
import { deleteComment } from "@/lib/core/card/updates";
import { archiveRecord, linkRecords, moveRecordBoard, restoreRecord, unlinkRecords, updateRecord } from "@/lib/core/records/commands";
import type { Id } from "@/lib/core/types";
import { withCommandTx } from "@/lib/db/tx";
import { applyNow } from "@/lib/changesets/proposals";
import { requestApproval } from "@/lib/core/approvals/approvals";
import { setPortalEnabled } from "../auth/settings";
import { adminSql } from "@/lib/test/db";
import { defsOf, makeBoard, makeType, run } from "@/lib/test/factories";
import { configure, fid, forceAccount, portalView, setAccount } from "../test-support";
import { asPortal, DATA_TABLES, dataRowCount, drainJobs, leakViolations, rec, recAcross, richWorld, seenAs, sqlState, STRANGER, type Rich } from "./support";

/**
 * What each account reads as wl_portal after real commands and change sets, judged against the base tables
 * by `leakViolations` after every step, not only at the end.
 */

let w: Rich;
beforeEach(async () => { w = await richWorld(); }, 120_000);

const edit = (id: Id, set: Record<string, unknown>, title?: string) => run(w.seed.admin, (ctx) => updateRecord(ctx, { recordId: id, set, ...(title ? { title } : {}) }));
const comment = (recordId: Id, body: string, visibility: "client" | "internal") =>
  withCommandTx((tx) => commentOnRecord({ tx, actor: w.seed.admin }, { recordId, body, visibility }));
/** No violation now, and none once every queued calculation and rebuild has run. */
async function clean(step: string): Promise<void> {
  expect([step, await leakViolations(w.seed.workspaceId)]).toEqual([step, []]);
  await drainJobs();
  expect([`${step} (settled)`, await leakViolations(w.seed.workspaceId)]).toEqual([`${step} (settled)`, []]);
}
/** Acme's contacts asked to approve `recordId` (CP's `client` approver; the portal on, jobs taking approvals). */
async function askAcme(recordId: Id): Promise<void> {
  const admin = { ...w.seed.admin, recentAuth: true };
  await withCommandTx((tx) => setPortalEnabled(tx, admin, true));
  await configure(admin, { op: "set_board_portal", board: "jobs", set: { actions: ["comment", "approve"] } });
  await applyNow(admin, { operations: [{ op: "create_approval_policy", key: "acme_ok", name: "Acme sign-off", objectType: "job", definition: {
    steps: [{ key: "client", name: "Client", approvers: [{ by: "client" }] }], timeout: { amount: 3, unit: "days" },
    remindAfter: { amount: 1, unit: "days" }, escalateAfter: { amount: 2, unit: "days" }, escalateTo: [{ by: "role", role: "admin" }] } } as never] });
  await withCommandTx((tx) => requestApproval(tx, admin, { recordId, policy: "acme_ok" }));
}
const titlesSeenBy = async (account: Id) => (await seenAs({ account, workspace: w.seed.workspaceId })).portal_record.map((r) => r.title as string).sort();
/** The visible history of one field of one record, as [before, after] pairs. */
const sidesOf = async (account: Id, record: Id, field: Id) => (await seenAs({ account, workspace: w.seed.workspaceId })).portal_event_field
  .filter((e) => e.record_id === record && e.field_id === field).map((e) => [e.before, e.after]);

describe("a busy workspace, judged after every step", () => {
  it("two accounts, a catalogue held by two boards, internal and second boards, orphans, comments, cross-account edges: nothing any account reads is untrue of the base tables", async () => {
    // A marker no id, timestamp or number can contain, in a field the catalogue exposes.
    await configure(w.seed.admin, { op: "create_field", objectType: "product", key: "sku", name: "SKU", type: "text" });
    await configure(w.seed.admin, { op: "set_board_portal", board: "catalogue", set: { fields: ["price", "sku"] } });
    const sa = await rec(w, "sites", "Acme HQ", { address: "1 Acme Way" }, w.a);
    const sb = await rec(w, "sites", "Bolt depot", { address: "9 Bolt Rd" }, w.b);
    const p1 = await rec(w, "catalogue", "Deep clean", { price: 120, cost: 40, listed: true }, null);
    const p2 = await rec(w, "catalogue", "Windows", { price: 30, cost: 10, listed: true }, null);
    const p3 = await rec(w, "catalogue", "Unlisted", { price: 999, sku: "UNLISTED-SKU-QXJ", listed: false }, null);
    await clean("catalogue and sites");
    const ja1 = await rec(w, "jobs", "Acme job 1", { client_visible: true, notes: "a1", secret: "SECRET-A1", hours: 2, site: [sa], products: [p1] }, w.a);
    const ja2 = await rec(w, "jobs", "Acme hidden", { client_visible: false, notes: "HIDDEN-A2", secret: "SECRET-A2", hours: 5, site: [sa] }, w.a);
    const jb1 = await rec(w, "jobs", "Bolt job 1", { client_visible: true, notes: "BOLT-B1", secret: "SECRET-B1", hours: 11, site: [sb], products: [p1, p2] }, w.b);
    const ja3 = await rec(w, "jobs_internal", "Acme internal", { client_visible: true, notes: "INTERNAL-A3", hours: 7, site: [sa] }, w.a);
    const ja4 = await rec(w, "jobs2", "Acme on jobs2", { client_visible: true, notes: "a4", hours: 1, site: [sa] }, w.a);
    await rec(w, "jobs", "Nobody's job", { client_visible: true, notes: "ORPHAN", products: [p2] }, null);
    await clean("jobs");
    // The projection must hold whatever the same-account rule says, so the forbidden edge is forced.
    const ja5 = await recAcross(w, "jobs", "Acme at Bolt's depot", { client_visible: true, notes: "a5", hours: 4, site: [sb], related: [jb1, ja1] }, w.a, w.b);
    await edit(jb1, { related: [ja1] });
    await rec(w, "orders", "Bolt order", { ref: "B-1", products: [p2, p3] }, w.b);
    await rec(w, "orders", "Acme order", { ref: "A-1", products: [p3] }, w.a);
    await clean("cross-account edges and orders");
    await comment(ja1, "for Acme", "client");
    await comment(ja1, "INTERNAL-NOTE about Acme", "internal");
    await comment(jb1, "for Bolt", "client");
    const hiddenNote = await comment(ja2, "for Acme, once it shows", "client");
    await clean("comments");
    await edit(ja1, { notes: "a1 v2", secret: "SECRET-A1 v2", hours: 3 }, "Acme job 1 renamed");
    await edit(ja1, { client_visible: false });
    await clean("untick");
    await edit(ja1, { client_visible: true });
    await run(w.seed.admin, (ctx) => moveRecordBoard(ctx, { recordId: ja4, toBoard: "jobs" }));
    await run(w.seed.admin, (ctx) => moveRecordBoard(ctx, { recordId: ja3, toBoard: "jobs2" }));
    await clean("retick and board moves");
    await forceAccount(w.seed, jb1, w.a.id); // Leaves a cross-account site edge, which the rule refuses
    await setAccount(w.seed, ja5, w.b.id);
    await clean("account moves");
    await run(w.seed.admin, (ctx) => unlinkRecords(ctx, { recordId: ja1, field: "products", targetId: p1 }));
    await edit(p2, { listed: false });
    await clean("catalogue unlink and an unlisted reference row");
    await run(w.seed.admin, (ctx) => archiveRecord(ctx, { recordId: ja2 }));
    await run(w.seed.admin, (ctx) => restoreRecord(ctx, { recordId: ja2 }));
    await edit(ja2, { client_visible: true });
    await withCommandTx((tx) => deleteComment({ tx, actor: w.seed.admin }, { commentId: hiddenNote.id }));
    await clean("archive, restore, show, delete a comment");
    await configure(w.seed.admin, { op: "set_board_portal", board: "jobs", set: { fields: ["notes", "status", "site", "products", "unit_price"] } });
    await clean("a field-exposure change through the switch");
    await configure(w.seed.admin, { op: "set_board_portal", board: "catalogue", set: { enabled: false } });
    await clean("the catalogue's portal off");

    // Nothing internal reached anyone, whatever moved where.
    for (const account of [w.a.id, w.b.id]) {
      const all = JSON.stringify(await seenAs({ account, workspace: w.seed.workspaceId }));
      for (const marker of ["SECRET-", "INTERNAL-NOTE", "ORPHAN", "Unlisted", "UNLISTED-SKU-QXJ"]) expect([account, marker, all.includes(marker)]).toEqual([account, marker, false]);
    }
    expect(dataRowCount(await seenAs({ account: STRANGER, workspace: w.seed.workspaceId }))).toBe(0);
  });
});

describe("the account setting: missing, empty or wrong", () => {
  it("no row of an account's, in any table, unless the setting names exactly that account; the leaves only by workspace", async () => {
    const s = await rec(w, "sites", "Acme HQ", {}, w.a);
    const p = await rec(w, "catalogue", "Deep clean", { price: 1, listed: true }, null);
    const j = await rec(w, "jobs", "Acme job", { client_visible: true, notes: "n", hours: 1, site: [s], products: [p] }, w.a);
    await edit(j, { notes: "n2" });
    await comment(j, "for Acme", "client");
    await askAcme(j); // portal_approval holds Acme's rows too
    await rec(w, "jobs", "Bolt job", { client_visible: true, notes: "b" }, w.b);
    await drainJobs();
    const ws = w.seed.workspaceId;
    const acme = await seenAs({ account: w.a.id, workspace: ws });
    for (const t of DATA_TABLES) expect([t, acme[t].length > 0]).toEqual([t, true]); // Every table holds something of Acme's to leak
    const acmeIds = new Set([s, p, j]);
    const touchesAcme = (x: Record<string, unknown>) => [x.record_id, x.target_id, x.source_record_id].some((id) => acmeIds.has(id as Id)) || x.client_account_id === w.a.id;
    for (const setting of [{}, { account: "" }, { account: "", workspace: "" }, { workspace: ws }, { account: STRANGER, workspace: ws }, { account: w.b.id, workspace: ws }]) {
      const seen = await seenAs(setting);
      for (const t of DATA_TABLES) expect([JSON.stringify(setting), t, seen[t].filter(touchesAcme).length]).toEqual([JSON.stringify(setting), t, 0]);
      if (!setting.workspace) for (const t of ["portal_generation", "portal_board", "portal_field"] as const) expect([t, seen[t].length]).toEqual([t, 0]);
    }
    // Malformed: an error before any row is read, never a row.
    for (const bad of [" ", "not-a-uuid", `${w.a.id}x`, `'${w.a.id}'`]) expect(await sqlState(asPortal({ account: bad, workspace: ws }, (x) => x`SELECT count(*) FROM portal_record`))).toBe("22P02");
    // Acme's account under another workspace's setting: still Acme's own rows only, and no leaves.
    const odd = await seenAs({ account: w.a.id, workspace: STRANGER });
    expect(odd.portal_board).toEqual([]);
    expect(odd.portal_record.every((r) => r.client_account_id === w.a.id || r.reference)).toBe(true);
  });

});

describe("cross-account links", () => {
  it("an edge to another account's record is never listed, from either end, and grants nothing; a total over it is blank", async () => {
    const sb = await rec(w, "sites", "Bolt depot", {}, w.b);
    const jb = await rec(w, "jobs", "Bolt job", { client_visible: true, hours: 10, site: [sb] }, w.b);
    const ja = await recAcross(w, "jobs", "Acme job", { client_visible: true, hours: 1, site: [sb], related: [jb] }, w.a, w.b);
    await drainJobs();
    const a = await seenAs({ account: w.a.id, workspace: w.seed.workspaceId });
    const b = await seenAs({ account: w.b.id, workspace: w.seed.workspaceId });
    expect(a.portal_record.map((r) => r.title)).toEqual(["Acme job"]);
    expect(a.portal_link).toEqual([]); // Neither the site nor the related job
    expect(a.portal_reference_grant).toEqual([]);
    expect(b.portal_link.filter((l) => l.record_id === sb).map((l) => l.target_id)).toEqual([jb]); // Bolt's backlink: Bolt's job only
    expect((b.portal_record.find((r) => r.record_id === sb)!.values as Record<string, unknown>)[fid(w.site, "job_hours")]).toBeNull(); // 10 + Acme's 1: never shown, not even 10
    expect(JSON.stringify(b)).not.toContain(ja);
    expect(JSON.stringify(a)).not.toContain(jb);
    expect(await leakViolations(w.seed.workspaceId)).toEqual([]);
  });

  it("a link to another account's record never turns it into a reference row or a grant, even on a catalogue type's non-reference board", async () => {
    // The product type on an ordinary account board: its records belong to accounts and are never reference rows.
    await makeBoard(w.seed, w.product.id, "bolt_products");
    await configure(w.seed.admin, { op: "set_board_portal", board: "bolt_products", set: { enabled: true, exposure: { all: [] }, fields: ["price"] } });
    const bp = await rec(w, "bolt_products", "Bolt's own price list", { price: 7 }, w.b);
    await rec(w, "jobs", "Acme job", { client_visible: true, products: [bp] }, w.a);
    await drainJobs();
    const a = await seenAs({ account: w.a.id, workspace: w.seed.workspaceId });
    expect(a.portal_record.map((r) => r.title)).toEqual(["Acme job"]);
    expect(a.portal_reference_grant).toEqual([]);
    expect(a.portal_link).toEqual([]);
    expect(await leakViolations(w.seed.workspaceId)).toEqual([]);
  });
});

describe("unexposed records and fields", () => {
  it("are not in any table for any account: hidden, internal-board, archived, unaccounted records; unexposed fields; internal comments", async () => {
    await rec(w, "jobs", "HIDDEN-1", { client_visible: false, notes: "x" }, w.a);
    await rec(w, "jobs_internal", "INTERNAL-1", { client_visible: true }, w.a);
    const arch = await rec(w, "jobs", "ARCHIVED-1", { client_visible: true }, w.a);
    await run(w.seed.admin, (ctx) => archiveRecord(ctx, { recordId: arch }));
    await rec(w, "jobs", "NOACCOUNT-1", { client_visible: true }, null);
    const shown = await rec(w, "jobs", "Shown", { client_visible: true, notes: "ok", secret: "SECRET-FIELD", hours: 3 }, w.a);
    await rec(w, "jobs2", "On jobs2", { client_visible: true, notes: "n2", hours: 99 }, w.a);
    await comment(shown, "INTERNAL-COMMENT", "internal");
    await edit(shown, { secret: "SECRET-FIELD-2" });
    await drainJobs();
    for (const actor of [w.ca, w.ca2, w.cb]) {
      const v = JSON.stringify(await portalView(actor)); // Through withPortalRead too
      for (const m of ["HIDDEN-1", "INTERNAL-1", "ARCHIVED-1", "NOACCOUNT-1", "SECRET-FIELD", "INTERNAL-COMMENT"]) expect([m, v.includes(m)]).toEqual([m, false]);
    }
    const a = await seenAs({ account: w.a.id, workspace: w.seed.workspaceId });
    const j2 = a.portal_record.find((r) => r.title === "On jobs2")!;
    expect(Object.keys(j2.values as object)).toEqual([fid(w.job, "notes")]); // Hours is exposed on jobs, not on jobs2
    expect(a.portal_value.filter((v) => v.record_id === j2.record_id).map((v) => v.field_id)).toEqual([fid(w.job, "notes")]);
    expect(await leakViolations(w.seed.workspaceId)).toEqual([]);
  });
});

describe("reference rows without a link", () => {
  it("are read by nobody: unlinked, linked only through an unexposed field, from a hidden, internal, archived, unaccounted or other account's record, or unlisted themselves; one hop only", async () => {
    // A second, unexposed link into the catalogue, and a catalogue that links on to a second catalogue.
    const supplier = await makeType(w.seed, "supplier", "SUP", [{ key: "phone", name: "Phone", type: "text" }]);
    await makeBoard(w.seed, supplier.id, "suppliers");
    await configure(w.seed.admin,
      { op: "create_field", objectType: "job", key: "spare_products", name: "Spare products", type: "link", options: { target: "product" } },
      { op: "create_field", objectType: "product", key: "supplier", name: "Supplier", type: "link", options: { target: "supplier" } });
    await configure(w.seed.admin,
      { op: "set_board_reference", board: "suppliers", reference: true },
      { op: "set_board_portal", board: "suppliers", set: { enabled: true, exposure: { all: [] }, fields: ["phone"] } },
      { op: "set_board_portal", board: "catalogue", set: { fields: ["price", "supplier"] } });
    const p = async (title: string, values: Record<string, unknown> = {}) => rec(w, "catalogue", title, { price: 1, listed: true, ...values }, null);
    const sup = await rec(w, "suppliers", "SUPPLIER-two-hops", { phone: "555" }, null);
    await p("REF-unlinked");
    const viaSpare = await p("REF-via-unexposed-field");
    const viaHidden = await p("REF-via-hidden-job");
    const viaInternal = await p("REF-via-internal-board");
    const viaArchived = await p("REF-via-archived-job");
    const viaOrphan = await p("REF-via-unaccounted-job");
    const viaBolt = await p("REF-via-bolt");
    const unlisted = await p("REF-unlisted", { listed: false });
    const viaOrder = await p("Via Acme's order", { supplier: [sup] });
    await rec(w, "jobs", "Acme spare", { client_visible: true, spare_products: [viaSpare] }, w.a);
    await rec(w, "jobs", "Acme hidden", { client_visible: false, products: [viaHidden] }, w.a);
    await rec(w, "jobs_internal", "Acme internal", { client_visible: true, products: [viaInternal] }, w.a);
    const arch = await rec(w, "jobs", "Acme archived", { client_visible: true, products: [viaArchived] }, w.a);
    await run(w.seed.admin, (ctx) => archiveRecord(ctx, { recordId: arch }));
    await rec(w, "jobs", "Unaccounted", { client_visible: true, products: [viaOrphan] }, null);
    await rec(w, "jobs", "Bolt job", { client_visible: true, products: [viaBolt] }, w.b);
    await rec(w, "jobs", "Acme lists unlisted", { client_visible: true, products: [unlisted] }, w.a);
    await rec(w, "orders", "Acme order", { products: [viaOrder] }, w.a);
    await drainJobs();
    const a = await titlesSeenBy(w.a.id);
    expect(a).toEqual(["Acme lists unlisted", "Acme order", "Acme spare", "Via Acme's order"]);
    expect(a.filter((t) => t.startsWith("REF-") || t.startsWith("SUPPLIER"))).toEqual([]);
    expect((await titlesSeenBy(w.b.id))).toEqual(["Bolt job", "REF-via-bolt"]);
    // The supplier is two hops away (Acme's order → the product → the supplier): never.
    const seen = await seenAs({ account: w.a.id, workspace: w.seed.workspaceId });
    expect(seen.portal_link.map((l) => l.target_id)).not.toContain(sup);
    expect(seen.portal_reference_grant.map((g) => g.record_id)).toEqual([viaOrder]);
    expect(await leakViolations(w.seed.workspaceId)).toEqual([]);
  });
});

describe("ruling 79: two clients in one account", () => {
  it("read exactly the same thing, table by table, through the portal's own read; Bolt's two likewise; and no other account's", async () => {
    const s = await rec(w, "sites", "Acme HQ", {}, w.a);
    const j = await rec(w, "jobs", "Shared job", { client_visible: true, notes: "n", hours: 2, site: [s], owner: w.staff.principal.id }, w.a);
    await comment(j, "Hello Acme", "client");
    await edit(j, { notes: "n2" });
    await rec(w, "jobs", "Bolt job", { client_visible: true }, w.b);
    await drainJobs();
    const [x, y] = [await portalView(w.ca), await portalView(w.ca2)];
    expect(y).toEqual(x);
    expect(x.records.map((r) => r.title).sort()).toEqual(["Acme HQ", "Shared job"]);
    expect(await portalView(w.cb2)).toEqual(await portalView(w.cb));
    expect(JSON.stringify(await portalView(w.cb))).not.toContain("Shared job");
  });

  it("a rule that would differ between them is refused on every save path, and nothing is stored or bumped", async () => {
    const before = await adminSql()`SELECT exposure, exposed_field_ids, (SELECT target FROM portal_generation g WHERE g.board_id = bp.board_id) AS target
      FROM board_portal bp WHERE board_id = ${w.boards.jobs!}`;
    const rules = [
      { op: "eq", left: { field: "owner" }, right: { binding: "me" } },
      { op: "in", left: { attr: "created_by" }, right: [{ binding: "me" }] },
      { not: { op: "eq", left: { attr: "updated_by" }, right: { binding: "me" } } },
      { any: [{ op: "eq", left: { field: "notes" }, right: "x" }, { op: "contains_any", left: { field: "owner" }, right: [{ binding: "my_teams" }] }] },
      { all: [{ op: "lt", left: { attr: "created_at" }, right: { binding: "today" } }] },
      { op: "gt", left: { attr: "updated_at" }, right: { binding: "now" } },
      { not: { any: [{ all: [{ op: "lte", left: { attr: "created_at" }, right: { binding: "now" } }] }] } },
    ];
    for (const exposure of rules) {
      await expect(configure(w.seed.admin, { op: "set_board_portal", board: "jobs", set: { exposure } } as never)).rejects.toMatchObject({ code: "validation" });
    }
    const after = await adminSql()`SELECT exposure, exposed_field_ids, (SELECT target FROM portal_generation g WHERE g.board_id = bp.board_id) AS target
      FROM board_portal bp WHERE board_id = ${w.boards.jobs!}`;
    expect(after).toEqual(before);
  });
});

describe("ruling 80: a total blanks in the same save while any source is hidden, current and historical", () => {
  /** A site of Acme's whose total reads two jobs, J1 then J2 (it was 2, then 5; clients see 5 and no history). */
  async function totals() {
    const s = await rec(w, "sites", "Acme HQ", {}, w.a);
    const j1 = await rec(w, "jobs", "J1", { client_visible: true, hours: 2, site: [s] }, w.a);
    await drainJobs();
    const j2 = await rec(w, "jobs", "J2", { client_visible: true, hours: 3, site: [s] }, w.a);
    await drainJobs();
    const total = fid(w.site, "job_hours");
    const now = async () => (await seenAs({ account: w.a.id, workspace: w.seed.workspaceId })).portal_record.find((r) => r.record_id === s)?.values as Record<string, unknown> | undefined;
    expect((await now())![total]).toBe(5);
    expect(await sidesOf(w.a.id, s, total)).toEqual([]); // A calculated field's current value only
    return { s, j1, j2, total, now };
  }
  /**
   * Asserts, before the calculation queue runs and after: the total and every history side that
   * read J2 are blank for Acme. `settled`: what the recalculated total may show once J2 no longer
   * counts (an archived record drops out of a rollup: 2, from J1 alone, is no leak).
   */
  async function blanked(t: Awaited<ReturnType<typeof totals>>, step: string, settled: number | null = null) {
    for (const phase of ["in the same save", "settled"]) {
      if (phase === "settled") await drainJobs();
      const row = await t.now();
      expect([step, phase, row?.[t.total] ?? null]).toEqual([step, phase, phase === "settled" ? settled : null]);
      expect([step, phase, (await sidesOf(w.a.id, t.s, t.total)).flat().filter((v) => v === 5)]).toEqual([step, phase, []]);
      expect([step, phase, await leakViolations(w.seed.workspaceId)]).toEqual([step, phase, []]);
    }
  }

  it("untick", async () => { const t = await totals(); await edit(t.j2, { client_visible: false }); await blanked(t, "untick"); });
  // J2 keeps its Acme site: forced, since the projection mustn't trust the same-account rule.
  it("account move", async () => { const t = await totals(); await forceAccount(w.seed, t.j2, w.b.id); await blanked(t, "account move"); });
  it("board move off the portal", async () => {
    const t = await totals();
    await run(w.seed.admin, (ctx) => moveRecordBoard(ctx, { recordId: t.j2, toBoard: "jobs_internal" }));
    await blanked(t, "board move");
  });
  it("board move to a portal board that doesn't show the field the total reads", async () => {
    const t = await totals();
    await run(w.seed.admin, (ctx) => moveRecordBoard(ctx, { recordId: t.j2, toBoard: "jobs2" }));
    expect(await titlesSeenBy(w.a.id)).toContain("J2"); // still Acme's to see, on jobs2, without its hours
    await blanked(t, "board move to jobs2");
  });
  it("archive", async () => { const t = await totals(); await run(w.seed.admin, (ctx) => archiveRecord(ctx, { recordId: t.j2 })); await blanked(t, "archive", 2); });
  it("the source's field unexposed where it sits (through the switch)", async () => {
    const t = await totals();
    await configure(w.seed.admin, { op: "set_board_portal", board: "jobs", set: { fields: ["notes", "status", "site", "products", "unit_price"] } });
    const row = await t.now();
    expect(row?.[t.total] ?? null).toBeNull();
    expect(await sidesOf(w.a.id, t.s, t.total)).toEqual([]);
    expect(await leakViolations(w.seed.workspaceId)).toEqual([]);
  });

  /** An Acme job whose lookup reads one catalogue row that only it links Acme to. */
  async function lookup() {
    const p = await rec(w, "catalogue", "Deep clean", { price: 120, listed: true }, null);
    const j = await rec(w, "jobs", "J3", { client_visible: true, products: [p] }, w.a);
    await drainJobs();
    const field = fid(await defsOf(w.job.id), "unit_price");
    const now = async () => ((await seenAs({ account: w.a.id, workspace: w.seed.workspaceId })).portal_record.find((r) => r.record_id === j)!.values as Record<string, unknown>)[field] ?? null;
    expect(await now()).toBe("120");
    return { p, j, field, now };
  }
  async function lookupBlanked(t: Awaited<ReturnType<typeof lookup>>, step: string) {
    for (const phase of ["in the same save", "settled"]) {
      if (phase === "settled") await drainJobs();
      expect([step, phase, await t.now()]).toEqual([step, phase, null]);
      expect([step, phase, JSON.stringify(await sidesOf(w.a.id, t.j, t.field))]).toEqual([step, phase, expect.not.stringContaining("120")]);
      expect([step, phase, await leakViolations(w.seed.workspaceId)]).toEqual([step, phase, []]);
    }
  }
  it("catalogue unlink: a lookup on ANOTHER record, drawn through the row, blanks in the same save, current and historical", async () => {
    await configure(w.seed.admin, { op: "create_field", objectType: "site", key: "job_prices", name: "Job prices", type: "lookup", options: { via: "jobs", sourceField: "unit_price" } });
    await configure(w.seed.admin,
      { op: "set_board_portal", board: "jobs2", set: { fields: ["notes", "products", "unit_price"] } },
      { op: "set_board_portal", board: "sites", set: { fields: ["address", "jobs", "job_prices"] } });
    const p = await rec(w, "catalogue", "Deep clean", { price: 120, listed: true }, null);
    const s = await rec(w, "sites", "Acme HQ", {}, w.a);
    const j5 = await rec(w, "jobs", "J5", { client_visible: true, products: [p], site: [s] }, w.a);
    await drainJobs();
    const prices = fid(await defsOf(w.site.id), "job_prices");
    const now = async () => ((await seenAs({ account: w.a.id, workspace: w.seed.workspaceId })).portal_record.find((r) => r.record_id === s)!.values as Record<string, unknown>)[prices] ?? null;
    expect(await now()).toBe("120");
    expect(await sidesOf(w.a.id, s, prices)).toEqual([]); // A calculated field's current value only
    await run(w.seed.admin, (ctx) => unlinkRecords(ctx, { recordId: j5, field: "products", targetId: p }));
    expect(await now()).toBeNull();
    expect((await sidesOf(w.a.id, s, prices)).flat()).not.toContain("120");
    await drainJobs();
    expect((await sidesOf(w.a.id, s, prices)).flat()).not.toContain("120");
  });
  it("lost reference reach: the row unlisted, archived, or the catalogue's portal switched off", async () => {
    const t = await lookup();
    await edit(t.p, { listed: false });
    await lookupBlanked(t, "unlisted");
    await edit(t.p, { listed: true });
    await drainJobs();
    expect(await t.now()).toBe("120");
    await run(w.seed.admin, (ctx) => archiveRecord(ctx, { recordId: t.p }));
    await lookupBlanked(t, "archived");
    await run(w.seed.admin, (ctx) => restoreRecord(ctx, { recordId: t.p }));
    await drainJobs();
    await configure(w.seed.admin, { op: "set_board_portal", board: "catalogue", set: { enabled: false } });
    await lookupBlanked(t, "catalogue off");
  });
  it("one account losing a reference row leaves another's holding it untouched, and never the reverse", async () => {
    const t = await lookup();
    await rec(w, "orders", "Bolt order", { products: [t.p] }, w.b);
    const j4 = await rec(w, "jobs", "J4", { client_visible: true }, w.a);
    await run(w.seed.admin, (ctx) => linkRecords(ctx, { recordId: j4, field: "products", targetId: t.p }));
    await drainJobs();
    await run(w.seed.admin, (ctx) => unlinkRecords(ctx, { recordId: t.j, field: "products", targetId: t.p }));
    await drainJobs();
    expect(await titlesSeenBy(w.b.id)).toContain("Deep clean");
    expect(await titlesSeenBy(w.a.id)).toContain("Deep clean"); // J4 still links it
    expect(await leakViolations(w.seed.workspaceId)).toEqual([]);
  });
});

describe("findings (each an assertion of the secure behaviour; marked .fails until lane PF fixed them)", () => {
  // A field's history reaches the client only from when the FIELD was exposed (board_portal.exposed_since),
  // not from when the record was: drafts staff wrote before that must never surface.
  it("LK-1: a field's history starts when the field was exposed on the board, not before", async () => {
    const j = await rec(w, "jobs", "Report", { client_visible: true, notes: "n" }, w.a);
    await edit(j, { secret: "DRAFT: client is difficult, overcharge them" });
    await edit(j, { secret: "Final summary for the client" });
    await configure(w.seed.admin, { op: "set_board_portal", board: "jobs", set: { fields: ["notes", "hours", "status", "owner", "site", "products", "unit_price", "related", "secret"] } });
    const shown = JSON.stringify(await sidesOf(w.a.id, j, fid(w.job, "secret")));
    expect(shown).not.toContain("DRAFT");
    // Hidden again, drafted, re-exposed: the same.
    await configure(w.seed.admin, { op: "set_board_portal", board: "jobs", set: { fields: ["notes"] } });
    await edit(j, { secret: "DRAFT 2: do not send" });
    await edit(j, { secret: "Second summary" });
    await configure(w.seed.admin, { op: "set_board_portal", board: "jobs", set: { fields: ["notes", "secret"] } });
    expect(JSON.stringify(await sidesOf(w.a.id, j, fid(w.job, "secret")))).not.toContain("DRAFT");
  });

  // When a record unlinks the last catalogue row it reached, its own lookup over that row must blank in the
  // same save: the batch's grants are replaced before its values are judged.
  it("LK-4: unlinking the last catalogue row blanks the record's own lookup over it in the same save", async () => {
    const p = await rec(w, "catalogue", "Deep clean", { price: 120, listed: true }, null);
    const j = await rec(w, "jobs", "J3", { client_visible: true, products: [p] }, w.a);
    await drainJobs();
    const field = fid(await defsOf(w.job.id), "unit_price");
    const now = async () => ((await seenAs({ account: w.a.id, workspace: w.seed.workspaceId })).portal_record.find((r) => r.record_id === j)!.values as Record<string, unknown>)[field] ?? null;
    expect(await now()).toBe("120");
    await run(w.seed.admin, (ctx) => unlinkRecords(ctx, { recordId: j, field: "products", targetId: p }));
    expect(await titlesSeenBy(w.a.id)).not.toContain("Deep clean"); // The row is gone for Acme...
    expect(await now()).toBeNull(); // ...and so must be the value drawn from it
    expect(await leakViolations(w.seed.workspaceId)).toEqual([]);
    // The history row must not stay either: an incremental re-projection keeps history rows it never judged
    // again.
    await drainJobs();
    expect(JSON.stringify(await sidesOf(w.a.id, j, field))).not.toContain("120");
    // The same through a link field that isn't shown: still unreachable, still blank.
    const j2 = await rec(w, "jobs", "J3b", { client_visible: true, products: [p] }, w.a);
    await drainJobs();
    await configure(w.seed.admin, { op: "create_field", objectType: "job", key: "spare_products", name: "Spare", type: "link", options: { target: "product" } });
    await edit(j2, { spare_products: [p] });
    await run(w.seed.admin, (ctx) => unlinkRecords(ctx, { recordId: j2, field: "products", targetId: p }));
    await drainJobs();
    expect(await leakViolations(w.seed.workspaceId)).toEqual([]);
  });

  // Clients see a calculated field's current value only, never its history: sides judged by whether each
  // source is visible NOW would reveal how a hidden record changed once it is shown again.
  it("LK-2: a total's history doesn't reveal what a source did while it was hidden", async () => {
    const s = await rec(w, "sites", "Acme HQ", {}, w.a);
    await rec(w, "jobs", "J1", { client_visible: true, hours: 2, site: [s] }, w.a);
    await drainJobs();
    const j2 = await rec(w, "jobs", "J2", { client_visible: false, hours: 3, site: [s] }, w.a);
    await drainJobs();
    await edit(j2, { hours: 30 });
    await drainJobs();
    await edit(j2, { client_visible: true });
    const total = fid(w.site, "job_hours");
    const sides = (await sidesOf(w.a.id, s, total)).flat();
    expect(sides).not.toContain(5); // J1 2 + J2 3: J2's hours while it was hidden
  });
});
