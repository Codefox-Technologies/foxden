import { type IdempotencyStore, withIdempotency as withSharedIdempotency } from "@codefox/shared/http/idempotency.ts";
import { db } from "@/lib/db/client";
import { apiIdempotency } from "@/lib/db/schema";

/** Corsac's answers kept for a repeated `Idempotency-Key`; the hourly sweep prunes them (lib/directlink/service.ts). */
export const idempotencyStore: IdempotencyStore = { table: apiIdempotency, run: (fn) => fn(db) };

/** One call done once for each `Idempotency-Key` of one API key (`@codefox/shared/http/idempotency.ts`). */
export const withIdempotency = (req: Request, rawBody: Buffer, apiKeyId: string, handler: () => Promise<Response>): Promise<Response> =>
  withSharedIdempotency(idempotencyStore, { req, rawBody, owner: apiKeyId }, handler);
