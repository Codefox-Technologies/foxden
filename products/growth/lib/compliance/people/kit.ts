import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { mailboxSql } from "@/lib/feedback/mailbox";
import type { Json, LeftContacts, PersonData, PersonSubject } from "../types";

/**
 * What an area's `person` is made of: parts, each one kind of row found by the subject's contacts, mailbox or
 * handles. The file reads each part a page at a time (the cursor is the part and the offset).
 */

export const PERSON_PAGE = 200;

export interface PersonPart {
  kind: string;
  from(s: PersonSubject): SQL;
  at: SQL;
  /** The row's own columns, `expr AS name, ...`: never an internal id another table could join. */
  select: SQL;
  /** A stable tie-break after `at`. */
  order: SQL;
  /** Kept by an erase: a no the person gave (Do not mail, listening's forgotten list), so the dialog never says it goes. */
  stays?: true;
}

/** The subject's contacts, for `contact_id IN (...)`; false when it has none. */
export const byContacts = (column: SQL, s: PersonSubject): SQL =>
  s.contactIds.length
    ? sql`${column} IN (${sql.join(
        s.contactIds.map((id) => sql`${id}`),
        sql`, `,
      )})`
    : sql`false`;

const listOf = (ids: readonly string[]): SQL =>
  sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );

/**
 * A row tied to none of the contacts an erase leaves (Fennec manages them): not theirs by its contact column, nor at
 * one's exact address. Every row when the erase leaves none.
 */
export function notLeft(left: LeftContacts, by: { contact?: SQL; address?: SQL }): SQL {
  const tied: SQL[] = [];
  if (by.contact && left.contactIds.length) tied.push(sql`coalesce(${by.contact} IN (${listOf(left.contactIds)}), false)`);
  if (by.address && left.addresses.length) tied.push(sql`coalesce(lower(${by.address}) IN (${listOf(left.addresses)}), false)`);
  return tied.length ? sql`NOT (${sql.join(tied, sql` OR `)})` : sql`true`;
}

/** Lower-cased first, as the index reads it. */
export const byMailbox = (column: SQL, s: PersonSubject): SQL => sql`${mailboxSql(sql`lower(${column})`)} = ${s.mailboxes[0] ?? ""}`;

const iso = (v: unknown): string | null => (v === null || v === undefined ? null : new Date(v as string).toISOString());

/** A row as the file holds it: times in ISO 8601, nothing undefined. */
function plain(row: Record<string, unknown>): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const [k, v] of Object.entries(row)) out[k] = v instanceof Date ? v.toISOString() : v === undefined ? null : (v as Json);
  return out;
}

/** Undefined at the part's start; null when the cursor is not one this app wrote. */
function keyOf(raw: string | undefined): { at: string | null; order: string } | null | undefined {
  if (raw === undefined) return undefined;
  try {
    const v = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown;
    return Array.isArray(v) && v.length === 2 && (v[0] === null || typeof v[0] === "string") && typeof v[1] === "string" ? { at: v[0], order: v[1] } : null;
  } catch {
    return null;
  }
}

export function personOf(title: string, parts: readonly PersonPart[], more: Pick<PersonData, "erase" | "outside" | "stops"> = {}): PersonData {
  return {
    async find(dbx, s) {
      const spans = await Promise.all(
        parts.map(async (p) => {
          const [row] = (await dbx.execute(sql`SELECT count(*)::int AS n, min(${p.at}) AS lo, max(${p.at}) AS hi ${p.from(s)}`)) as unknown as Array<{ n: number; lo: unknown; hi: unknown }>;
          return { n: Number(row?.n ?? 0), lo: iso(row?.lo), hi: iso(row?.hi), stays: p.stays === true };
        }),
      );
      const count = spans.reduce((n, x) => n + x.n, 0);
      if (!count) return null;
      const los = spans.map((x) => x.lo).filter((x): x is string => x !== null).sort();
      const his = spans.map((x) => x.hi).filter((x): x is string => x !== null).sort();
      const stays = spans.reduce((n, x) => n + (x.stays ? x.n : 0), 0);
      return { title, count, from: los[0] ? new Date(los[0]) : null, to: his.at(-1) ? new Date(his.at(-1)!) : null, ...(stays ? { stays } : {}) };
    },
    async export(dbx, s, cursor, limit = PERSON_PAGE) {
      const [head, raw] = (cursor ?? "0").split(":", 2);
      const i = Number(head);
      const part = parts[i];
      const size = Math.min(Math.max(1, Math.floor(limit)), PERSON_PAGE);
      const after = keyOf(raw);
      if (!part || !Number.isInteger(i) || after === null) return { rows: [], next: null };
      // A page starts after the last row of the one before (its time to the microsecond, then its tie-break), never at an
      // offset: a row erased or added meanwhile moves nothing. The part's own WHERE stays whole inside the inner query.
      const rows = (await dbx.execute(sql`
        SELECT * FROM (
          SELECT ${part.at} AS at, to_char((${part.at})::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS person_at_key,
            jsonb_build_array(${part.order})::text AS person_order_key, ${part.select} ${part.from(s)}
        ) q
        WHERE ${
          !after
            ? sql`true`
            : after.at === null
              ? sql`q.person_at_key IS NULL AND q.person_order_key::jsonb > ${after.order}::jsonb`
              : sql`(q.person_at_key IS NULL OR q.at::timestamptz > ${after.at}::timestamptz OR (q.at::timestamptz = ${after.at}::timestamptz AND q.person_order_key::jsonb > ${after.order}::jsonb))`
        }
        ORDER BY q.at NULLS LAST, q.person_order_key::jsonb
        LIMIT ${size}`)) as unknown as Array<Record<string, unknown>>;
      const last = rows.at(-1);
      const next = rows.length === size && last ? `${i}:${Buffer.from(JSON.stringify([last.person_at_key ?? null, last.person_order_key])).toString("base64url")}` : i + 1 < parts.length ? `${i + 1}` : null;
      return {
        rows: rows.map(({ person_at_key: _a, person_order_key: _o, ...r }) => plain({ kind: part.kind, ...r, at: iso(r.at) })),
        next,
      };
    },
    ...more,
  };
}

export async function countOf(dbx: DbOrTx, from: SQL): Promise<number> {
  const [row] = (await dbx.execute(sql`SELECT count(*)::int AS n ${from}`)) as unknown as Array<{ n: number }>;
  return Number(row?.n ?? 0);
}
