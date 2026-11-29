/**
 * A mirror's webhook (§5.7): GitHub's push events at `/api/mirrors/<spaceId>/github`, each asking
 * for a run at once (the extractor leases it within seconds). What is checked, in order:
 *
 * 1. **The signature** (`X-Hub-Signature-256`): HMAC-SHA256 of the exact body under the mirror's own
 *    webhook secret, compared in constant time. Anything else is 401, and a space with no mirror is
 *    404 (its id is not guessable, and nothing is read from the body before the signature holds).
 * 2. **A replay:** GitHub's signature carries no time, so every delivery id taken is kept
 *    (`mirror_deliveries`) and the same id again is refused, 409. Ids are kept for
 *    `LIBRARY_MIRROR_DELIVERY_RETENTION_DAYS` (the extractor's hourly sweep, `pruneDeliveries`), and a
 *    push older than that by its own signed time (`repository.pushed_at`) is refused the same way, so
 *    pruning an id never lets its delivery in again.
 * 3. **The followed branch:** a ping is answered; any other event, or a push to another branch, is
 *    taken and ignored (202), so GitHub does not count a push to a feature branch as a failure.
 *
 * The body says only that something was pushed: a run fetches from the mirror's own repository and
 * never takes a commit, a file or a path from the delivery.
 */
import { signBody, verifyHmacHex } from "@codefox/shared/contracts/hmac.ts";
import { eq, sql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { mirrorDeliveries, mirrors } from "@/lib/db/schema";
import { mirrorBox } from "./config";
import { enqueueMirrorRun } from "./jobs";

export interface Delivery {
  spaceId: string;
  event: string | null;
  deliveryId: string | null;
  signature: string | null;
  body: string;
}

export interface Answer {
  status: 200 | 202 | 400 | 401 | 404 | 409;
  message: string;
}

/** GitHub's form of a signature: `sha256=` and the hex HMAC of the body. */
export function signDelivery(secret: string, body: string): string {
  return signBody(body, secret);
}

function signed(secret: string, body: string, signature: string | null): boolean {
  return verifyHmacHex({ secret, body, header: signature, prefix: "sha256=" });
}

/** When a push says it was pushed (GitHub's `repository.pushed_at`, seconds since 1970, or a date), or null when it does not say. */
function pushedAt(push: { repository?: { pushed_at?: unknown } }): Date | null {
  const at = push.repository?.pushed_at;
  const d = typeof at === "number" ? new Date(at * 1000) : typeof at === "string" ? new Date(at) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

export async function receiveDelivery(db: Db, d: Delivery, opts: { retentionDays?: number } = {}): Promise<Answer> {
  const retentionDays = opts.retentionDays ?? env().LIBRARY_MIRROR_DELIVERY_RETENTION_DAYS;
  const [m] = await db.select({ organisationId: mirrors.organisationId, branch: mirrors.branch, secret: mirrors.webhookSecret }).from(mirrors).where(eq(mirrors.spaceId, d.spaceId));
  if (!m) return { status: 404, message: "No mirror here." };
  if (!signed(mirrorBox.decryptSecret(m.secret), d.body, d.signature)) return { status: 401, message: "The signature does not match this mirror's webhook secret." };
  if (!d.deliveryId || d.deliveryId.length > 100) return { status: 400, message: "A delivery carries its id (X-GitHub-Delivery)." };

  return db.transaction(async (tx) => {
    const taken = await tx.insert(mirrorDeliveries).values({ deliveryId: d.deliveryId!, organisationId: m.organisationId, spaceId: d.spaceId }).onConflictDoNothing().returning({ id: mirrorDeliveries.deliveryId });
    if (!taken.length) return { status: 409 as const, message: "This delivery was taken already." };
    if (d.event === "ping") return { status: 200 as const, message: "Listening." };
    if (d.event !== "push") return { status: 202 as const, message: `Ignored: a ${d.event ?? "nameless"} event. The mirror runs on pushes.` };
    let push: { ref?: unknown; repository?: { pushed_at?: unknown } };
    try {
      push = JSON.parse(d.body) as typeof push;
    } catch {
      return { status: 400 as const, message: "A push's body is JSON: set the webhook's content type to application/json." };
    }
    const at = pushedAt(push);
    if (at && at.getTime() < Date.now() - retentionDays * 86_400_000) {
      return { status: 409 as const, message: `This push is older than the ${retentionDays} days Vulpes keeps delivery ids, so it is refused as a replay.` };
    }
    const ref = push.ref;
    if (ref !== `refs/heads/${m.branch}`) return { status: 202 as const, message: `Ignored: a push to ${String(ref)}, and this mirror follows ${m.branch}.` };
    await enqueueMirrorRun(tx, { spaceId: d.spaceId, why: `delivery:${d.deliveryId}` });
    return { status: 202 as const, message: "Mirroring." };
  });
}

/** Delivery ids taken more than `retentionDays` ago, deleted (the extractor's hourly sweep). Answers how many. */
export async function pruneDeliveries(db: Db, opts: { retentionDays: number }): Promise<number> {
  const gone = (await db.execute(sql`
    DELETE FROM mirror_deliveries WHERE received_at < now() - make_interval(days => ${opts.retentionDays}) RETURNING delivery_id`)) as unknown as unknown[];
  return gone.length;
}
