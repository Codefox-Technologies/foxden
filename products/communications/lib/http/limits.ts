import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { AppError } from "@/lib/errors";

export async function consumeLimit(
  db: Database,
  key: string,
  maximum: number,
  windowSeconds: number,
): Promise<void> {
  const rows = await db.execute(sql`
    insert into request_limits (key, window_started_at, request_count)
    values (${key}, now(), 1)
    on conflict (key) do update set
      window_started_at = case
        when request_limits.window_started_at <= now() - (${windowSeconds} * interval '1 second') then now()
        else request_limits.window_started_at
      end,
      request_count = case
        when request_limits.window_started_at <= now() - (${windowSeconds} * interval '1 second') then 1
        else request_limits.request_count + 1
      end
    returning request_count
  `);
  if (Number(rows[0]?.request_count) > maximum) {
    throw new AppError("rate_limited", 429, "Too many requests. Try again later.");
  }
}
