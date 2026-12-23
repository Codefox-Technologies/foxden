import {
  type LookupFn,
  type OutboundPolicy,
  parsePrivateTargets,
  type PrivateTargets,
  type ResolvedAddress,
  resolveOutboundAddresses,
} from "@codefox/shared/net/outbound.ts";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { newToken } from "@codefox/shared/auth/tokens.ts";
import { encryptSecret } from "@/lib/crypto/secretbox";
import type { DbOrTx } from "@/lib/db/client";
import { webhookDeliveries, webhooks } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { refuseOnPlayground } from "@/lib/playground";

/**
 * The signing secret is returned once and stored encrypted, not as a digest: delivery must decrypt it to sign.
 * Every URL passes the SSRF guard at registration and again at delivery, because DNS can change in between.
 */

export const WEBHOOK_EVENTS = [
  "document.sent",
  "document.completed",
  "document.sealed",
  "document.declined",
  "document.voided",
  "document.expired",
  "recipient.viewed",
  "recipient.signed",
  "recipient.declined",
] as const;

/** lib/api/errors.ts maps it to 422. */
export class SsrfError extends Error {}

export type { LookupFn, ResolvedAddress };

/**
 * https to a public address, because a delivery carries signers' names and addresses. Plain http only to a
 * private host the operator named (`SUITE_EVENTS_PRIVATE_TARGETS`).
 */
const POLICY: OutboundPolicy = {
  subject: "webhook",
  requireHttps: true,
  newError: (message) => new SsrfError(message),
};

/**
 * None while unset. Read raw, so the guard needs nothing else of the environment. The hosts of Fennec's
 * activity webhook and of Library are named too: they are the server's own settings, not a URL a member typed,
 * and may resolve to a private address.
 */
export function privateTargetsFromEnv(env: Record<string, string | undefined> = process.env): PrivateTargets | undefined {
  const hostOf = (url: string | null | undefined): string => {
    try {
      return url ? new URL(url).hostname : "";
    } catch {
      return ""; // lib/config/env.ts refuses a malformed URL at boot.
    }
  };
  const named = [env.SUITE_EVENTS_PRIVATE_TARGETS, hostOf(env.FENNEC_ACTIVITY_WEBHOOK_URL), hostOf(originFor("library", env))];
  return parsePrivateTargets(named.filter(Boolean).join(" ")).targets ?? undefined;
}

/**
 * http(s) only. Neither the host nor ANY resolved address may be private, except one the operator named.
 * Delivery must dial exactly the returned addresses, never look the name up again.
 */
export async function resolveDeliverableUrl(
  url: string,
  lookup?: LookupFn,
  privateTargets: PrivateTargets | undefined = privateTargetsFromEnv(),
): Promise<ResolvedAddress[]> {
  return resolveOutboundAddresses(url, { ...POLICY, lookup, privateTargets });
}

export async function assertDeliverableUrl(url: string, lookup?: LookupFn, privateTargets?: PrivateTargets): Promise<void> {
  await resolveDeliverableUrl(url, lookup, privateTargets ?? privateTargetsFromEnv());
}

export async function createWebhook(
  dbx: DbOrTx,
  args: { url: string; events: string[]; createdBy?: string | null },
  lookup?: LookupFn,
): Promise<{ id: string; secret: string }> {
  // A webhook calls a URL a member chose with their documents' events: off on the playground.
  refuseOnPlayground("Webhooks");
  await assertDeliverableUrl(args.url, lookup);
  const id = newId("wbh");
  const secret = `whsec_${newToken()}`;
  await dbx.insert(webhooks).values({
    id,
    url: args.url,
    secret: encryptSecret(secret),
    events: args.events,
    createdBy: args.createdBy ?? null,
  });
  return { id, secret };
}

/** Signatures under the old secret stop verifying. */
export async function rotateWebhookSecret(dbx: DbOrTx, id: string): Promise<{ secret: string }> {
  const secret = `whsec_${newToken()}`;
  const rows = await dbx
    .update(webhooks)
    .set({ secret: encryptSecret(secret) })
    .where(eq(webhooks.id, id))
    .returning({ id: webhooks.id });
  if (rows.length === 0) throw new Error(`webhook not found: ${id}`);
  return { secret };
}

export type WebhookRow = typeof webhooks.$inferSelect;
type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;

export async function listWebhooks(dbx: DbOrTx): Promise<WebhookRow[]> {
  return dbx.select().from(webhooks).orderBy(desc(webhooks.createdAt), desc(webhooks.id));
}

export async function getWebhook(dbx: DbOrTx, id: string): Promise<WebhookRow | null> {
  const [row] = await dbx.select().from(webhooks).where(eq(webhooks.id, id)).limit(1);
  return row ?? null;
}

/** A disabled webhook misses its events: nothing queues up for replay. False when the id is unknown. */
export async function setWebhookEnabled(
  dbx: DbOrTx,
  id: string,
  enabled: boolean,
): Promise<boolean> {
  const rows = await dbx
    .update(webhooks)
    .set({ enabled })
    .where(eq(webhooks.id, id))
    .returning({ id: webhooks.id });
  return rows.length > 0;
}

/** Its deliveries go with it. False when the id is unknown. */
export async function deleteWebhook(dbx: DbOrTx, id: string): Promise<boolean> {
  const rows = await dbx.delete(webhooks).where(eq(webhooks.id, id)).returning({ id: webhooks.id });
  return rows.length > 0;
}

/** One with none has no entry. */
export async function lastDeliveries(dbx: DbOrTx, webhookIds: string[]): Promise<Map<string, WebhookDeliveryRow>> {
  if (webhookIds.length === 0) return new Map();
  const rows = await dbx
    .selectDistinctOn([webhookDeliveries.webhookId])
    .from(webhookDeliveries)
    .where(inArray(webhookDeliveries.webhookId, webhookIds))
    .orderBy(webhookDeliveries.webhookId, desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id));
  return new Map(rows.map((r) => [r.webhookId, r]));
}

/**
 * Paginated at millisecond precision, as listDocuments is: cursors go through JS Dates while Postgres stores
 * microseconds.
 */
export async function listWebhookDeliveries(
  dbx: DbOrTx,
  webhookId: string,
  opts: { limit?: number; before?: { createdAt: string; id: string } } = {},
): Promise<WebhookDeliveryRow[]> {
  const createdMs = sql`date_trunc('milliseconds', ${webhookDeliveries.createdAt})`;
  const conds = [eq(webhookDeliveries.webhookId, webhookId)];
  if (opts.before)
    conds.push(
      sql`(${createdMs}, ${webhookDeliveries.id}) < (${opts.before.createdAt}::timestamptz, ${opts.before.id})`,
    );
  const query = dbx
    .select()
    .from(webhookDeliveries)
    .where(and(...conds))
    .orderBy(desc(createdMs), desc(webhookDeliveries.id));
  return opts.limit !== undefined ? query.limit(opts.limit) : query;
}
