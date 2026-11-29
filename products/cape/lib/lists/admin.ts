import { csvCell } from "@codefox/shared/files/csv.ts";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod/v3";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { leadNumbers, leads, listRowsRejected, lists, listTemplates } from "@/lib/db/schema/lists";
import { clients, numbers } from "@/lib/db/schema/scope";
import { driverConfig } from "@/lib/driver/config";
import { displayCallerNumber } from "@/lib/calls/display";
import { newId } from "@/lib/ids";
import { logAccess, type RequestMeta } from "@/lib/admin/access-log";
import { ownSalesAllowed, ownSalesSetting, readCallingSettings } from "@/lib/admin/calling";
import { detectFormat, fileHead } from "./parse";
import { sameHeaders, suggestMapping } from "./rows";
import { LIST_MAX_BYTES, LIST_MAX_ROWS, ROW_REASON_WORDS, type ListDetail, type ListMapping, type ListsResponse, type ListSummary, type ReportPage,
  type ReportRow, type RowReason, type UploadRefusal } from "./types";

/**
 * Plan 03 P6: Settings → Lists — the admin's side of a list (the worker's is `process.ts`). Admin only; every change and
 * every read of rows (names and numbers) writes its access-log row.
 *
 *  - **Upload** streams the request body to `STORAGE_DIR/lists/` — hashed and counted as it goes, refused past
 *    `LIST_MAX_BYTES` — and records the list as `uploaded`. Nothing reads the file here: what it is comes from its
 *    first bytes (a zip is an .xlsx, the old .xls container is refused by name), and the worker does the rest.
 *  - **Mapping** is accepted once, from `mapping`: the kind of call, for sales what it rests on (D9 only for the client
 *    the setting names, while it is on here), how duplicates are judged, the client and line, the columns, and whether
 *    the file's reference column records existing customers. The list is then `queued`.
 *  - **The report** reads the kept rows (`leads`) and the rejected ones together, by row; the rejected rows download as
 *    a CSV with the reason beside each.
 */
export type UploadResult = { status: "ok"; list: ListSummary } | { status: "refused"; code: UploadRefusal };

export async function uploadList(actor: { userId: string; meta: RequestMeta }, tenantId: string,
  input: { storageDir: string; fileName: string; listName: string; body: ReadableStream<Uint8Array> | null }): Promise<UploadResult> {
  const listName = input.listName.trim().slice(0, 120);
  if (!listName) return { status: "refused", code: "name_required" };
  if (!input.body) return { status: "refused", code: "empty" };
  const id = newId("lst"), dir = path.resolve(input.storageDir, "lists"), part = path.join(dir, `${id}.part`);
  await mkdir(dir, { recursive: true });
  const hash = createHash("sha256");
  let bytes = 0;
  const meter = new Transform({ transform(chunk: Buffer, _enc, done) {
    bytes += chunk.length;
    if (bytes > LIST_MAX_BYTES) { done(new TooLarge()); return; }
    hash.update(chunk); done(null, chunk);
  } });
  try { await pipeline(Readable.fromWeb(input.body as import("node:stream/web").ReadableStream<Uint8Array>), meter, createWriteStream(part)); }
  catch (error) { await rm(part, { force: true }); if (error instanceof TooLarge) return { status: "refused", code: "too_large" }; throw error; }
  if (!bytes) { await rm(part, { force: true }); return { status: "refused", code: "empty" }; }
  const format = detectFormat(input.fileName, await fileHead(part));
  if (format === "old_excel" || format === "unsupported") { await rm(part, { force: true }); return { status: "refused", code: format === "old_excel" ? "old_excel" : "unsupported_format" }; }
  const storageKey = `lists/${id}.${format}`;
  await rename(part, path.resolve(input.storageDir, storageKey));
  await db.transaction(async tx => {
    await tx.insert(lists).values({ id, tenantId, name: listName, fileName: input.fileName.slice(0, 200), fileFormat: format, fileBytes: bytes,
      fileSha256: hash.digest("hex"), storageKey, createdBy: actor.userId });
    await logAccess(tx, { userId: actor.userId, action: "admin.list.upload", subject: `list:${id}`, meta: actor.meta,
      detail: { name: listName, fileName: input.fileName.slice(0, 200), bytes, format } });
  });
  return { status: "ok", list: (await summaries(tenantId, id))[0] };
}
class TooLarge extends Error {}

/** The lists, newest first, as the table shows them (`ids`: just these). */
async function summaries(tenantId: string, id?: string): Promise<ListSummary[]> {
  const rows = await db.select({ l: lists, client: clients.name, by: sql<string>`COALESCE(NULLIF(${users.name}, ''), ${users.email})`,
    remaining: sql<number | null>`CASE WHEN ${lists.state} = 'ready' THEN (SELECT count(*)::int FROM leads WHERE list_id = ${lists.id} AND state <> 'done') END` })
    .from(lists).leftJoin(clients, eq(clients.id, lists.clientId)).innerJoin(users, eq(users.id, lists.createdBy))
    .where(and(eq(lists.tenantId, tenantId), ...(id ? [eq(lists.id, id)] : []))).orderBy(desc(lists.createdAt)).limit(200);
  return rows.map(({ l, client, by, remaining }) => ({ id: l.id, name: l.name, state: l.state as ListSummary["state"], fileName: l.fileName,
    format: l.fileFormat as ListSummary["format"], bytes: l.fileBytes, clientId: l.clientId, clientLabel: client ?? null, purpose: l.purpose as ListSummary["purpose"],
    salesBasis: l.salesBasis as ListSummary["salesBasis"], dedupe: l.dedupe as ListSummary["dedupe"],
    rows: { total: l.rowsTotal, done: l.rowsDone, accepted: l.rowsAccepted, rejected: l.rowsRejected }, remaining: remaining === null ? null : Number(remaining),
    error: l.error, createdBy: by, createdAt: l.createdAt.toISOString(), readyAt: l.readyAt?.toISOString() ?? null }));
}

export async function listLists(tenantId: string): Promise<ListsResponse> {
  const templates = await db.select().from(listTemplates).where(eq(listTemplates.tenantId, tenantId)).orderBy(asc(listTemplates.name));
  const cs = await db.select({ id: clients.id, name: clients.name }).from(clients).where(eq(clients.tenantId, tenantId)).orderBy(clients.name);
  const lines = await db.select({ id: numbers.id, clientId: numbers.clientId, label: numbers.label, e164: numbers.e164 }).from(numbers)
    .where(and(eq(numbers.tenantId, tenantId), eq(numbers.driver, driverConfig().id))).orderBy(numbers.createdAt, numbers.id);
  const own = await ownSalesSetting(db, tenantId);
  const settings = await readCallingSettings(db, tenantId);
  const kinds = (ps: string[]) => ps.filter((p): p is "reply" | "service" | "sales" => p === "reply" || p === "service" || p === "sales");
  return { lists: await summaries(tenantId),
    templates: templates.map(t => ({ id: t.id, name: t.name, mapping: t.mapping, headers: t.headers, createdAt: t.createdAt.toISOString() })),
    clients: cs.map(c => ({ ...c, lines: lines.filter(l => l.clientId === c.id).map(l => ({ id: l.id, label: l.label, number: displayCallerNumber(l.e164) })) })),
    ownB2b: { allowed: ownSalesAllowed(), clientId: own?.state === "on" ? own.clientId : null, on: own?.state === "on" },
    purposes: { agent: kinds(settings.purposes.agent), lead: kinds(settings.purposes.lead) },
    limits: { maxBytes: LIST_MAX_BYTES, maxRows: LIST_MAX_ROWS } };
}

export async function listDetail(tenantId: string, id: string): Promise<ListDetail | null> {
  const [summary] = await summaries(tenantId, id);
  if (!summary) return null;
  const [l] = await db.select().from(lists).where(eq(lists.id, id));
  const templates = l.headers && l.state === "mapping" ? await db.select().from(listTemplates).where(eq(listTemplates.tenantId, tenantId)).orderBy(desc(listTemplates.createdAt)) : [];
  const match = l.headers ? templates.find(t => sameHeaders(t.headers, l.headers!)) : undefined;
  const rejectedBy = Object.fromEntries((await db.execute<{ reason: RowReason; n: number }>(sql`SELECT reason, count(*)::int AS n FROM list_rows_rejected
    WHERE list_id = ${id} GROUP BY reason`)).map(r => [r.reason, Number(r.n)]));
  const inactiveNumbersBy = Object.fromEntries((await db.execute<{ reason: RowReason; n: number }>(sql`SELECT ln.inactive_reason AS reason, count(*)::int AS n
    FROM lead_numbers ln JOIN leads ld ON ld.id = ln.lead_id WHERE ld.list_id = ${id} AND NOT ln.active GROUP BY ln.inactive_reason`)).map(r => [r.reason, Number(r.n)]));
  return { ...summary, headers: l.headers, sample: l.sample, suggestedTemplateId: match?.id ?? null,
    suggestedMapping: l.headers && !match ? suggestMapping(l.headers) : null, mapping: l.mapping, numberId: l.numberId, importCustomers: l.importCustomers,
    rejectedBy, inactiveNumbersBy, customersRecorded: l.customersRecorded };
}

const column = z.number().int().min(0).max(499);
export const mappingPut = z.object({
  purpose: z.enum(["reply", "service", "sales"]),
  salesBasis: z.enum(["evidence", "own-b2b"]).nullable().optional(),
  dedupe: z.enum(["list", "client"]),
  clientId: z.string().min(1).max(64),
  numberId: z.string().min(1).max(64).nullable().optional(),
  importCustomers: z.boolean(),
  mapping: z.object({
    name: column.nullable().optional(), firstName: column.nullable().optional(), lastName: column.nullable().optional(), company: column.nullable().optional(),
    email: column.nullable().optional(), reference: column.nullable().optional(),
    phones: z.array(z.object({ column, label: z.string().trim().max(40).nullable().optional() }).strict()).min(1, "phone_required").max(3),
    extra: z.array(column).max(8).optional(),
  }).strict(),
  saveTemplate: z.string().trim().max(80).nullable().optional(),
}).strict();

export type MapResult = { status: "ok"; list: ListDetail } | { status: "not_found" } | { status: "conflict"; code: "not_mapping" | "own_b2b_unavailable" | "no_line" }
  | { status: "invalid"; issues: { path: string; message: string }[] };

export async function mapList(actor: { userId: string; meta: RequestMeta }, tenantId: string, id: string, body: z.infer<typeof mappingPut>): Promise<MapResult> {
  const issues: { path: string; message: string }[] = [];
  const result = await db.transaction(async tx => {
    const [l] = await tx.select().from(lists).where(and(eq(lists.id, id), eq(lists.tenantId, tenantId))).for("update");
    if (!l) return { status: "not_found" } as const;
    if (l.state !== "mapping" || !l.headers) return { status: "conflict", code: "not_mapping" } as const;
    const [client] = await tx.select({ id: clients.id }).from(clients).where(and(eq(clients.id, body.clientId), eq(clients.tenantId, tenantId)));
    if (!client) issues.push({ path: "clientId", message: "That isn’t one of this instance’s clients." });
    if (body.numberId) {
      const [line] = await tx.select({ id: numbers.id }).from(numbers).where(and(eq(numbers.id, body.numberId), eq(numbers.tenantId, tenantId),
        eq(numbers.clientId, body.clientId), eq(numbers.driver, driverConfig().id)));
      if (!line) return { status: "conflict", code: "no_line" } as const;
    }
    const m = body.mapping, width = l.headers.length;
    const used = [m.name, m.firstName, m.lastName, m.company, m.email, m.reference, ...m.phones.map(p => p.column), ...(m.extra ?? [])].filter((c): c is number => c != null);
    if (used.some(c => c >= width)) issues.push({ path: "mapping", message: "A column isn’t in the file." });
    if (new Set(m.phones.map(p => p.column)).size !== m.phones.length) issues.push({ path: "mapping.phones", message: "Each phone column once." });
    if (m.name == null && m.firstName == null && m.lastName == null && m.company == null)
      issues.push({ path: "mapping.name", message: "Map a name, first and last name, or company column." });
    if (body.purpose === "sales" && !body.salesBasis) issues.push({ path: "salesBasis", message: "Say what these sales calls rest on." });
    if (body.purpose !== "sales" && body.salesBasis) issues.push({ path: "salesBasis", message: "Only a sales list has a sales basis." });
    if (body.importCustomers && m.reference == null) issues.push({ path: "importCustomers", message: "Map the customer reference column to record customers." });
    if (issues.length) return { status: "invalid", issues } as const;
    if (body.salesBasis === "own-b2b") {
      const own = await ownSalesSetting(tx, tenantId);
      if (!ownSalesAllowed() || own?.state !== "on" || own.clientId !== body.clientId) return { status: "conflict", code: "own_b2b_unavailable" } as const;
    }
    const mapping: ListMapping = { name: m.name ?? null, firstName: m.firstName ?? null, lastName: m.lastName ?? null, company: m.company ?? null,
      email: m.email ?? null, reference: m.reference ?? null, phones: m.phones.map(p => ({ column: p.column, label: p.label || null })), extra: m.extra ?? [] };
    let templateId: string | null = null;
    if (body.saveTemplate) {
      const [existing] = await tx.select({ id: listTemplates.id }).from(listTemplates).where(and(eq(listTemplates.tenantId, tenantId),
        sql`lower(${listTemplates.name}) = lower(${body.saveTemplate})`));
      if (existing) { templateId = existing.id; await tx.update(listTemplates).set({ mapping, headers: l.headers }).where(eq(listTemplates.id, existing.id)); }
      else { templateId = newId("ltp"); await tx.insert(listTemplates).values({ id: templateId, tenantId, name: body.saveTemplate, mapping, headers: l.headers, createdBy: actor.userId }); }
    }
    await tx.update(lists).set({ state: "queued", purpose: body.purpose, salesBasis: body.purpose === "sales" ? body.salesBasis! : null, dedupe: body.dedupe,
      clientId: body.clientId, numberId: body.numberId ?? null, importCustomers: body.importCustomers, mapping, templateId, mappedBy: actor.userId,
      mappedAt: sql`clock_timestamp()`, updatedAt: sql`clock_timestamp()` }).where(eq(lists.id, id));
    await logAccess(tx, { userId: actor.userId, action: "admin.list.map", subject: `list:${id}`, meta: actor.meta,
      detail: { purpose: body.purpose, salesBasis: body.salesBasis ?? null, dedupe: body.dedupe, clientId: body.clientId, importCustomers: body.importCustomers,
        template: body.saveTemplate ?? null } });
    return { status: "ok" } as const;
  });
  if (result.status !== "ok") return result;
  return { status: "ok", list: (await listDetail(tenantId, id))! };
}

export type ArchiveResult = { status: "ok"; list: ListDetail } | { status: "not_found" } | { status: "conflict"; code: "processing" | "archived" };
/** Never dialable again: its open leads close (`archived`); a lead an agent holds is refused at her Call (`list_not_ready`). */
export async function archiveList(actor: { userId: string; meta: RequestMeta }, tenantId: string, id: string): Promise<ArchiveResult> {
  const r = await db.transaction(async tx => {
    const [l] = await tx.select().from(lists).where(and(eq(lists.id, id), eq(lists.tenantId, tenantId))).for("update");
    if (!l) return { status: "not_found" } as const;
    if (l.state === "processing") return { status: "conflict", code: "processing" } as const;
    if (l.state === "archived") return { status: "conflict", code: "archived" } as const;
    await tx.update(lists).set({ state: "archived", archivedBy: actor.userId, archivedAt: sql`clock_timestamp()`, updatedAt: sql`clock_timestamp()` }).where(eq(lists.id, id));
    await tx.update(leads).set({ state: "done", claimedBy: null, claimedAt: null, closedAt: sql`clock_timestamp()`, closedBy: actor.userId, closeReason: "archived" })
      .where(and(eq(leads.listId, id), inArray(leads.state, ["new", "previewing", "resting", "blocked"])));
    await logAccess(tx, { userId: actor.userId, action: "admin.list.archive", subject: `list:${id}`, meta: actor.meta });
    return { status: "ok" } as const;
  });
  return r.status === "ok" ? { status: "ok", list: (await listDetail(tenantId, id))! } : r;
}

export const REPORT_PAGE = 100;
/** The per-row report: kept and rejected rows together, in file order, 100 a page. */
export async function reportRows(tenantId: string, id: string, q: { filter: "all" | "accepted" | "rejected"; reason: RowReason | null; page: number }):
  Promise<ReportPage | null> {
  const [l] = await db.select({ id: lists.id }).from(lists).where(and(eq(lists.id, id), eq(lists.tenantId, tenantId)));
  if (!l) return null;
  const accepted = sql`SELECT row_number, 'accepted' AS status, NULL::text AS reason, NULL::text AS detail, id AS lead_id, name, warnings, NULL::jsonb AS cells
    FROM leads WHERE list_id = ${id}`;
  const rejected = sql`SELECT row_number, 'rejected' AS status, reason, detail, NULL::text AS lead_id, NULL::text AS name, '[]'::jsonb AS warnings, cells
    FROM list_rows_rejected WHERE list_id = ${id} ${q.reason ? sql`AND reason = ${q.reason}` : sql``}`;
  const union = q.filter === "accepted" ? accepted : q.filter === "rejected" || q.reason ? rejected : sql`${accepted} UNION ALL ${rejected}`;
  const [{ n }] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM (${union}) r`);
  const page = Math.max(1, q.page);
  const rows = await db.execute<{ row_number: number; status: "accepted" | "rejected"; reason: RowReason | null; detail: string | null; lead_id: string | null;
    name: string | null; warnings: string[]; cells: string[] | null }>(sql`SELECT * FROM (${union}) r ORDER BY row_number LIMIT ${REPORT_PAGE} OFFSET ${(page - 1) * REPORT_PAGE}`);
  const leadIds = rows.flatMap(r => (r.lead_id ? [r.lead_id] : []));
  const nums = leadIds.length ? await db.select().from(leadNumbers).where(inArray(leadNumbers.leadId, leadIds)).orderBy(leadNumbers.position) : [];
  const [mapped] = await db.select({ mapping: lists.mapping }).from(lists).where(eq(lists.id, id));
  const out: ReportRow[] = rows.map(r => {
    if (r.status === "accepted") return { row: r.row_number, status: "accepted", reason: null, detail: null, name: r.name,
      numbers: nums.filter(n => n.leadId === r.lead_id).map(n => ({ display: displayCallerNumber(n.e164), active: n.active, reason: n.inactiveReason as RowReason | null })),
      warnings: r.warnings };
    const cells = r.cells ?? [], m = mapped?.mapping;
    const pick = (c: number | null | undefined) => (c == null ? "" : (cells[c] ?? "").trim());
    const name = m ? pick(m.name) || [pick(m.firstName), pick(m.lastName)].filter(Boolean).join(" ") || pick(m.company) : "";
    return { row: r.row_number, status: "rejected", reason: r.reason, detail: r.detail ?? (r.reason ? ROW_REASON_WORDS[r.reason] : null), name: name || null,
      numbers: (m?.phones ?? []).map(p => pick(p.column)).filter(Boolean).map(raw => ({ display: raw, active: false, reason: null })), warnings: [] };
  });
  return { rows: out, page, pages: Math.max(1, Math.ceil(Number(n) / REPORT_PAGE)), total: Number(n) };
}

/** The rejected rows as uploaded, with a Reason and a Detail column — a CSV the admin can fix and upload again. Streamed. */
export async function* rejectedCsv(tenantId: string, id: string): AsyncGenerator<string> {
  const [l] = await db.select({ headers: lists.headers }).from(lists).where(and(eq(lists.id, id), eq(lists.tenantId, tenantId)));
  if (!l) return;
  // A cell a spreadsheet would run as a formula is defused with a leading ' (a phone number like +27 82 … is left as it
  // is): the suite's one guard, `@codefox/shared/files/csv.ts`.
  const esc = (v: string) => csvCell(v);
  // A UTF-8 BOM, so Excel opens the file in the right encoding.
  yield `﻿${[...(l.headers ?? []), "Reason", "Detail"].map(esc).join(",")}\r\n`;
  let after = 0;
  for (;;) {
    const page = await db.select().from(listRowsRejected).where(and(eq(listRowsRejected.listId, id), sql`${listRowsRejected.rowNumber} > ${after}`))
      .orderBy(listRowsRejected.rowNumber).limit(1000);
    if (!page.length) return;
    yield page.map(r => [...r.cells, ROW_REASON_WORDS[r.reason as RowReason] ?? r.reason, r.detail ?? ""].map(esc).join(",")).join("\r\n") + "\r\n";
    after = page[page.length - 1].rowNumber;
  }
}
