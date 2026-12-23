/**
 * `Idempotency-Key` for the calls that write on a product's `/api/v1`: the same request sent twice under one key is
 * done once, and the second one gets the first one's answer.
 *
 * Claim first: one INSERT that does nothing on a conflict picks a single winner, so two copies sent at the same moment
 * are safe. The other one reads the stored answer, or a 409 while the first is still at work. A 2xx is stored; anything
 * else gives the claim up, so the caller may try again, unless the caller says it is the end (`settled`).
 *
 * The rows are the `api_idempotency` table (`db/chassis.mjs`), in each product's own database. A stored answer may
 * name people, so a product prunes it after a day (`pruneIdempotency`): a key used again later runs again.
 */

import { eq, lt } from "drizzle-orm";
import { sha256Hex } from "../auth/tokens.ts";
import { problem } from "./problems.ts";

/** How long an answer is kept. */
export const IDEMPOTENCY_KEPT_MS = 24 * 60 * 60 * 1000;

/**
 * The product's Drizzle table and connection, their types erased as `keys/api-keys.ts` erases them: each product
 * resolves drizzle to its own copy.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyTable = any;
type AnyDb = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface IdempotencyStore {
  table: AnyTable;
  /** Runs one statement, in whatever the product writes in (its pool, or a command transaction). */
  run: <T>(fn: (db: AnyDb) => Promise<T>) => Promise<T>;
}

export interface IdempotentCall {
  req: Request;
  /** The body as it arrived: with the method and the address, what "the same request" means. */
  rawBody: Uint8Array | string;
  /** Whose key it is. The caller chooses the header's value, so two callers that choose the same one must not meet. */
  owner: string;
  /** Put on the answers given here (a product's RateLimit headers). */
  headers?: Record<string, string>;
  /** Whether an answer ends the matter, a 2xx unless told otherwise: a failure that may have done the work is one too. */
  settled?: (res: Response) => boolean;
}

/** Runs `handler`, whose kept answers are JSON, or answers in its place. Without the header it only runs it. */
export async function withIdempotency(store: IdempotencyStore, call: IdempotentCall, handler: () => Promise<Response>): Promise<Response> {
  const header = call.req.headers.get("idempotency-key");
  if (!header) return handler();
  const { table, run } = store;
  const key = `${call.owner}:${header}`;
  const url = new URL(call.req.url);
  const requestSha256 = sha256Hex(Buffer.concat([
    Buffer.from(`${call.req.method}\n${url.pathname}${url.search}\n`),
    Buffer.from(call.rawBody as Uint8Array),
  ]));
  const refuse = (status: number, title: string, code: string, detail?: string) => problem(status, title, detail, call.headers, { code });

  const claimed = await run<unknown[]>((db) =>
    db.insert(table).values({ key, requestSha256, status: 0, body: {} }).onConflictDoNothing({ target: table.key }).returning({ key: table.key }));
  if (claimed.length === 0) {
    const [row] = await run<Array<{ requestSha256: string; status: number; body: unknown }>>((db) => db.select().from(table).where(eq(table.key, key)));
    // Gone again: the first one just failed and gave its claim up.
    if (!row) return refuse(409, "Request in flight", "idempotency_in_flight", "Retry with the same Idempotency-Key");
    if (row.requestSha256 !== requestSha256) return refuse(422, "Idempotency-Key reused with a different request", "idempotency_key_reused");
    if (row.status === 0) return refuse(409, "Request in flight", "idempotency_in_flight", "The original request has not finished yet");
    return Response.json(row.body, { status: row.status, headers: { ...call.headers, ...(row.status >= 400 ? { "content-type": "application/problem+json" } : {}) } });
  }

  const release = () => run((db) => db.delete(table).where(eq(table.key, key)));
  try {
    const res = await handler();
    if (!(call.settled?.(res) ?? res.ok)) {
      await release();
      return res;
    }
    // Read inside the same guard: an answer that is not JSON must not hold the key for good.
    const body: unknown = await res.clone().json();
    await run((db) => db.update(table).set({ status: res.status, body }).where(eq(table.key, key)));
    return res;
  } catch (e) {
    await release();
    throw e;
  }
}

/** Deletes the answers older than a day. */
export async function pruneIdempotency({ table, run }: IdempotencyStore, now = new Date()): Promise<void> {
  await run((db) => db.delete(table).where(lt(table.createdAt, new Date(now.getTime() - IDEMPOTENCY_KEPT_MS))));
}
