import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { applyNow } from "@/lib/changesets/proposals";
import { findClientAccount } from "@/lib/clients/accounts";
import { namespacedKey } from "@/lib/config/keys";
import { addDays, zonedParts, zonedToInstant, type Day } from "@/lib/core/capacity/time";
import { DomainError } from "@/lib/core/errors";
import { createRecurrenceRule } from "@/lib/core/recurrence/rules";
import { createRecord } from "@/lib/core/records/commands";
import { createBooking } from "@/lib/core/time/bookings";
import { commentOnRecord } from "@/lib/core/card/comments";
import { logTime } from "@/lib/core/time/entries";
import type { Id } from "@/lib/core/types";
import { one, withCommandTx } from "@/lib/db/tx";

/**
 * `templates/<dir>/fixtures.json`: all synthetic, loaded through the ordinary commands as the person loading
 * it, never by SQL. Dates are relative to today in the workspace's timezone. Inside a record's values:
 * { "$ref": "atlas" }: the id of the sample record with that ref (made earlier in the list)
 * { "$who": "lee" }: a person of the sample cast, resolved to nobody
 * { "$date": -3 }: today − 3 days, as a date
 * { "$at": [1, "09:30"] }: tomorrow at 09:30 local time, as an instant
 * { "$range": [0, 4] }: a date range from today to today + 4
 * `accounts` are keyed `sample_<name>`, so a sample record never lands in a real customer's account.
 */
export interface SamplePerson { name: string; team?: string }
export interface SampleRecord { ref: string; board: string; title: string; parent?: string; account?: string; values?: Record<string, unknown> }
export interface SampleAccount { key: string; name: string }
export interface SampleTime { record: string; field: string; person: string; hours: number; day: number; at?: string; billable?: boolean; note?: string }
export interface SampleBooking { record: string; tool?: string; person?: string; start: [number, string]; hours: number; note?: string }
export interface SampleRule {
  source: string; board: string; name: string; rrule: string; start: [number, string];
  lead?: { amount: number; unit: "days" | "business_days" };
  create?: { board: string; title: string; values?: Record<string, unknown>; dueField?: string; linkField?: string };
}
/** Posted as internal. */
export interface SampleComment { record: string; body: string }
export interface Fixtures {
  /** The sample cast: who the sample records name, and the template team each one plays. */
  people: Record<string, SamplePerson>;
  accounts?: SampleAccount[];
  records: SampleRecord[];
  time?: SampleTime[];
  bookings?: SampleBooking[];
  recurrence?: SampleRule[];
  comments?: SampleComment[];
}

export interface SampleResult { records: number; accounts: number; refs: Record<string, Id> }

const invalid = (message: string) => new DomainError("validation", message);

function today(tz: string): Day { return zonedParts(Date.now(), tz).day; }

function instant(tz: string, day: number, hm: string): string {
  const [h, m] = hm.split(":").map(Number);
  return new Date(zonedToInstant(addDays(today(tz), day), h!, m!, tz)).toISOString();
}

/**
 * Resolves the `$` tokens of a sample value. A sample record names nobody (`$who` is left empty): trying a
 * template must not hand work to real colleagues, or tell them of it.
 */
function resolve(v: unknown, ctx: { tz: string; refs: Record<string, Id> }): unknown {
  if (Array.isArray(v)) return v.map((x) => resolve(x, ctx)).filter((x) => x !== undefined);
  if (!v || typeof v !== "object") return v;
  const o = v as Record<string, unknown>;
  if ("$ref" in o) {
    const id = ctx.refs[String(o.$ref)];
    if (!id) throw invalid(`Sample data names "${String(o.$ref)}" before making it.`);
    return id;
  }
  if ("$who" in o) return undefined;
  if ("$date" in o) return addDays(today(ctx.tz), Number(o.$date));
  if ("$at" in o) { const [d, hm] = o.$at as [number, string]; return instant(ctx.tz, d, hm); }
  if ("$range" in o) { const [a, b] = o.$range as [number, number]; return { start: addDays(today(ctx.tz), a), end: addDays(today(ctx.tz), b) }; }
  return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, resolve(x, ctx)]).filter(([, x]) => x !== undefined));
}

/**
 * Loads `fixtures` into the install `namespace` as `actor` (who must be able to create records on
 * its boards: an admin). The sample records are assigned to nobody and tell nobody; sample time and
 * bookings, which need a person, are `actor`'s own.
 */
export async function loadSampleData(actor: Actor, input: { namespace: string; fixtures: Fixtures }): Promise<SampleResult> {
  const { namespace, fixtures } = input;
  const tz = await withCommandTx(async (tx) => (await one<{ timezone: string }>(tx, sql`
    SELECT timezone FROM workspace WHERE id = ${actor.principal.workspaceId}`))?.timezone ?? "Europe/London");
  const refs: Record<string, Id> = {};
  const ctx = { tz, refs };
  const board = (key: string) => namespacedKey(namespace, key);

  let accounts = 0;
  for (const a of fixtures.accounts ?? []) {
    if (!a.key.startsWith("sample_")) throw invalid(`A sample client account's key starts with "sample_" (${a.key}).`);
    if (await withCommandTx((tx) => findClientAccount(tx, actor.principal.workspaceId, a.key))) continue;
    await applyNow(actor, { operations: [{ op: "create_client_account", key: a.key, name: a.name }] });
    accounts++;
  }
  for (const r of fixtures.records) {
    const row = await withCommandTx((tx) => createRecord({ tx, actor, cause: "template" }, {
      board: board(r.board), title: r.title, parentId: r.parent ? (resolve({ $ref: r.parent }, ctx) as Id) : null,
      ...(r.account ? { clientAccount: r.account } : {}),
      values: resolve(r.values ?? {}, ctx) as Record<string, unknown>,
    }));
    refs[r.ref] = row.id;
  }
  for (const t of fixtures.time ?? []) {
    await withCommandTx((tx) => logTime({ tx, actor }, {
      recordId: resolve({ $ref: t.record }, ctx) as Id, field: t.field, principalId: actor.principal.id,
      startedAt: instant(tz, t.day, t.at ?? "09:00"), durationS: Math.round(t.hours * 3600), billable: t.billable ?? true, note: t.note,
    }));
  }
  for (const b of fixtures.bookings ?? []) {
    const startsAt = instant(tz, b.start[0], b.start[1]);
    await withCommandTx((tx) => createBooking({ tx, actor }, {
      recordId: resolve({ $ref: b.record }, ctx) as Id,
      resource: b.tool ? { recordId: resolve({ $ref: b.tool }, ctx) as Id } : { principalId: actor.principal.id },
      startsAt, endsAt: new Date(Date.parse(startsAt) + b.hours * 3_600_000).toISOString(), note: b.note, allowOverlap: true,
    }));
  }
  for (const c of fixtures.comments ?? []) {
    await withCommandTx((tx) => commentOnRecord({ tx, actor }, { recordId: resolve({ $ref: c.record }, ctx) as Id, body: c.body, visibility: "internal" }));
  }
  for (const r of fixtures.recurrence ?? []) {
    await withCommandTx((tx) => createRecurrenceRule(tx, actor, {
      board: board(r.board), sourceRecordId: resolve({ $ref: r.source }, ctx) as Id, name: r.name, rrule: r.rrule,
      dtstart: `${addDays(today(tz), r.start[0])}T${r.start[1]}`,
      ...(r.lead ? { lead: r.lead } : {}),
      ...(r.create ? { create: { ...r.create, board: board(r.create.board), values: resolve(r.create.values ?? {}, ctx) as Record<string, unknown> } } : {}),
    }));
  }
  return { records: fixtures.records.length, accounts, refs };
}
