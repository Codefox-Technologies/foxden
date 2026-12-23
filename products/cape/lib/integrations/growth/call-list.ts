import { and, asc, eq, sql } from "drizzle-orm";
import {
  type ContactNumbersResponse,
} from "@codefox/shared/contracts/contact-lookup.ts";
import {
  type GrowthCallListRequest,
  type GrowthCallListResponse,
} from "@codefox/shared/contracts/growth-cape.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { contactNumbers } from "@codefox/shared/suite/fennec-messages.ts";
import { enrolmentActive } from "@codefox/shared/suite/growth-messages.ts";
import { pairedPeer } from "@codefox/shared/env";
import { env, type Env } from "@/lib/config/env";
import { db, type Tx } from "@/lib/db/client";
import { fennecLinks } from "@/lib/db/schema/fennec";
import { leadNumbers, leads, lists } from "@/lib/db/schema/lists";
import { fennecPeer } from "@/lib/fennec/settings";
import { newId } from "@/lib/ids";
import type { MappedRow, RowNumber } from "@/lib/lists/rows";
import { scrubContext, scrubRows, type ScrubList } from "@/lib/lists/scrub";
import { notHomeWords, ROW_REASON_WORDS } from "@/lib/lists/types";
import { normaliseDialled } from "@/lib/outbound/number";
import { CUSTOMERS, PHONE } from "@/lib/place-names";

/**
 * Growth's outreach puts a sequence's people on a call list Cape keeps for each call step (Growth's B6, its B5;
 * `@codefox/shared/contracts/growth-cape.ts`). Cape keeps its job: the list is a sales list of the client linked to
 * Fennec, its rows are judged by the list scrub's own rules (the admission's rules about the number and the basis), and
 * every dial from it still passes the whole admission, with one more part: Growth's answer on the person's enrolment,
 * asked just before the dial (`askGrowthBeforeDial`) and failing closed. Growth never sends a number: Cape reads the
 * person's numbers from Fennec by their contact id, signed as its lookup is.
 *
 * - `add`: the list for the sequence's step (made the first time), then a row for the person by Growth's reference,
 *   once; a person the scrub refuses (no number in Fennec, Fennec's do-not-call, a country Cape may not call, no basis
 *   for a sales call) is Cape's refusal in Cape's words, kept nowhere.
 * - `remove`: the row closes (`outreach`) and is never dialled; twice changes nothing.
 */

export const GROWTH_LIST_WORDS = {
  notLinked: `${PHONE} has no client linked to ${CUSTOMERS}, so it cannot read whom to call. Someone who manages ${PHONE} links one in Settings, ${CUSTOMERS}.`,
  noNumbers: `${CUSTOMERS} has no number for this person.`,
  fennecGone: `${CUSTOMERS} has no such person, or they are archived there.`,
  doNotCall: `${CUSTOMERS} marks this person do not call.`,
  fennecDown: `${PHONE} could not read this person's numbers from ${CUSTOMERS} just now.`,
} as const;

type Refusal = Extract<GrowthCallListResponse, { ok: false }>;
const refuse = (reason: string, words: string): Refusal => ({ ok: false, reason, words });

/** The client Growth's lists belong to: the one linked to Fennec (the oldest switched on, if there are several). */
async function fennecClient(tx: Tx): Promise<{ tenantId: string; clientId: string; by: string } | null> {
  const [row] = await tx
    .select({ tenantId: fennecLinks.tenantId, clientId: fennecLinks.clientId, by: fennecLinks.updatedBy })
    .from(fennecLinks)
    .where(eq(fennecLinks.enabled, true))
    .orderBy(asc(fennecLinks.enabledAt), asc(fennecLinks.clientId))
    .limit(1);
  return row ?? null;
}


/** The person's numbers, from Fennec, by its contact id (never from Growth). */
async function numbersFromFennec(contactId: string, e: Env): Promise<ContactNumbersResponse | null> {
  const peer = fennecPeer(e);
  if (!peer) return null;
  const r = await askPeer(contactNumbers, { contactId }, { from: "cape", to: "fennec", peer, timeoutMs: 5_000 });
  return r.ok ? r.data : null;
}

/** The list for a sequence's call step: made the first time, a ready sales list of the Fennec-linked client. */
async function listFor(tx: Tx, owner: { tenantId: string; clientId: string; by: string }, key: string, name: string): Promise<{ id: string }> {
  const [had] = await tx.select({ id: lists.id }).from(lists).where(and(eq(lists.tenantId, owner.tenantId), eq(lists.source, "growth"), eq(lists.growthKey, key)));
  if (had) return had;
  const id = newId("lst");
  const [made] = await tx
    .insert(lists)
    .values({
      id, tenantId: owner.tenantId, clientId: owner.clientId, name: name.slice(0, 120), state: "ready", purpose: "sales", salesBasis: "own-b2b", dedupe: "list",
      mapping: { phones: [] }, fileName: "outreach", fileFormat: "csv", fileBytes: 0, fileSha256: "", storageKey: "", createdBy: owner.by, mappedBy: owner.by,
      mappedAt: sql`clock_timestamp()`, readyAt: sql`clock_timestamp()`, source: "growth", growthKey: key,
    })
    .onConflictDoNothing()
    .returning({ id: lists.id });
  if (made) return made;
  const [again] = await tx.select({ id: lists.id }).from(lists).where(and(eq(lists.tenantId, owner.tenantId), eq(lists.source, "growth"), eq(lists.growthKey, key)));
  return again!;
}

/** One request from Growth's door. */
export async function growthCallList(input: GrowthCallListRequest, e: Env = env()): Promise<GrowthCallListResponse> {
  if (input.op === "remove") {
    const closed = await db
      .update(leads)
      .set({ state: "done", closedAt: sql`clock_timestamp()`, closedBy: null, closeReason: "outreach", claimedBy: null, claimedAt: null })
      .where(and(eq(leads.reference, input.ref), sql`${leads.fennecContactId} IS NOT NULL`, sql`${leads.state} <> 'done'`))
      .returning({ id: leads.id, listId: leads.listId });
    return { ok: true, listId: closed[0]?.listId ?? null, leadId: closed[0]?.id ?? null, replay: closed.length === 0 };
  }
  // Fennec is asked outside any transaction: a slow answer never holds a lock.
  const owner = await db.transaction((tx) => fennecClient(tx));
  if (!owner) return refuse("not_linked", GROWTH_LIST_WORDS.notLinked);
  const fennec = await numbersFromFennec(input.fennecContactId, e);
  if (!fennec) return refuse("fennec_unreachable", GROWTH_LIST_WORDS.fennecDown);
  if (!fennec.found) return refuse("fennec_gone", GROWTH_LIST_WORDS.fennecGone);
  if (fennec.doNotCall) return refuse("do_not_call", GROWTH_LIST_WORDS.doNotCall);
  if (!fennec.numbers.length) return refuse("no_numbers", GROWTH_LIST_WORDS.noNumbers);
  return db.transaction(async (tx) => {
    const list = await listFor(tx, owner, `${input.sequenceId}:${input.stepId}`, input.listName);
    const [had] = await tx.select({ id: leads.id, state: leads.state }).from(leads).where(and(eq(leads.listId, list.id), eq(leads.reference, input.ref)));
    if (had && had.state !== "done") return { ok: true as const, listId: list.id, leadId: had.id, replay: true };
    const scrubList: ScrubList = { id: list.id, name: input.listName, tenantId: owner.tenantId, clientId: owner.clientId, purpose: "sales", salesBasis: "own-b2b", dedupe: "list", importCustomers: false, recordedBy: owner.by };
    const ctx = await scrubContext(tx, scrubList);
    const numbers: RowNumber[] = fennec.numbers.map((n, i) => {
      const d = normaliseDialled(n.e164, ctx.homeCountry);
      return { raw: n.e164, label: n.label, position: i + 1, dialled: d.ok ? { e164: d.e164, country: d.country, kind: d.kind, display: d.display } : null, problem: d.ok ? null : "invalid" };
    });
    const row: MappedRow = { row: 1, cells: [], name: input.name, company: input.company, email: null, reference: input.ref, fields: input.note ? [{ label: "Why now", value: input.note }] : [], numbers, warnings: [] };
    const [judged] = await scrubRows(tx, ctx, [row]);
    if (!judged!.accepted) {
      const reason = judged!.reason ?? "no_basis";
      // The reason's own words, never the row's detail: that names the number, and no number goes back to Growth.
      return refuse(reason, reason === "not_za" ? notHomeWords(ctx.homeCountry) : ROW_REASON_WORDS[reason]);
    }
    // A row taken off and asked for again (the person came back into the sequence): a new row, the old one kept closed.
    const id = newId("led");
    const [{ n }] = await tx.execute<{ n: number }>(sql`SELECT COALESCE(max(row_number), 0)::int + 1 AS n FROM leads WHERE list_id = ${list.id}`);
    if (had) await tx.update(leads).set({ reference: null }).where(eq(leads.id, had.id));
    await tx.insert(leads).values({ id, tenantId: owner.tenantId, clientId: owner.clientId, listId: list.id, rowNumber: Number(n), name: input.name, company: input.company, reference: input.ref,
      fields: row.fields, warnings: judged!.numbers.filter((x) => !x.active).map((x) => `${x.label ?? `Phone ${x.position}`}: ${x.words}`), fennecContactId: input.fennecContactId });
    const kept = judged!.numbers.filter((x) => x.dialled);
    if (kept.length) {
      await tx.insert(leadNumbers).values(kept.map((x) => ({ id: newId("lnm"), leadId: id, tenantId: owner.tenantId, clientId: owner.clientId, e164: x.dialled!.e164, kind: x.dialled!.kind,
        position: x.position, label: x.label?.slice(0, 80) ?? null, raw: x.raw.slice(0, 80), active: x.active, inactiveReason: x.active ? null : x.reason, zone: x.zone, zoneSource: x.zoneSource })));
    }
    await tx.update(lists).set({ rowsAccepted: sql`${lists.rowsAccepted} + 1`, rowsTotal: sql`COALESCE(${lists.rowsTotal}, 0) + 1`, rowsDone: sql`${lists.rowsDone} + 1`, updatedAt: sql`clock_timestamp()` }).where(eq(lists.id, list.id));
    return { ok: true as const, listId: list.id, leadId: id, replay: false };
  });
}

/** Growth's origin and the pair secret, or null when this instance is not linked to Growth. */
export function growthPeer(e: Env = env()): { origin: string; secret: string } | null {
  return pairedPeer("growth", "GROWTH_CAPE_SECRET", e as unknown as Record<string, string | undefined>);
}

/**
 * Just before a dial from a Growth row: ask Growth whether the person's enrolment is still active, and keep the answer
 * on the row with its time (`growth_active`, `growth_answered_at`). Admission's rule 5 reads it under the dial's lock:
 * an answer older than a minute, or none (Growth not answering, not linked), refuses the dial; so does "not active".
 * A row that is not a Growth row is left alone.
 */
export async function askGrowthBeforeDial(leadId: string, e: Env = env()): Promise<void> {
  const [row] = await db.select({ ref: leads.reference, fennec: leads.fennecContactId }).from(leads).where(eq(leads.id, leadId));
  if (!row?.fennec || !row.ref) return;
  const peer = growthPeer(e);
  if (!peer) return;
  const answer = await askPeer(enrolmentActive, { ref: row.ref }, { from: "cape", to: "growth", peer, timeoutMs: 2_000 });
  // No answer is no answer (nor is one that could not be kept): the dial is refused at its admission (`growth_unchecked`).
  if (!answer.ok) return;
  await db.update(leads).set({ growthActive: answer.data.active, growthAnsweredAt: sql`clock_timestamp()` }).where(eq(leads.id, leadId))
    .catch(() => {});
}
