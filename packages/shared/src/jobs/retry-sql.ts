/**
 * `./retry.ts`'s formula in SQL; the two must agree. The delay is worked out under the row lock from the attempts
 * the database holds, not a count a worker read earlier. The policy's numbers are literals (checked finite first):
 * as bind parameters Postgres cannot pick between `power`'s overloads.
 */

import { sql, type SQL } from "drizzle-orm";

import { MAX_EXPONENT, retryAfterOf, type RetryPolicy } from "./retry.ts";

function lit(n: number, name: string): SQL {
  if (!Number.isFinite(n)) throw new Error(`retry policy: ${name} must be a finite number`);
  return sql.raw(`${n}::float8`);
}

/** Milliseconds (float8). `attempts` counts the failure being scheduled. */
export function retryDelayMsSql(policy: RetryPolicy, attempts: SQL, opts: { retryAfterMs?: number } = {}): SQL {
  const n = sql`GREATEST((${attempts})::float8, 1)`;
  const base = lit(policy.baseMs, "baseMs");
  let delay =
    policy.growth === "quadratic"
      ? sql`(${base} * ${n} * ${n})`
      : sql`(${base} * power(${lit(policy.factor ?? 2, "factor")}, LEAST(${n} - 1, ${lit(MAX_EXPONENT, "exponent")})))`;
  const cap = policy.capMs === undefined ? null : lit(policy.capMs, "capMs");
  if (cap) delay = sql`LEAST(${cap}, ${delay})`;
  const jitter = policy.jitter ?? 0;
  if (jitter > 0) {
    const j = lit(jitter, "jitter");
    delay = sql`round(${delay} * (1 - ${j} + 2 * ${j} * random()))`;
    if (cap) delay = sql`LEAST(${cap}, ${delay})`;
  }
  const retryAfter = policy.honourRetryAfter ? retryAfterOf(opts.retryAfterMs) : 0;
  if (retryAfter > 0) delay = sql`GREATEST(${delay}, ${lit(retryAfter, "retryAfterMs")})`;
  return delay;
}

/** `from` (default `now()`) plus the delay: the row's next `run_at`. */
export function retryAtSql(
  policy: RetryPolicy,
  attempts: SQL,
  opts: { retryAfterMs?: number; from?: SQL } = {},
): SQL {
  return sql`${opts.from ?? sql`now()`} + make_interval(secs => ${retryDelayMsSql(policy, attempts, opts)} / 1000)`;
}
