import type { IdempotencyStore } from "@codefox/shared/http/idempotency.ts";
import { db } from "@/db/client";
import { apiIdempotency } from "@/db/schema";

/** The answers kept for a public API call that carries an `Idempotency-Key`; the hourly sweep prunes them. */
export const idempotencyStore: IdempotencyStore = { table: apiIdempotency, run: (fn) => fn(db) };
