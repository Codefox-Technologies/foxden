import type { IdempotencyStore } from "@codefox/shared/http/idempotency.ts";
import { apiIdempotency } from "@/lib/db/schema/api-idempotency";
import { withCommandTx } from "@/lib/db/tx";

/** `jobs.purge` prunes these. */
export const idempotencyStore: IdempotencyStore = { table: apiIdempotency, run: (fn) => withCommandTx((tx) => fn(tx)) };
