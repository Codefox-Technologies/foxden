import { readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Plan 03 P6: Settings → Lists, end to end on the database — the upload streamed to disk by its route, the worker's two
 * passes (the header, then every row), the scrub at load per kind of call, the dedupe modes, the one kind of evidence a
 * file may record, the per-row report and the rejected rows' download, and 50 000 rows inside 60 s.
 *
 * This file sets `CAPE_OWN_B2B_SALES=allowed` before the env is read (Codefox's own instance), so D9 can back a sales
 * list here; everything else runs as on any instance.
 */
const auth = vi.hoisted(() => {
  const kept = process.env.CAPE_OWN_B2B_SALES;
  process.env.CAPE_OWN_B2B_SALES = "allowed";
  return { token: undefined as string | undefined, kept };
});
afterAll(() => { if (auth.kept === undefined) delete process.env.CAPE_OWN_B2B_SALES; else process.env.CAPE_OWN_B2B_SALES = auth.kept; });
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (auth.token ? { name, value: auth.token } : undefined), set: () => {} }),
}));

const { env } = await import("@/lib/config/env");
const { db, sql } = await import("@/lib/db/client");
const { users } = await import("@/lib/db/schema/auth");
const { accessLog } = await import("@/lib/db/schema/admin");
const { interactions, resources } = await import("@/lib/db/schema/engine");
const { admissionOverrides, consentRecords, registryClearances } = await import("@/lib/db/schema/outbound");
const { leadNumbers, leads, listRowsRejected, lists } = await import("@/lib/db/schema/lists");
const { notifications } = await import("@/lib/db/schema/notifications");
const { calendars } = await import("@/lib/db/schema/calendar");
const { clients, numbers, tenants } = await import("@/lib/db/schema/scope");
const { resetDb } = await import("@/lib/test/db");
const { createSession } = await import("@/lib/auth/session");
const { recordCallerNumber } = await import("@/lib/engine/voicemail");
const { configureOutbound } = await import("@/lib/engine/outbound");
const { processLists, STALE_SECONDS } = await import("@/lib/lists/process");
const { preview } = await import("@/lib/lists/preview");
const { updateCalling, callingPut } = await import("@/lib/admin/calling");
const listsRoute = await import("@/app/api/admin/lists/route");
const uploadRoute = await import("@/app/api/admin/lists/upload/route");
const detailRoute = await import("@/app/api/admin/lists/[id]/route");
const mappingRoute = await import("@/app/api/admin/lists/[id]/mapping/route");
const rowsRoute = await import("@/app/api/admin/lists/[id]/rows/route");
const rejectedRoute = await import("@/app/api/admin/lists/[id]/rejected/route");
const archiveRoute = await import("@/app/api/admin/lists/[id]/archive/route");
type MappingPut = import("@/lib/lists/types").MappingPut;
type ListDetail = import("@/lib/lists/types").ListDetail;

const e = env();
const base = e.BASE_URL.replace(/\/$/, "");
const ADMIN = "usr_adminxxxxxxxxxxx", AGENT = "usr_agentxxxxxxxxxxx";
const T = "tnt_lists", C = "cli_lists";
const pass = () => processLists({ storageDir: e.STORAGE_DIR, workerId: "test-worker" });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const signIn = async (userId: string | null) => { auth.token = userId ? (await createSession(db, userId, {})).token : undefined; };

beforeEach(async () => {
  await resetDb();
  configureOutbound({ on: true, selfDialE164: null, ownB2bSales: true });
  await db.insert(tenants).values({ id: T, name: "Codefox" });
  await db.insert(clients).values([{ id: C, tenantId: T, name: "Codefox" }, { id: "cli_other", tenantId: T, name: "Other client" }]);
  await db.insert(numbers).values([{ id: "num_lists", e164: "+27215550199", tenantId: T, clientId: C, label: "Sales line" },
    { id: "num_other", e164: "+27215550198", tenantId: T, clientId: "cli_other", label: "Other line" }]);
  await db.insert(calendars).values({ id: "cal_lists", tenantId: T, name: "Codefox", timeZone: "Africa/Johannesburg",
    weekly: [1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "17:00" })), holidaySet: "za", holidayRule: "sunday-to-monday" });
  await db.insert(users).values([{ id: ADMIN, email: "admin@cape.test", name: "Ada Admin", role: "admin" },
    { id: AGENT, email: "agent@cape.test", name: "Aga Agent", role: "member" }]);
  await signIn(ADMIN);
});
afterEach(() => { configureOutbound({ on: false, selfDialE164: null }); });

function uploadRequest(body: BodyInit | null, fileName: string, listName: string, headers: Record<string, string> = {}) {
  return new Request(`${base}/api/admin/lists/upload`, { method: "POST", headers: { origin: base, "x-cape-file-name": encodeURIComponent(fileName),
    "x-cape-list-name": encodeURIComponent(listName), "user-agent": "lists-test", ...headers }, body, ...(body instanceof ReadableStream ? { duplex: "half" } : {}) } as RequestInit);
}
async function upload(content: string | Buffer, fileName = "leads.csv", listName = "Leads") {
  const res = await uploadRoute.POST(uploadRequest(new Uint8Array(typeof content === "string" ? Buffer.from(content) : content), fileName, listName));
  expect(res.status).toBe(201);
  return (await res.json()).list as { id: string; state: string };
}
async function detail(id: string): Promise<ListDetail> {
  const res = await detailRoute.GET(new Request(`${base}/api/admin/lists/${id}`), ctx(id));
  return (await res.json()).list;
}
const mapReq = (id: string, body: unknown) => new Request(`${base}/api/admin/lists/${id}/mapping`, { method: "PUT", headers: { origin: base, "content-type": "application/json" },
  body: JSON.stringify(body) });
const NAME_PHONE = { name: 0, phones: [{ column: 1 }] };
/** Upload, read its header, map it, check every row: the list as the admin then sees it. */
async function load(content: string | Buffer, put: Partial<MappingPut> & { mapping?: MappingPut["mapping"] } = {}, fileName = "leads.csv"): Promise<ListDetail> {
  const { id } = await upload(content, fileName);
  await pass();
  const res = await mappingRoute.PUT(mapReq(id, { purpose: "service", dedupe: "list", clientId: C, importCustomers: false, mapping: NAME_PHONE, ...put }), ctx(id));
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
  expect((await res.json()).list.state).toBe("queued");
  await pass();
  return detail(id);
}
async function report(id: string, q = "") { return (await rowsRoute.GET(new Request(`${base}/api/admin/lists/${id}/rows${q}`), ctx(id))).json(); }
async function customers(e164s: string[], clientId = C) {
  await db.insert(consentRecords).values(e164s.map((e164, i) => ({ id: `cns_cust${String(i).padStart(12, "0")}`, tenantId: T, clientId, e164,
    kind: "existing-customer", outcome: "given", source: "admin", reference: "ACC-1", recordedBy: ADMIN })));
}
let n = 0;
async function calledIn(e164: string, daysAgo: number, clientId = C) {
  const id = `int_in${String(++n).padStart(14, "0")}`;
  await db.insert(interactions).values({ id, tenantId: T, clientId, direction: "inbound", state: "closed", numberId: clientId === C ? "num_lists" : "num_other",
    startedAt: new Date(Date.now() - daysAgo * 86_400_000), closedAt: new Date(Date.now() - daysAgo * 86_400_000 + 60_000) });
  await db.insert(resources).values({ id, kind: "interaction", conflictClass: "ordinary" });
  await db.transaction(tx => recordCallerNumber(tx, id, e164));
}
async function d9(on: boolean) {
  await db.insert(admissionOverrides).values({ id: `aov_${on ? "on" : "off"}${String(++n).padStart(13, "0")}`, tenantId: T, kind: "own-b2b-sales", state: on ? "on" : "off",
    reason: "Bastian's prospect calls", setBy: ADMIN, clientId: on ? C : null });
}

describe("upload", () => {
  it("streams the body to disk (hashed and counted), records the list as uploaded, and logs it; the route is the manager's", async () => {
    const csv = "Name,Phone\r\nAnn,082 123 4567\r\n";
    const list = await upload(csv, "My leads.csv", "October prospects");
    const [row] = await db.select().from(lists).where(eq(lists.id, list.id));
    expect(row).toMatchObject({ tenantId: T, name: "October prospects", state: "uploaded", fileName: "My leads.csv", fileFormat: "csv", fileBytes: csv.length,
      fileSha256: createHash("sha256").update(csv).digest("hex"), createdBy: ADMIN });
    expect(await readFile(path.resolve(e.STORAGE_DIR, row.storageKey), "utf8")).toBe(csv);
    expect(await db.select().from(accessLog).where(eq(accessLog.action, "admin.list.upload"))).toEqual([expect.objectContaining({ userId: ADMIN,
      subject: `list:${list.id}`, userAgent: "lists-test" })]);
    await signIn(AGENT);
    expect((await uploadRoute.POST(uploadRequest(new Uint8Array(Buffer.from(csv)), "a.csv", "x"))).status).toBe(403);
    await signIn(ADMIN);
    expect((await uploadRoute.POST(uploadRequest(new Uint8Array(Buffer.from(csv)), "a.csv", "x", { origin: "https://evil.test" }))).status).toBe(403);
  });

  it("refuses an old .xls, an empty file, something else, and a body past 50 MB — streamed, with nothing left on disk", async () => {
    const refused = async (body: BodyInit | null, file: string, status: number, code: string) => {
      const res = await uploadRoute.POST(uploadRequest(body, file, "x"));
      expect([res.status, (await res.json()).code]).toEqual([status, code]);
    };
    await refused(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), "leads.xls", 415, "old_excel");
    await refused(new Uint8Array(0), "leads.csv", 400, "empty");
    await refused(new Uint8Array(Buffer.from("%PDF-1.7")), "leads.pdf", 415, "unsupported_format");
    // 51 MB in 1 MB chunks with no length declared: the stream itself is cut.
    let sent = 0;
    const big = new ReadableStream<Uint8Array>({ pull(c) { if (sent >= 51) { c.close(); return; } sent++; c.enqueue(new Uint8Array(1024 * 1024).fill(65)); } });
    await refused(big, "huge.csv", 413, "too_large");
    expect(await db.select().from(lists)).toEqual([]);
    const { readdir } = await import("node:fs/promises");
    expect((await readdir(path.resolve(e.STORAGE_DIR, "lists"))).filter(f => f.endsWith(".part"))).toEqual([]);
  });
});

describe("the worker reads the header, the manager maps it", () => {
  it("header, five sample rows, the row count, a mapping guessed from the header names; then a saved template is offered for the same header", async () => {
    const csv = ["First name,Surname,Company,Mobile,Office,Account no,Email",
      ...Array.from({ length: 7 }, (_, i) => `P${i},Q${i},Co ${i},082 000 000${i},011 555 010${i},ACC${i},p${i}@x.test`)].join("\n");
    const { id } = await upload(csv);
    expect((await detail(id)).state).toBe("uploaded");
    await pass();
    const d = await detail(id);
    expect(d).toMatchObject({ state: "mapping", headers: ["First name", "Surname", "Company", "Mobile", "Office", "Account no", "Email"], rows: { total: 7 },
      suggestedTemplateId: null, suggestedMapping: { firstName: 0, lastName: 1, company: 2, email: 6, reference: 5,
        phones: [{ column: 3, label: "Mobile" }, { column: 4, label: "Office" }] } });
    expect(d.sample).toHaveLength(5);
    expect(await db.select().from(accessLog).where(eq(accessLog.action, "admin.list.view"))).toHaveLength(1);
    const put = { purpose: "service", dedupe: "list", clientId: C, importCustomers: false, saveTemplate: "Prospect export",
      mapping: { firstName: 0, lastName: 1, company: 2, phones: [{ column: 3, label: "Mobile" }, { column: 4, label: "Office" }], extra: [6] } };
    expect((await mappingRoute.PUT(mapReq(id, put), ctx(id))).status).toBe(200);
    expect((await mappingRoute.PUT(mapReq(id, put), ctx(id))).status).toBe(409); // once only
    const second = await upload(csv.replace("First name", "first NAME"));
    await pass();
    const again = await detail(second.id);
    expect(again.suggestedTemplateId).toMatch(/^ltp_/);
    expect(again.suggestedMapping).toBeNull();
    const listed = await (await listsRoute.GET(new Request(`${base}/api/admin/lists`))).json();
    expect(listed.templates).toEqual([expect.objectContaining({ name: "Prospect export" })]);
    // The engine's own switch rides beside the lists (0081's /outbound-status): with no engine answering here, nothing is
    // said rather than guessed from this process's environment.
    expect(listed.outboundOn).toBeUndefined();
  });

  it("mapping refusals: a column not in the file, no name column, no phone, sales without a basis, D9 for a client it doesn't name, records without a reference column", async () => {
    const { id } = await upload("Name,Phone,Ref\nAnn,0821234567,A1\n");
    await pass();
    const put = (patch: Record<string, unknown>) => mappingRoute.PUT(mapReq(id, { purpose: "service", dedupe: "list", clientId: C, importCustomers: false, mapping: NAME_PHONE, ...patch }), ctx(id));
    const issues = async (patch: Record<string, unknown>) => { const r = await put(patch); expect(r.status).toBe(400); return (await r.json()).issues.map((i: { path: string }) => i.path); };
    expect(await issues({ mapping: { name: 0, phones: [{ column: 9 }] } })).toEqual(["mapping"]);
    expect(await issues({ mapping: { phones: [{ column: 1 }] } })).toEqual(["mapping.name"]);
    expect(await issues({ mapping: { name: 0, phones: [] } })).toEqual(["mapping.phones"]);
    expect(await issues({ purpose: "sales" })).toEqual(["salesBasis"]);
    expect(await issues({ importCustomers: true })).toEqual(["importCustomers"]);
    // D9 off, then on for the other client: unavailable either way for this one.
    let r = await put({ purpose: "sales", salesBasis: "own-b2b" });
    expect([r.status, (await r.json()).code]).toEqual([409, "own_b2b_unavailable"]);
    await db.insert(admissionOverrides).values({ id: "aov_otherclientxxxxx", tenantId: T, kind: "own-b2b-sales", state: "on", reason: "x", setBy: ADMIN, clientId: "cli_other" });
    r = await put({ purpose: "sales", salesBasis: "own-b2b" });
    expect([r.status, (await r.json()).code]).toEqual([409, "own_b2b_unavailable"]);
    r = await put({ numberId: "num_other" });
    expect([r.status, (await r.json()).code]).toEqual([409, "no_line"]);
    expect((await detail(id)).state).toBe("mapping");
  });

  it("a file that can't be read, or has only a header, fails with the reason in words", async () => {
    const bad = await upload(Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("not really a zip")]), "broken.xlsx");
    const empty = await upload("Name,Phone\n");
    await pass(); await pass();
    expect(await detail(bad.id)).toMatchObject({ state: "failed", error: expect.stringContaining("Excel workbook") });
    expect(await detail(empty.id)).toMatchObject({ state: "failed", error: "The file has a header row and nothing under it." });
    // 0093: the admin who uploaded each is told in the bell, with the reason; nobody else is.
    const told = await db.select().from(notifications).where(eq(notifications.userId, ADMIN));
    expect(told.map(r => [r.kind, r.subject, r.detail]).sort()).toEqual([["list_failed", bad.id, expect.stringContaining("Excel workbook")],
      ["list_failed", empty.id, "The file has a header row and nothing under it."]].sort());
    expect(await db.select().from(notifications).where(eq(notifications.userId, AGENT))).toEqual([]);
  });

  it("0093: a list that finishes its check tells the manager who uploaded it, by name; reading its header does not", async () => {
    const { id } = await upload("Name,Phone\nKate,0821110001\n", "leads.csv", "March leads");
    await pass();
    expect(await db.select().from(notifications)).toEqual([]);
    await mappingRoute.PUT(mapReq(id, { purpose: "service", dedupe: "list", clientId: C, importCustomers: false, mapping: NAME_PHONE }), ctx(id));
    await pass();
    expect((await detail(id)).state).toBe("ready");
    expect((await db.select().from(notifications)).map(r => [r.userId, r.kind, r.subject, r.title])).toEqual([[ADMIN, "list_ready", id, "March leads"]]);
  });
});

describe("the scrub at load, and the per-row report", () => {
  it("each rejection reason, a kept row with one bad number, the report's filter and pages, and the rejected rows' download", async () => {
    await sql`INSERT INTO suppression_entries (id, tenant_id, scope, scope_id, e164, source) VALUES
      ('sup_dncxxxxxxxxxxxxx', ${T}, 'tenant', ${T}, '+27825550001', 'objection'), ('sup_dncclientxxxxxxx', ${T}, 'client', ${C}, '+27825550002', 'objection')`;
    await customers(["+27821110001", "+27821110002", "+27825550001", "+27831234567", "+447400123456"]);
    const csv = [
      "Name,Phone,Phone 2,Notes",
      "Kept Kate,082 111 0001,,ok",                           // 2 kept
      ",082 111 0002,,no name",                              // 3 missing_name
      "Bad Bob,12345,,",                                     // 4 invalid_number
      "Twin Tom,0821110001,,dup of row 2",                   // 5 duplicate
      "Dnc Dan,082 555 0001,,",                              // 6 suppressed
      "Uk Una,+44 7400 123456,,",                            // 7 country_not_allowed (ZA only)
      "Own Olu,021 555 0199,,",                              // 8 own_number
      "Stranger Sam,083 999 0000,,",                         // 9 no_basis (not a customer, never called)
      "Split Sid,082 555 0002,083 123 4567,one DNC one ok",  // 10 kept, number 1 inactive
      "Short Sue,2.78E+10,,",                                // 11 invalid (Excel shortened)
      ",,,",                                                 // 12 blank, not a row
    ].join("\r\n");
    const d = await load(csv, { mapping: { name: 0, phones: [{ column: 1 }, { column: 2, label: "Work" }], extra: [3] } });
    expect(d).toMatchObject({ state: "ready", rows: { total: 10, done: 10, accepted: 2, rejected: 8 },
      rejectedBy: { missing_name: 1, invalid_number: 2, duplicate: 1, suppressed: 1, country_not_allowed: 1, own_number: 1, no_basis: 1 },
      inactiveNumbersBy: { suppressed: 1 } });
    const rej = await db.select().from(listRowsRejected).orderBy(listRowsRejected.rowNumber);
    expect(rej.map(r => [r.rowNumber, r.reason])).toEqual([[3, "missing_name"], [4, "invalid_number"], [5, "duplicate"], [6, "suppressed"],
      [7, "country_not_allowed"], [8, "own_number"], [9, "no_basis"], [11, "invalid_number"]]);
    expect(rej.find(r => r.rowNumber === 5)!.detail).toBe("+27 82 111 0001: the same number as row 2");
    expect(rej.find(r => r.rowNumber === 9)!.detail).toContain("Not a known customer");
    expect(rej.find(r => r.rowNumber === 11)!.detail).toContain("Excel shortened this number");
    expect(rej.find(r => r.rowNumber === 3)!.cells).toEqual(["", "082 111 0002", "", "no name"]);
    const sid = (await db.select().from(leads).where(eq(leads.rowNumber, 10)))[0];
    expect(sid).toMatchObject({ name: "Split Sid", state: "new", fields: [{ label: "Notes", value: "one DNC one ok" }] });
    expect(sid.warnings).toEqual(["Phone (+27 82 555 0002): on the do-not-call list"]);
    expect((await db.select().from(leadNumbers).where(eq(leadNumbers.leadId, sid.id)).orderBy(leadNumbers.position)).map(x => [x.position, x.e164, x.active, x.inactiveReason, x.label, x.zone]))
      .toEqual([[1, "+27825550002", false, "suppressed", "Phone", "Africa/Johannesburg"], [2, "+27831234567", true, null, "Work", "Africa/Johannesburg"]]);

    const all = await report(d.id);
    expect(all).toMatchObject({ total: 10, page: 1, pages: 1 });
    expect(all.rows.map((r: { row: number; status: string }) => [r.row, r.status])).toEqual([[2, "accepted"], [3, "rejected"], [4, "rejected"], [5, "rejected"],
      [6, "rejected"], [7, "rejected"], [8, "rejected"], [9, "rejected"], [10, "accepted"], [11, "rejected"]]);
    expect(all.rows[8]).toMatchObject({ name: "Split Sid", numbers: [{ display: "+27 82 555 0002", active: false, reason: "suppressed" }, { active: true }] });
    expect((await report(d.id, "?filter=rejected&reason=duplicate")).rows).toEqual([expect.objectContaining({ row: 5, name: "Twin Tom", reason: "duplicate" })]);
    expect((await report(d.id, "?filter=accepted")).total).toBe(2);
    expect((await report(d.id, "?reason=nonsense")).code).toBe("invalid_request");

    const csvOut = await (await rejectedRoute.GET(new Request(`${base}/api/admin/lists/${d.id}/rejected`), ctx(d.id))).text();
    const lines = csvOut.replace(/^﻿/, "").trim().split("\r\n");
    expect(lines[0]).toBe("Name,Phone,Phone 2,Notes,Reason,Detail");
    expect(lines).toHaveLength(9);
    expect(lines[1]).toBe(",082 111 0002,,no name,\"No name: map a name, first and last name, or company column, or fill it in.\",");
    expect(lines.find(l => l.startsWith("Uk Una"))).toContain("+44 7400 123456");
    const log = await db.select({ action: accessLog.action }).from(accessLog);
    expect(log.map(l => l.action)).toEqual(expect.arrayContaining(["admin.list.map", "admin.list.report", "admin.list.rejected_download"]));
  });

  it("a premium- or special-rate number is left out by its own rule, even for a known customer", async () => {
    await customers(["+27869123456", "+27860123456"]);
    const d = await load("Name,Phone\nPrem Pat,086 912 3456\nShared Sal,086 012 3456\n");
    expect(d).toMatchObject({ rows: { accepted: 0, rejected: 2 }, rejectedBy: { invalid_number: 2 } });
    const rej = await db.select().from(listRowsRejected).orderBy(listRowsRejected.rowNumber);
    expect(rej.map(r => r.detail)).toEqual(["+27 86 912 3456: That’s a premium-rate number. Cape never calls those.",
      "+27 860 123 456: That’s a special-rate number (shared-cost or similar). A manager can allow those in Settings → Calling."]);
  });

  it("a list isn't dialable until its check finishes: queued and processing lists offer no lead; a ready one does", async () => {
    await customers(["+27821110001"]);
    const { id } = await upload("Name,Phone\nKate,0821110001\n");
    await pass();
    await mappingRoute.PUT(mapReq(id, { purpose: "service", dedupe: "list", clientId: C, importCustomers: false, mapping: NAME_PHONE }), ctx(id));
    const meta = { ip: null, userAgent: null };
    expect(await preview({ userId: AGENT, tenantId: T, claim: true, meta })).toMatchObject({ lists: [], lead: null, empty: "no_lists" });
    await db.update(lists).set({ state: "processing", workerId: "elsewhere", workerAt: new Date() }).where(eq(lists.id, id));
    expect((await preview({ userId: AGENT, tenantId: T, claim: true, meta })).lead).toBeNull();
    // A worker that died mid-list: its hold goes stale, the list is checked again from the start.
    await db.update(lists).set({ workerAt: new Date(Date.now() - (STALE_SECONDS + 5) * 1000) }).where(eq(lists.id, id));
    await pass();
    expect((await detail(id)).state).toBe("ready");
    expect((await preview({ userId: AGENT, tenantId: T, claim: true, meta })).lead).toMatchObject({ name: "Kate", listId: id });
  });

  it("opening Preview with leads left takes none and doesn't call the list finished; a claim that finds none does", async () => {
    await customers(["+27821110001"]);
    const { id } = await upload("Name,Phone\nKate,0821110001\n");
    await pass();
    await mappingRoute.PUT(mapReq(id, { purpose: "service", dedupe: "list", clientId: C, importCustomers: false, mapping: NAME_PHONE }), ctx(id));
    await pass();
    const meta = { ip: null, userAgent: null };
    expect(await preview({ userId: AGENT, tenantId: T, claim: false, meta })).toMatchObject({ lists: [{ id, remaining: 1 }], lead: null, empty: null });
    expect((await preview({ userId: AGENT, tenantId: T, claim: true, meta })).lead).toMatchObject({ name: "Kate" });
    expect(await preview({ userId: ADMIN, tenantId: T, claim: true, meta })).toMatchObject({ lead: null, empty: "list_done" });
  });
});

describe("the basis each kind of call needs (the admission's own rules, at load)", () => {
  it("Returning a call: a call in from that number to this client within 30 days — not another client's, not 40 days ago", async () => {
    await calledIn("+27821110001", 10); await calledIn("+27821110002", 40); await calledIn("+27821110003", 5, "cli_other");
    const d = await load("Name,Phone\nA,0821110001\nB,0821110002\nC,0821110003\n", { purpose: "reply" });
    expect(d.rows).toMatchObject({ accepted: 1, rejected: 2 });
    expect((await db.select().from(listRowsRejected)).map(r => r.detail)).toEqual([
      "+27 82 111 0002: No call from this number in the last 30 days. Choose Service or Sales.",
      "+27 82 111 0003: No call from this number in the last 30 days. Choose Service or Sales."]);
  });

  it("Service: a customer record, or a call in within 90 days; a reference column records customers only when asked — never consent", async () => {
    await customers(["+27821110001"]); await calledIn("+27821110002", 60);
    const plain = await load("Name,Phone,Account\nA,0821110001,\nB,0821110002,\nC,0821110003,ACC-3\n", { mapping: { name: 0, phones: [{ column: 1 }], reference: 2 } });
    expect(plain.rows).toMatchObject({ accepted: 2, rejected: 1 });
    expect(plain.customersRecorded).toBe(0);
    const recorded = await load("Name,Phone,Account\nC,0821110003,ACC-3\nD,0821110004,ACC-4\nE,0821110005,\nD again,0821110004,ACC-4b\n",
      { importCustomers: true, mapping: { name: 0, phones: [{ column: 1 }], reference: 2 } });
    expect(recorded.rows).toMatchObject({ accepted: 2, rejected: 2 });
    expect(recorded.customersRecorded).toBe(2);
    const imported = await db.select().from(consentRecords).where(eq(consentRecords.source, "import")).orderBy(consentRecords.e164);
    expect(imported.map(r => [r.e164, r.kind, r.outcome, r.reference, r.listId, r.recordedBy])).toEqual([
      ["+27821110003", "existing-customer", "given", "ACC-3", recorded.id, ADMIN], ["+27821110004", "existing-customer", "given", "ACC-4", recorded.id, ADMIN]]);
    expect(await db.select().from(consentRecords).where(eq(consentRecords.kind, "consent"))).toEqual([]);
    const lead = (await db.select().from(leads).where(and(eq(leads.listId, recorded.id), eq(leads.rowNumber, 2))))[0];
    expect(lead.customerRecordId).toBe(imported[0].id);
    // The database refuses an imported "consent" outright.
    await expect(db.insert(consentRecords).values({ id: "cns_importedconsent", tenantId: T, clientId: C, e164: "+27821110009", kind: "consent", outcome: "given",
      source: "import", recordedBy: ADMIN, listId: recorded.id })).rejects.toThrow();
  });

  it("Sales on the evidence ledger: never D9; an existing customer needs the registry; a non-SA number is refused", async () => {
    await d9(true);
    await customers(["+27821110001", "+27821110002"]);
    await db.insert(registryClearances).values({ id: "rgc_clearedxxxxxxxx", tenantId: T, e164: "+27821110002", clearedUntil: new Date(Date.now() + 86_400_000), source: "test" });
    await updateCalling({ userId: ADMIN, req: new Request(`${base}/x`) }, T, callingPut.parse({ countries: ["ZA", "GB"] }));
    const d = await load("Name,Phone\nCust,0821110001\nCleared,0821110002\nCold,0821110003\nUk,+447400123456\n", { purpose: "sales", salesBasis: "evidence" });
    expect(d.rows).toMatchObject({ accepted: 1, rejected: 3 });
    expect((await db.select().from(listRowsRejected).orderBy(listRowsRejected.rowNumber)).map(r => [r.reason, r.detail])).toEqual([
      ["no_basis", "+27 82 111 0001: This existing customer’s number isn’t cleared against the national opt-out registry yet."],
      ["no_basis", "+27 82 111 0003: There’s no record that this person agreed to sales calls."],
      ["not_za", "+44 7400 123456: Not a number in South Africa: sales calls go to numbers there only."]]);
  });

  it("Sales on D9: every SA number of the client it names, while it is on; switched off before the check, every row has no basis", async () => {
    await d9(true);
    const on = await load("Name,Phone\nA,0821110001\nB,0821110002\n", { purpose: "sales", salesBasis: "own-b2b" });
    expect(on).toMatchObject({ rows: { accepted: 2, rejected: 0 }, salesBasis: "own-b2b" });
    const { id } = await upload("Name,Phone\nC,0821110003\n");
    await pass();
    expect((await mappingRoute.PUT(mapReq(id, { purpose: "sales", salesBasis: "own-b2b", dedupe: "list", clientId: C, importCustomers: false, mapping: NAME_PHONE }), ctx(id))).status).toBe(200);
    await d9(false);
    await pass();
    expect((await detail(id)).rows).toMatchObject({ accepted: 0, rejected: 1 });
    expect((await db.select().from(listRowsRejected).where(eq(listRowsRejected.listId, id)))[0].detail).toContain("D9");
  });
});

describe("dedupe modes", () => {
  it("`list` judges only this file; `client` also refuses a number already on the client's other open leads, naming the list", async () => {
    await customers(["+27821110001", "+27821110002"]);
    const first = await load("Name,Phone\nA,0821110001\n");
    expect(first.name).toBe("Leads");
    const listOnly = await load("Name,Phone\nA again,0821110001\nB,0821110002\nB twice,082 111 0002\n", { dedupe: "list" });
    expect(listOnly.rows).toMatchObject({ accepted: 2, rejected: 1 });
    const client = await load("Name,Phone\nA thrice,0821110001\n", { dedupe: "client" });
    expect(client.rows).toMatchObject({ accepted: 0, rejected: 1 });
    expect((await db.select().from(listRowsRejected).where(eq(listRowsRejected.listId, client.id)))[0].detail).toBe("+27 82 111 0001: already on the list “Leads”");
    // A lead that is done no longer holds its number.
    await db.update(leads).set({ state: "done", closedAt: new Date(), closeReason: "called" });
    expect((await load("Name,Phone\nA again,0821110001\n", { dedupe: "client" })).rows).toMatchObject({ accepted: 1 });
  });
});

describe("Excel and size", () => {
  it("an .xlsx: a phone Excel stored as a number gets its leading 0 back (said on the lead); its dates come through as dates", async () => {
    await customers(["+27821234567", "+27831234567", "+27827654321"]);
    const d = await load(await readFile(path.join(__dirname, "parse/golden/shared-dates.xlsx")),
      { mapping: { name: 0, phones: [{ column: 1 }, { column: 2 }], extra: [3] } }, "export.xlsx");
    expect(d).toMatchObject({ format: "xlsx", rows: { total: 3, accepted: 2, rejected: 1 } });
    const thandi = (await db.select().from(leads).where(eq(leads.name, "Thandi Nkosi")))[0];
    expect(thandi.warnings).toEqual(["Phone: the leading 0 Excel dropped was put back (0821234567)."]);
    expect(thandi.fields).toEqual([{ label: "Signed up", value: "2026-10-11" }]);
    expect((await db.select().from(leadNumbers).where(eq(leadNumbers.leadId, thandi.id)).orderBy(leadNumbers.position)).map(x => x.e164)).toEqual(["+27821234567", "+27831234567"]);
  });

  it("50 000 rows: uploaded, read, mapped, checked and written in under 60 seconds", async () => {
    await d9(true);
    const lines = ["Name,Phone,Company"];
    for (let i = 0; i < 50_000; i++) lines.push(`Person ${i},08${String(20_000_000 + i).padStart(8, "0")},"Co ${i % 97}, Ltd"`);
    const started = performance.now();
    await load(lines.join("\r\n"), { purpose: "sales", salesBasis: "own-b2b", mapping: { name: 0, phones: [{ column: 1 }], company: 2 } });
    const seconds = (performance.now() - started) / 1000;
    const [l] = await db.select().from(lists);
    expect(l).toMatchObject({ state: "ready", rowsTotal: 50_000, rowsAccepted: 50_000, rowsRejected: 0 });
    expect(seconds).toBeLessThan(60);
    console.log(`50 000-row list end to end: ${seconds.toFixed(1)} s (${(await stat(path.resolve(e.STORAGE_DIR, l.storageKey))).size} bytes)`);
  }, 120_000);
});

describe("archive", () => {
  it("closes its open leads and is never dialable again; a list mid-check can't be archived", async () => {
    await customers(["+27821110001", "+27821110002"]);
    const d = await load("Name,Phone\nA,0821110001\nB,0821110002\n");
    const meta = { ip: null, userAgent: null };
    expect((await preview({ userId: AGENT, tenantId: T, claim: true, meta })).lead?.name).toBe("A");
    const res = await archiveRoute.POST(new Request(`${base}/api/admin/lists/${d.id}/archive`, { method: "POST", headers: { origin: base } }), ctx(d.id));
    expect((await res.json()).list.state).toBe("archived");
    expect((await db.select().from(leads)).map(l => [l.state, l.closeReason, l.claimedBy])).toEqual([["done", "archived", null], ["done", "archived", null]]);
    expect(await preview({ userId: AGENT, tenantId: T, claim: true, meta })).toMatchObject({ lead: null, empty: "no_lists" });
  });
});
