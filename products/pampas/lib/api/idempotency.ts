import { type IdempotencyStore, withIdempotency } from "@codefox/shared/http/idempotency.ts";
import { db } from "@/lib/db/client";
import { apiIdempotency } from "@/lib/db/schema";
import { apiGate } from "./gate";

/** Pampas' answers kept for a repeated `Idempotency-Key`; the daily maintenance job prunes them. */
export const idempotencyStore: IdempotencyStore = { table: apiIdempotency, run: (fn) => fn(db) };

type Gate = Exclude<Awaited<ReturnType<typeof apiGate>>, Response>;

/**
 * A keyed POST that makes or sends something: the gate, then the handler, once for each `Idempotency-Key`
 * (`@codefox/shared/http/idempotency.ts`). The other writes set a value or remove one, so a repeat changes nothing.
 */
export function keyedPost<Ctx = unknown>(need: "read" | "readwrite", handler: (req: Request, gate: Gate, ctx: Ctx) => Promise<Response>) {
  return async (req: Request, ctx: Ctx): Promise<Response> => {
    const gate = await apiGate(req, need);
    if (gate instanceof Response) return gate;
    if (!req.headers.has("idempotency-key")) return handler(req, gate, ctx);
    const rawBody = Buffer.from(await req.clone().arrayBuffer());
    return withIdempotency(idempotencyStore, { req, rawBody, owner: gate.key.id, headers: gate.headers }, () => handler(req, gate, ctx));
  };
}
