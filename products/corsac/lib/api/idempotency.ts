import { eq } from "drizzle-orm";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { db } from "@/lib/db/client";
import { apiIdempotency } from "@/lib/db/schema";
import { problem } from "@codefox/shared/http/problems";

/**
 * Idempotency-Key handling for /api/v1 mutations (handler responses must be
 * JSON). Claim-first: INSERT … ON CONFLICT DO NOTHING with a status-0 sentinel
 * decides a single winner, so concurrent duplicates are safe — the loser
 * replays the stored 2xx or gets a 409 while the winner is still in flight.
 * Only 2xx responses are stored; anything else releases the claim so the
 * client can retry.
 */
export async function withIdempotency(
  req: Request,
  rawBody: Buffer,
  apiKeyId: string,
  handler: () => Promise<Response>,
): Promise<Response> {
  const header = req.headers.get("idempotency-key");
  if (!header) return handler();
  // Namespace the client-chosen value per API key. The row key is a global
  // primary key; without the prefix two integrations sharing an Idempotency-Key
  // value ("1", a fixed UUID) collide in one namespace — one can pre-claim a
  // guessable value and wedge the other's legitimate reuse (422/409), and the
  // stored 2xx body (which carries recipient PII) sits keyed on a shared string.
  const key = `${apiKeyId}:${header}`;

  const { pathname } = new URL(req.url);
  const requestSha256 = sha256Hex(`${req.method}\n${pathname}\n${rawBody.toString("utf8")}`);

  const claimed = await db
    .insert(apiIdempotency)
    .values({ key, requestSha256, status: 0, body: {} })
    .onConflictDoNothing({ target: apiIdempotency.key })
    .returning({ key: apiIdempotency.key });

  if (claimed.length === 0) {
    const [row] = await db.select().from(apiIdempotency).where(eq(apiIdempotency.key, key));
    // Row gone again: the claimant's non-2xx just released it — have the client retry.
    if (!row) return problem(409, "Request in flight", "Retry with the same Idempotency-Key");
    if (row.requestSha256 !== requestSha256)
      return problem(422, "Idempotency-Key reused with a different request");
    if (row.status === 0)
      return problem(409, "Request in flight", "The original request has not finished yet");
    return Response.json(row.body, { status: row.status });
  }

  let res: Response;
  try {
    res = await handler();
  } catch (e) {
    await db.delete(apiIdempotency).where(eq(apiIdempotency.key, key));
    throw e;
  }
  if (res.status >= 200 && res.status < 300) {
    // Parse+store under the same claim-release guard as the handler itself:
    // a 2xx non-JSON response (204, empty body) must not wedge the key at
    // the status-0 sentinel forever — release the claim and propagate.
    try {
      const body: unknown = await res.clone().json();
      await db
        .update(apiIdempotency)
        .set({ status: res.status, body })
        .where(eq(apiIdempotency.key, key));
    } catch (e) {
      await db.delete(apiIdempotency).where(eq(apiIdempotency.key, key));
      throw e;
    }
  } else {
    await db.delete(apiIdempotency).where(eq(apiIdempotency.key, key));
  }
  return res;
}
