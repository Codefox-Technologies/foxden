import { sql, type SQL } from "drizzle-orm";
import { getDb, type Tx } from "./client";
import { isDomainError } from "@/lib/core/errors";
import { admitOrThrow } from "@/lib/ops/fence";

export type { Tx };

/** The SQLSTATE of a postgres-js error, possibly wrapped by drizzle. */
export function pgCode(e: unknown): string | undefined {
  const x = e as { code?: unknown; cause?: { code?: unknown } };
  if (typeof x?.code === "string") return x.code;
  if (typeof x?.cause?.code === "string") return x.cause.code;
  return undefined;
}

const RETRY_CODES = new Set(["40001", "40P01"]);
// A per-type table altered between a reader's snapshot and its query
// (column dropped / table gone): re-run with a fresh snapshot.
const DDL_RACE_CODES = new Set(["42703", "42P01"]);

/**
 * READ COMMITTED with row locks. Retries the whole callback on serialization failure / deadlock, on
 * DomainError('schema_generation_changed'), and on a column or table that vanished under it: a command holds
 * only its OWN type's gate, so reading a linked type's table can race that type's DDL. Under the maintenance
 * fence (lib/ops/fence) a command outside admitted work throws MaintenanceError and commits nothing.
 */
export async function withCommandTx<T>(fn: (tx: Tx) => Promise<T>, opts: { retries?: number; statementTimeoutMs?: number } = {}): Promise<T> {
  return admitOrThrow(() => commandTx(fn, opts));
}

async function commandTx<T>(fn: (tx: Tx) => Promise<T>, opts: { retries?: number; statementTimeoutMs?: number }): Promise<T> {
  const retries = opts.retries ?? 3;
  for (let attempt = 0; ; attempt++) {
    let seen: Map<string, number> | undefined;
    try {
      return await getDb().transaction(async (tx) => {
        // A write transaction's xid holds live delivery back for the whole database, so user-triggerable long paths
        // bound their statements here and their loops by a time budget. Not transaction_timeout: that ends the
        // SESSION, and postgres.js 3.4 then throws an uncaught TypeError on the dead socket.
        if (opts.statementTimeoutMs) await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(opts.statementTimeoutMs))}`));
        try { return await fn(tx); } finally { seen = generationsSeen.get(tx); }
      });
    } catch (e) {
      const code = pgCode(e) ?? "";
      const retryable =
        RETRY_CODES.has(code) || DDL_RACE_CODES.has(code) || (isDomainError(e) && e.code === "schema_generation_changed");
      if (attempt >= retries) throw e;
      if (retryable) continue;
      // A conversion's ALTER … TYPE on a linked or parent type raises no 42703:
      // the command parses against the new column type (42883, 42804, 22P02 …).
      // If any type this command read has a new generation, the error may be
      // that race: re-run with fresh definitions.
      if (seen?.size && (await generationsMoved(seen))) continue;
      throw e;
    }
  }
}

/** Every request's reads (definitions + values) run in ONE repeatable-read, read-only snapshot. */
export async function withReadSnapshot<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    let seen: Map<string, number> | undefined;
    let result: T;
    try {
      result = await getDb().transaction(async (tx) => {
        snapshotReads.set(tx, new Map());
        try { return await fn(tx); } finally { seen = generationsSeen.get(tx); }
      }, { isolationLevel: "repeatable read", accessMode: "read only" });
    } catch (e) {
      if (attempt >= 2) throw e;
      if (DDL_RACE_CODES.has(pgCode(e) ?? "")) continue;
      // The empty-table case below, surfacing as an error: a read of a record
      // the rewritten table no longer shows to this snapshot is `not_found`.
      if (seen?.size && (await generationsMoved(seen))) continue;
      throw e;
    }
    // A table REWRITE (`ALTER … TYPE … USING`) is not MVCC-safe: a snapshot taken before it committed sees the
    // rewritten table as EMPTY, without an error. Every rewrite bumps schema_generation, so re-run if the
    // generations this snapshot read have moved.
    if (seen?.size && attempt < 2 && (await generationsMoved(seen))) continue;
    return result;
  }
}

const generationsSeen = new WeakMap<object, Map<string, number>>();

/** Reads made once per read snapshot: kind → key → the read's promise (see `oncePerSnapshot`). */
const snapshotReads = new WeakMap<object, Map<unknown, Map<unknown, Promise<unknown>>>>();

/**
 * Inside `withReadSnapshot`, `read` runs once per snapshot for each (kind, key) and later callers share its
 * answer, which they must not change. Anywhere else (a command can change what it reads) it runs on every
 * call, except in a batch (`inBatch`).
 */
export function oncePerSnapshot<T>(tx: Tx, kind: unknown, key: unknown, read: () => Promise<T>): Promise<T> {
  const memo = snapshotReads.get(tx);
  if (!memo) return read();
  let byKey = memo.get(kind);
  if (!byKey) memo.set(kind, (byKey = new Map()));
  let p = byKey.get(key) as Promise<T> | undefined;
  if (!p) byKey.set(key, (p = read()));
  return p;
}

/** What the rows of a batch still have to write: the writer → its items, in order. */
const heldWrites = new WeakMap<object, Map<unknown, unknown[]>>();

/**
 * Access, definitions and which rules exist are read once for the batch, and what each row adds to an index or
 * a queue (`writeTogether`) is written once, at the end. Only for a batch that adds records: nothing in it may
 * change what it reads once. Each row runs in `batchRow`.
 */
export async function inBatch<T>(tx: Tx, fn: () => Promise<T>): Promise<T> {
  snapshotReads.set(tx, new Map());
  heldWrites.set(tx, new Map());
  try {
    const out = await fn();
    await writeHeld(tx);
    return out;
  } finally {
    snapshotReads.delete(tx);
    heldWrites.delete(tx);
  }
}

/** One row of a batch, in a savepoint. A row that fails leaves nothing behind: not its writes, nor a lock it took and another row would count on. */
export async function batchRow<T>(tx: Tx, fn: (sp: Tx) => Promise<T>): Promise<T> {
  const reads = snapshotReads.get(tx)!, held = heldWrites.get(tx)!;
  snapshotReads.set(tx, new Map([...reads].map(([k, v]) => [k, new Map(v)])));
  heldWrites.set(tx, new Map([...held].map(([k, v]) => [k, [...v]])));
  try {
    return await tx.transaction(async (sp) => {
      snapshotReads.set(sp, snapshotReads.get(tx)!);
      heldWrites.set(sp, heldWrites.get(tx)!);
      return fn(sp);
    });
  } catch (e) {
    snapshotReads.set(tx, reads);
    heldWrites.set(tx, held);
    throw e;
  }
}

/** `write` with these items: now, or in a batch once with every row's, at its end (or at `writeHeld`). */
export async function writeTogether<T>(tx: Tx, write: (tx: Tx, items: T[]) => Promise<unknown>, add: T[]): Promise<void> {
  const held = heldWrites.get(tx);
  if (!held) return void (await write(tx, add));
  const items = held.get(write);
  if (items) items.push(...add);
  else held.set(write, [...add]);
}

/**
 * The next of `key`'s numbers. `take` takes one for each key it is given, held to commit, and answers
 * the first: a batch takes its first row's, counts on from there, and takes the rest together at the end.
 */
export async function nextInBatch<K>(tx: Tx, take: (tx: Tx, keys: K[]) => Promise<number>, key: K): Promise<number> {
  const memo = heldWrites.has(tx) ? snapshotReads.get(tx)! : undefined;
  const last = (await memo?.get(take)?.get(key)) as number | undefined;
  if (last !== undefined) await writeTogether(tx, take, [key]);
  const n = last !== undefined ? last + 1 : await take(tx, [key]);
  memo?.set(take, new Map(memo.get(take)).set(key, Promise.resolve(n)));
  return n;
}

/** In a batch, writes what its rows held back, for a row about to read it. */
export async function writeHeld(tx: Tx): Promise<void> {
  const held = heldWrites.get(tx);
  if (!held) return;
  const all = [...held];
  held.clear();
  for (const [write, items] of all) await (write as (tx: Tx, items: unknown[]) => Promise<unknown>)(tx, items);
}

/** defs.ts records every type generation a transaction read (see withReadSnapshot). */
export function noteTypeGeneration(tx: Tx, objectTypeId: string, generation: number): void {
  let m = generationsSeen.get(tx);
  if (!m) generationsSeen.set(tx, (m = new Map()));
  if (!m.has(objectTypeId)) m.set(objectTypeId, generation);
}

async function generationsMoved(seen: Map<string, number>): Promise<boolean> {
  const ids = [...seen.keys()];
  const now = (await getDb().execute(sql`
    SELECT id::text, schema_generation::text FROM object_type
    WHERE id = ANY(ARRAY[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::uuid[])`)) as unknown as Array<{ id: string; schema_generation: string }>;
  return now.some((r) => Number(r.schema_generation) !== seen.get(r.id));
}

/** Rows of a raw query, typed by the caller. */
export async function rows<T>(tx: Tx, query: SQL): Promise<T[]> {
  return (await tx.execute(query)) as unknown as T[];
}

export async function one<T>(tx: Tx, query: SQL): Promise<T | undefined> {
  return (await rows<T>(tx, query))[0];
}

/** Timestamps arrive as text through drizzle's postgres-js driver. */
export function toDate(v: unknown): Date | null {
  if (v === null || v === undefined) return null;
  return v instanceof Date ? v : new Date(String(v).replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"));
}
