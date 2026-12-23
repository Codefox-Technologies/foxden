import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";

/**
 * The company is in Columbus, Ohio, so everything the demo dates in the company's zone is on New York
 * time. The product's own default zone stays as it is.
 */
export const ZONE = "America/New_York";

/** Built once by `scripts/demo-seed.ts` after release 1's data. */
export interface SeedCtx {
  db: Db;
  tamsin: User;
  agent: User;
  topics: { newsletter: string; product: string; events: string };
  now: Date;
}
