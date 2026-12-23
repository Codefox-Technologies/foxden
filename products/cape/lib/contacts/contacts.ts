import { and, eq, sql as dsql } from "drizzle-orm";
import { activeLink } from "@/lib/fennec/settings";
import { db, type DbOrTx } from "@/lib/db/client";
import { contactNumbers, contacts } from "@/lib/db/schema/contacts";
import { clients } from "@/lib/db/schema/scope";
import { homeCountryOf } from "@/lib/admin/calling";
import { logAccess, type RequestMeta } from "@/lib/admin/access-log";
import { contactSql, type CallerContact } from "@/lib/calls/caller-history";
import { displayCallerNumber } from "@/lib/calls/display";
import { numberKey } from "@/lib/calls/number-key";
import { visibleSql, type Viewer } from "@/lib/calls/query";
import { env } from "@/lib/config/env";
import { newId } from "@/lib/ids";
import { normaliseDialled } from "@/lib/outbound/number";
import { blank, type CreateInput, type NumberLabel, type UpdateInput } from "./input";
import { readNumbers } from "./numbers";
import { CUSTOMERS, PHONE } from "@/lib/place-names";

/**
 * A contact belongs to one client, and calls are matched to it by its numbers on that client, through the keyed hash (the few rows not keyed
 * yet, on the number itself). Only calls the viewer may open are counted (`visibleSql`).
 */
export interface ContactNumber { e164: string; display: string; label: NumberLabel }
export interface LastCall { interactionId: string; startedAt: string; direction: "inbound" | "outbound"; contact: CallerContact }
export interface ContactSummary {
  id: string; name: string; company: string | null; clientId: string; clientLabel: string;
  numbers: ContactNumber[]; archived: boolean; lastCall: LastCall | null;
}
export interface ContactDetail extends ContactSummary {
  email: string | null; notes: string | null;
  createdBy: { id: string; name: string }; createdAt: string;
  updatedBy: { id: string; name: string } | null; updatedAt: string;
  archivedBy: { id: string; name: string } | null; archivedAt: string | null;
}
export interface ContactRef { id: string; name: string; company: string | null; clientId: string }
export interface ClientOption { id: string; name: string }

export type Refusal = { ok: false; status: number; code: string; message: string; issues?: { path: string; message: string }[]; contactId?: string };

export const PAGE_SIZE = 50;
/** drizzle spreads a bare JS array into a list of parameters. */
const arr = (xs: string[]) => dsql`ARRAY[${dsql.join(xs.map(x => dsql`${x}`), dsql`, `)}]::text[]`;
const iso = (d: Date | string) => new Date(d).toISOString();
const person = (id: string | null, name: string | null) => id ? { id, name: name || "Someone" } : null;

export async function tenantClients(tenantId: string): Promise<ClientOption[]> {
  return db.select({ id: clients.id, name: clients.name }).from(clients).where(eq(clients.tenantId, tenantId)).orderBy(clients.name);
}

async function numbersOf(q: DbOrTx, ids: string[]): Promise<Map<string, ContactNumber[]>> {
  const out = new Map<string, ContactNumber[]>();
  if (!ids.length) return out;
  const rows = await q.execute<{ contact_id: string; e164: string; label: NumberLabel }>(dsql`
    SELECT contact_id, e164, label FROM contact_numbers WHERE contact_id = ANY(${arr(ids)}) ORDER BY contact_id, position, e164`);
  for (const r of rows) {
    const list = out.get(r.contact_id) ?? [];
    list.push({ e164: r.e164, display: displayCallerNumber(r.e164), label: r.label });
    out.set(r.contact_id, list);
  }
  return out;
}

/**
 * Scoped to each contact's client and to what the viewer may open. A dial that was never placed is no call with the
 * person.
 */
function matchedCalls(tenantId: string, viewer: Viewer, pairs: { contactId: string; clientId: string; e164: string }[]) {
  const secret = env().APP_SECRET;
  const keys = pairs.map(p => numberKey(secret, tenantId, p.e164).toString("hex"));
  return dsql`(SELECT m.contact_id, m.e164, i.id, i.started_at, i.closed_at, i.direction, i.state, i.outcome, i.tenant_id
    FROM unnest(${arr(pairs.map(p => p.contactId))}, ${arr(pairs.map(p => p.clientId))}, ${arr(pairs.map(p => p.e164))}, ${arr(keys)})
      AS m(contact_id, client_id, e164, key)
    JOIN caller_numbers cn ON cn.client_id = m.client_id
      AND (cn.number_key = decode(m.key, 'hex') OR (cn.number_key IS NULL AND cn.number_class = 'presented' AND cn.e164 = m.e164))
    JOIN interactions i ON i.id = cn.interaction_id
    WHERE NOT (i.direction = 'outbound' AND i.outcome = 'not-dialled') AND ${visibleSql(viewer)})`;
}

async function lastCalls(tenantId: string, viewer: Viewer, list: { id: string; clientId: string; numbers: ContactNumber[] }[]): Promise<Map<string, LastCall>> {
  const pairs = list.flatMap(c => c.numbers.map(n => ({ contactId: c.id, clientId: c.clientId, e164: n.e164 })));
  const out = new Map<string, LastCall>();
  if (!pairs.length) return out;
  const rows = await db.execute<{ contact_id: string; id: string; started_at: Date; direction: LastCall["direction"]; contact: CallerContact }>(dsql`
    SELECT DISTINCT ON (k.contact_id) k.contact_id, k.id, k.started_at, k.direction, ${contactSql} AS contact
    FROM ${matchedCalls(tenantId, viewer, pairs)} k JOIN interactions i ON i.id = k.id
    ORDER BY k.contact_id, k.started_at DESC, k.id DESC`);
  for (const r of rows) out.set(r.contact_id, { interactionId: r.id, startedAt: iso(r.started_at), direction: r.direction, contact: r.contact });
  return out;
}

export async function listContacts(tenantId: string, viewer: Viewer, opts: { query?: string; page?: number; archived?: boolean } = {}):
  Promise<{ contacts: ContactSummary[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, Math.floor(opts.page ?? 1));
  const query = opts.query?.trim().slice(0, 100) ?? "";
  let match = dsql`TRUE`;
  if (query) {
    const like = `%${query.replace(/[\\%_]/g, c => `\\${c}`)}%`;
    const digits = query.replace(/\D/g, "");
    const typed = normaliseDialled(query, await homeCountryOf(db, tenantId));
    const byNumber = typed.ok ? dsql` OR n.e164 = ${typed.e164}`
      : digits.length >= 3 ? dsql` OR n.e164 LIKE ${`%${digits.replace(/^0/, "")}%`}` : dsql``;
    match = dsql`(c.name ILIKE ${like} OR c.company ILIKE ${like}
      OR EXISTS (SELECT 1 FROM contact_numbers n WHERE n.contact_id = c.id AND (FALSE${byNumber})))`;
  }
  const where = dsql`c.tenant_id = ${tenantId} AND c.archived_at IS ${opts.archived ? dsql`NOT NULL` : dsql`NULL`} AND ${match}`;
  const [{ n }] = await db.execute<{ n: number }>(dsql`SELECT count(*)::int AS n FROM contacts c WHERE ${where}`);
  const rows = await db.execute<{ id: string; name: string; company: string | null; client_id: string; client_label: string; archived_at: Date | null }>(dsql`
    SELECT c.id, c.name, c.company, c.client_id, cl.name AS client_label, c.archived_at
    FROM contacts c JOIN clients cl ON cl.id = c.client_id WHERE ${where}
    ORDER BY lower(c.name), c.id LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`);
  const nums = await numbersOf(db, rows.map(r => r.id));
  const shaped = rows.map(r => ({ id: r.id, clientId: r.client_id, numbers: nums.get(r.id) ?? [] }));
  const last = await lastCalls(tenantId, viewer, shaped);
  return { total: n, page, pageSize: PAGE_SIZE, contacts: rows.map(r => ({ id: r.id, name: r.name, company: r.company, clientId: r.client_id,
    clientLabel: r.client_label, numbers: nums.get(r.id) ?? [], archived: r.archived_at !== null, lastCall: last.get(r.id) ?? null })) };
}

/** One contact of the tenant, for its form; null when there is none. */
export async function getContact(tenantId: string, viewer: Viewer, id: string): Promise<ContactDetail | null> {
  const [r] = await db.execute<{ id: string; name: string; company: string | null; email: string | null; notes: string | null; client_id: string;
    client_label: string; created_by: string; creator: string | null; created_at: Date; updated_by: string | null; updater: string | null; updated_at: Date;
    archived_by: string | null; archiver: string | null; archived_at: Date | null }>(dsql`
    SELECT c.*, cl.name AS client_label, cu.name AS creator, uu.name AS updater, au.name AS archiver
    FROM contacts c JOIN clients cl ON cl.id = c.client_id
    LEFT JOIN users cu ON cu.id = c.created_by LEFT JOIN users uu ON uu.id = c.updated_by LEFT JOIN users au ON au.id = c.archived_by
    WHERE c.id = ${id} AND c.tenant_id = ${tenantId}`);
  if (!r) return null;
  const numbers = (await numbersOf(db, [r.id])).get(r.id) ?? [];
  const last = await lastCalls(tenantId, viewer, [{ id: r.id, clientId: r.client_id, numbers }]);
  return { id: r.id, name: r.name, company: r.company, email: r.email, notes: r.notes, clientId: r.client_id, clientLabel: r.client_label, numbers,
    archived: r.archived_at !== null, lastCall: last.get(r.id) ?? null,
    createdBy: person(r.created_by, r.creator)!, createdAt: iso(r.created_at), updatedBy: person(r.updated_by, r.updater), updatedAt: iso(r.updated_at),
    archivedBy: person(r.archived_by, r.archiver), archivedAt: r.archived_at ? iso(r.archived_at) : null };
}

/** The live contact each typed number belongs to (on `clientId`, else on any of the tenant's clients, by name), or null. */
export async function findByNumbers(tenantId: string, typed: string[], clientId?: string): Promise<Record<string, ContactRef | null>> {
  const home = await homeCountryOf(db, tenantId);
  const read = new Map(typed.map(t => [t, normaliseDialled(t, home)] as const));
  const e164s = [...new Set([...read.values()].flatMap(n => n.ok ? [n.e164] : []))];
  const rows = e164s.length ? await db.execute<{ e164: string; id: string; name: string; company: string | null; client_id: string }>(dsql`
    SELECT DISTINCT ON (n.e164) n.e164, c.id, c.name, c.company, c.client_id
    FROM contact_numbers n JOIN contacts c ON c.id = n.contact_id
    WHERE n.active AND c.tenant_id = ${tenantId} AND n.e164 = ANY(${arr(e164s)}) ${clientId ? dsql`AND c.client_id = ${clientId}` : dsql``}
    ORDER BY n.e164, lower(c.name), c.id`) : [];
  const by = new Map(rows.map(r => [r.e164, { id: r.id, name: r.name, company: r.company, clientId: r.client_id }]));
  return Object.fromEntries(typed.map(t => { const n = read.get(t)!; return [t, n.ok ? by.get(n.e164) ?? null : null]; }));
}

async function clientFor(tenantId: string, clientId: string | undefined): Promise<string | Refusal> {
  const all = await tenantClients(tenantId);
  if (clientId) return all.some(c => c.id === clientId) ? clientId
    : { ok: false, status: 400, code: "invalid_request", message: "That client isn’t one of this centre’s.", issues: [{ path: "clientId", message: "Choose one of the clients listed." }] };
  if (all.length === 1) return all[0].id;
  return all.length ? { ok: false, status: 400, code: "client_required", message: "Choose which client this person is a customer of.", issues: [{ path: "clientId", message: "Choose a client." }] }
    : { ok: false, status: 409, code: "no_client", message: "This centre has no client yet, so a contact can’t be saved. A manager sets one up in Settings." };
}

async function numberTaken(q: DbOrTx, clientId: string, e164s: string[], except: string | null): Promise<Refusal | null> {
  const [taken] = await q.execute<{ e164: string; id: string; name: string }>(dsql`SELECT n.e164, c.id, c.name FROM contact_numbers n JOIN contacts c ON c.id = n.contact_id
    WHERE n.active AND n.client_id = ${clientId} AND n.e164 = ANY(${arr(e164s)}) ${except ? dsql`AND n.contact_id <> ${except}` : dsql``} LIMIT 1`);
  return taken ? { ok: false, status: 409, code: "number_taken", contactId: taken.id,
    message: `${displayCallerNumber(taken.e164)} is already saved for ${taken.name}. Open that contact to change it, or use another number.` } : null;
}

async function writeNumbers(q: DbOrTx, contactId: string, clientId: string, numbers: { e164: string; label: NumberLabel }[]) {
  await q.delete(contactNumbers).where(eq(contactNumbers.contactId, contactId));
  await q.insert(contactNumbers).values(numbers.map((n, position) => ({ contactId, clientId, e164: n.e164, label: n.label, position })));
}

/** A colleague saved the same number at the same moment. */
const isTaken = (error: unknown) => (error as { code?: string; cause?: { code?: string } })?.code === "23505"
  || (error as { cause?: { code?: string } })?.cause?.code === "23505";
const raced: Refusal = { ok: false, status: 409, code: "number_taken", message: "A colleague saved one of these numbers just now. Search for it, or use another number." };

export async function createContact(tenantId: string, by: { userId: string; meta: RequestMeta }, input: CreateInput): Promise<{ ok: true; id: string } | Refusal> {
  const client = await clientFor(tenantId, input.clientId);
  if (typeof client !== "string") return client;
  // One address book: while this client is linked to Fennec its people are Fennec's, and Cape saves no second copy.
  if (await activeLink(db, client)) return { ok: false, status: 409, code: "in_fennec", message: `This client’s people are kept in ${CUSTOMERS}. Add the person there, or add the caller to ${CUSTOMERS} as a lead from the call.` };
  const read = readNumbers(input.numbers, await homeCountryOf(db, tenantId));
  if (!read.ok) return { ok: false, status: 400, code: "invalid_request", message: `Check the numbers: ${PHONE} can’t read one of them.`, issues: read.issues };
  const id = newId("ctc");
  try {
    return await db.transaction(async tx => {
      const taken = await numberTaken(tx, client, read.numbers.map(n => n.e164), null);
      if (taken) return taken;
      await tx.insert(contacts).values({ id, tenantId, clientId: client, name: input.name.trim(), company: blank(input.company), email: blank(input.email),
        notes: blank(input.notes), createdBy: by.userId });
      await writeNumbers(tx, id, client, read.numbers);
      await logAccess(tx, { userId: by.userId, action: "contact.create", subject: `contact:${id}`, meta: by.meta });
      return { ok: true as const, id };
    });
  } catch (error) { if (isTaken(error)) return raced; throw error; }
}

const notFound: Refusal = { ok: false, status: 404, code: "not_found", message: "This contact isn’t there any more. Go back to Contacts to find who you need." };
const archivedRefusal: Refusal = { ok: false, status: 409, code: "archived", message: "This contact is archived, so it can’t be changed. Save the person as a new contact instead." };

export async function updateContact(tenantId: string, by: { userId: string; meta: RequestMeta }, id: string, input: UpdateInput): Promise<{ ok: true } | Refusal> {
  const [row] = await db.select().from(contacts).where(and(eq(contacts.id, id), eq(contacts.tenantId, tenantId)));
  if (!row) return notFound;
  if (row.archivedAt) return archivedRefusal;
  const read = input.numbers ? readNumbers(input.numbers, await homeCountryOf(db, tenantId)) : null;
  if (read && !read.ok) return { ok: false, status: 400, code: "invalid_request", message: `Check the numbers: ${PHONE} can’t read one of them.`, issues: read.issues };
  const patch = { ...(input.name !== undefined ? { name: input.name.trim() } : {}), ...(input.company !== undefined ? { company: blank(input.company) } : {}),
    ...(input.email !== undefined ? { email: blank(input.email) } : {}), ...(input.notes !== undefined ? { notes: blank(input.notes) } : {}) };
  try {
    return await db.transaction(async tx => {
      if (read?.ok) {
        const taken = await numberTaken(tx, row.clientId, read.numbers.map(n => n.e164), id);
        if (taken) return taken;
        await writeNumbers(tx, id, row.clientId, read.numbers);
      }
      await tx.update(contacts).set({ ...patch, updatedBy: by.userId, updatedAt: new Date() }).where(eq(contacts.id, id));
      await logAccess(tx, { userId: by.userId, action: "contact.update", subject: `contact:${id}`, meta: by.meta,
        detail: { fields: [...Object.keys(patch), ...(read ? ["numbers"] : [])] } });
      return { ok: true as const };
    });
  } catch (error) { if (isTaken(error)) return raced; throw error; }
}

export async function archiveContact(tenantId: string, by: { userId: string; meta: RequestMeta }, id: string): Promise<{ ok: true } | Refusal> {
  return db.transaction(async tx => {
    const [row] = await tx.select().from(contacts).where(and(eq(contacts.id, id), eq(contacts.tenantId, tenantId))).for("update");
    if (!row) return notFound;
    if (row.archivedAt) return { ok: false, status: 409, code: "archived", message: "This contact is already archived." };
    await tx.update(contacts).set({ archivedAt: new Date(), archivedBy: by.userId }).where(eq(contacts.id, id));
    await tx.update(contactNumbers).set({ active: false }).where(eq(contactNumbers.contactId, id));
    await logAccess(tx, { userId: by.userId, action: "contact.archive", subject: `contact:${id}`, meta: by.meta, detail: { name: row.name } });
    return { ok: true as const };
  });
}

export async function restoreContact(tenantId: string, by: { userId: string; meta: RequestMeta }, id: string): Promise<{ ok: true } | Refusal> {
  try {
    return await db.transaction(async tx => {
      const [row] = await tx.select().from(contacts).where(and(eq(contacts.id, id), eq(contacts.tenantId, tenantId))).for("update");
      if (!row) return notFound;
      if (!row.archivedAt) return { ok: false, status: 409, code: "not_archived", message: `${row.name} isn’t archived, so there’s nothing to restore.` };
      const mine = await tx.select({ e164: contactNumbers.e164 }).from(contactNumbers).where(eq(contactNumbers.contactId, id));
      const taken = mine.length ? await numberTaken(tx, row.clientId, mine.map(n => n.e164), id) : null;
      if (taken) return { ...taken, message: `${row.name} can’t be restored: ${taken.message.replace(/ Open that contact.*$/, "")} Remove the number from that contact first, or save ${row.name} again with another number.` };
      await tx.update(contacts).set({ archivedAt: null, archivedBy: null, updatedBy: by.userId, updatedAt: new Date() }).where(eq(contacts.id, id));
      await tx.update(contactNumbers).set({ active: true }).where(eq(contactNumbers.contactId, id));
      await logAccess(tx, { userId: by.userId, action: "contact.restore", subject: `contact:${id}`, meta: by.meta, detail: { name: row.name } });
      return { ok: true as const };
    });
  } catch (error) { if (isTaken(error)) return raced; throw error; }
}
