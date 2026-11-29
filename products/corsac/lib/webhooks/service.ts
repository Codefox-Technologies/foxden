import {
  type LookupFn,
  type OutboundPolicy,
  parsePrivateTargets,
  type PrivateTargets,
  type ResolvedAddress,
  resolveOutboundAddresses,
} from "@codefox/shared/net/outbound.ts";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { and, desc, eq, sql } from "drizzle-orm";
import { newToken } from "@codefox/shared/auth/tokens.ts";
import { encryptSecret } from "@/lib/crypto/secretbox";
import type { DbOrTx } from "@/lib/db/client";
import { webhookDeliveries, webhooks } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { refuseOnPlayground } from "@/lib/playground";

/**
 * Webhook registration (spec §8). The signing secret is returned ONCE in
 * plaintext and stored encrypted (secretbox over APP_SECRET, same posture
 * as seal keys) — delivery must decrypt it to sign, so a digest won't do.
 * Every URL passes the SSRF guard at registration AND again at delivery
 * time (DNS can change between the two).
 */

/** Spec §8's event names. `document.expired` emits from Plan 4b's sweep. */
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

/** Corsac's identity for a refused URL — lib/api/errors.ts maps it to 422. */
export class SsrfError extends Error {}

export type { LookupFn, ResolvedAddress };

/**
 * Corsac's outbound policy (the guard itself is
 * `@codefox/shared/net/outbound.ts`): https to a public address, as the
 * Webhooks page and the docs say, because a delivery carries signers' names
 * and addresses. Plain http only to a private host the operator named
 * (`SUITE_EVENTS_PRIVATE_TARGETS`). Any port, no hostname-shape refusals, no
 * multicast block.
 */
const POLICY: OutboundPolicy = {
  subject: "webhook",
  requireHttps: true,
  newError: (message) => new SsrfError(message),
};

/**
 * The private hosts the operator named (`SUITE_EVENTS_PRIVATE_TARGETS`), or none. Off while unset. Read raw, so
 * the guard needs nothing else of the environment; lib/config/env.ts refuses a malformed list at boot.
 *
 * Fennec's activity webhook host is named too: the server's own setting (`FENNEC_ACTIVITY_WEBHOOK_URL`, written by
 * the installer), not a URL a member typed. On a box whose names resolve to a private address (internal TLS, a
 * LAN) every view and signature for Fennec was refused as non-routable (soft-launch test).
 * Library's host is named the same way: its origin (`LIBRARY_ORIGIN`, or the apex) is the server's own setting, and
 * Library registers its webhook at that host (refused as non-routable on a private-name install).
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
 * SSRF guard: http(s) only, and neither the host literal nor ANY resolved
 * A/AAAA address may fall in a private/special range (one private address
 * in a round-robin set rejects the lot), except one the operator named.
 * IP-literal hosts never touch DNS.
 * Returns the vetted addresses — delivery MUST dial exactly these (never a
 * second, independent lookup: DNS alternating public/private answers would
 * otherwise pass the check and rebind the connection). The lookup and the
 * named hosts are injectable so tests can pin them.
 */
export async function resolveDeliverableUrl(
  url: string,
  lookup?: LookupFn,
  privateTargets: PrivateTargets | undefined = privateTargetsFromEnv(),
): Promise<ResolvedAddress[]> {
  return resolveOutboundAddresses(url, { ...POLICY, lookup, privateTargets });
}

/** Check-only form of resolveDeliverableUrl (registration-time validation). */
export async function assertDeliverableUrl(url: string, lookup?: LookupFn, privateTargets?: PrivateTargets): Promise<void> {
  await resolveDeliverableUrl(url, lookup, privateTargets ?? privateTargetsFromEnv());
}

export async function createWebhook(
  dbx: DbOrTx,
  args: { url: string; events: string[]; createdBy?: string | null },
  lookup?: LookupFn,
): Promise<{ id: string; secret: string }> {
  // A webhook is an outbound call to a URL a member chose, carrying their
  // documents' events: off on the playground (emit and delivery stand down too).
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

/** Mint and store a fresh secret; signatures under the old one stop verifying. */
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
export type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;

/** All registered webhooks, newest first — instance-global, a handful of rows. */
export async function listWebhooks(dbx: DbOrTx): Promise<WebhookRow[]> {
  return dbx.select().from(webhooks).orderBy(desc(webhooks.createdAt), desc(webhooks.id));
}

export async function getWebhook(dbx: DbOrTx, id: string): Promise<WebhookRow | null> {
  const [row] = await dbx.select().from(webhooks).where(eq(webhooks.id, id)).limit(1);
  return row ?? null;
}

/**
 * Pause or resume a webhook. False when the id is unknown. Emission reads
 * `enabled` (lib/webhooks/emit.ts), so a disabled hook is skipped before any
 * delivery job is enqueued — it misses the events it was off for; nothing
 * queues up for replay.
 */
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

/** Delete a webhook (deliveries cascade via FK). False when the id is unknown. */
export async function deleteWebhook(dbx: DbOrTx, id: string): Promise<boolean> {
  const rows = await dbx.delete(webhooks).where(eq(webhooks.id, id)).returning({ id: webhooks.id });
  return rows.length > 0;
}

/**
 * One webhook's delivery attempts, newest first, keyset-paginated at
 * MILLISECOND precision (same rationale as listDocuments: cursors
 * round-trip through JS Dates while Postgres stores microseconds).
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
