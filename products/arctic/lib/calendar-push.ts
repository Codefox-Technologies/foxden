import "server-only";
import { randomUUID } from "node:crypto";
import { NO_RETRY } from "@codefox/shared/integrations/api";
import { ProviderApiError } from "@codefox/shared/integrations/errors";
import { googleStopChannel, googleWatchEvents } from "@codefox/shared/integrations/google-api";
import { graphRenewSubscription, graphSubscribe, graphSubscriptions, graphUnsubscribe } from "@codefox/shared/integrations/graph-api";
import { sealPushChannel } from "./calendar";
import { graphOwner } from "./calendar-changes";
import { getValidAccessToken } from "./calendar-provider";
import { getCalendarWatch, getDb, saveCalendarWatch, type CalendarConnection } from "./db";
import { publicAppUrl } from "./deployment";
import { sameSecret } from "./secret-compare";

/**
 * One channel per connection, renewed a day before it ends. It needs only a public https address. The minute's
 * loop (lib/calendar-sync-loop.ts) runs beside it, because a notice can be lost.
 */

const DAY = 86_400_000;
const RENEW_BEFORE_MS = DAY;
const REFUSED_RETRY_MS = 6 * 3_600_000;
/** Google's default is seven days, Graph's most is just under that. */
const LIFE_MS = 6.5 * DAY;
const CALL = { retry: NO_RETRY, timeoutMs: 15_000 };

/** null where the providers cannot reach this server. */
export function pushAddress(provider: "google" | "microsoft"): string | null {
  const base = publicAppUrl();
  if (!base) return null;
  const { protocol, hostname } = new URL(base);
  const inside = !hostname.includes(".") || /^[\d.]+$/.test(hostname) || /\.(local|internal|localhost|test|lan)$/.test(hostname);
  return protocol === "https:" && !inside ? `${base}/api/webhooks/calendar/${provider}` : null;
}

/** What a notice proves it is ours with, checked before anything is looked up. */
export const sealChannel = (channelId: string) => `${channelId}.${sealPushChannel(channelId)}`;

export function openChannel(sealed: string | null | undefined): string | null {
  if (!sealed || sealed.length > 128) return null;
  const channelId = sealed.slice(0, sealed.indexOf("."));
  return channelId && sameSecret(sealed, sealChannel(channelId)) ? channelId : null;
}

/** Never throws: without a channel the loop still reads. */
export async function ensurePush(conn: CalendarConnection, now = Date.now()): Promise<void> {
  const provider = conn.provider ?? "google";
  if (provider === "ics" || conn.needsReconnectAt || !getDb()) return;
  const address = pushAddress(provider);
  if (!address) return;
  try {
    const watch = await getCalendarWatch(conn.userId);
    if (watch?.channelUntil && watch.channelUntil.getTime() - now > RENEW_BEFORE_MS) return;
    if (watch?.pushRefusedAt && now - watch.pushRefusedAt.getTime() < REFUSED_RETRY_MS) return;
    const token = await getValidAccessToken(conn);
    const until = new Date(now + LIFE_MS).toISOString();

    if (provider === "microsoft" && watch?.channelRef) {
      const renewed = await graphRenewSubscription(token, watch.channelRef, until, CALL).catch((err) => {
        if (err instanceof ProviderApiError && err.kind === "not_found") return null;
        throw err;
      });
      if (renewed) return await saveCalendarWatch(conn.userId, { channelUntil: new Date(renewed.expirationDateTime), pushRefusedAt: null });
    }
    const channelId = randomUUID();
    if (provider === "microsoft") {
      const ask = { resource: `${graphOwner(conn)}/events`, notificationUrl: address, clientState: sealChannel(channelId), expirationDateTime: until };
      const made = await graphSubscribe(token, ask, CALL).catch(async (err) => {
        // Graph keeps one per calendar, and ours from before a reconnect is still there: delete it and ask again.
        if (!(err instanceof ProviderApiError) || err.status !== 409) throw err;
        for (const old of await graphSubscriptions(token, CALL)) {
          if (old.notificationUrl === address && old.resource === ask.resource) await graphUnsubscribe(token, old.id, CALL);
        }
        return graphSubscribe(token, ask, CALL);
      });
      return await saveCalendarWatch(conn.userId, { channelId, channelRef: made.id, channelUntil: new Date(made.expirationDateTime), pushRefusedAt: null });
    }
    const made = await googleWatchEvents(token, "primary", { id: channelId, token: sealChannel(channelId), address, ttlSeconds: LIFE_MS / 1000 }, CALL);
    await saveCalendarWatch(conn.userId, { channelId, channelRef: made.resourceId, channelUntil: made.expiresAt, pushRefusedAt: null });
    if (watch?.channelId && watch.channelRef) {
      await googleStopChannel(token, { id: watch.channelId, resourceId: watch.channelRef }, CALL).catch(() => {});
    }
  } catch (err) {
    console.warn(`[calendar-push] no channel for user=${conn.userId} provider=${provider}: ${err instanceof Error ? err.message : err}`);
    await saveCalendarWatch(conn.userId, { pushRefusedAt: new Date(now) }).catch(() => {});
  }
}

/** Best effort, while we still may; a channel ends by itself. */
export async function stopPush(conn: CalendarConnection): Promise<void> {
  try {
    const watch = await getCalendarWatch(conn.userId);
    if (!watch?.channelId || !watch.channelRef || conn.needsReconnectAt) return;
    const token = await getValidAccessToken(conn);
    const call = { retry: NO_RETRY, timeoutMs: 5_000 };
    if (conn.provider === "microsoft") await graphUnsubscribe(token, watch.channelRef, call);
    else await googleStopChannel(token, { id: watch.channelId, resourceId: watch.channelRef }, call);
  } catch (err) {
    console.warn(`[calendar-push] channel of user=${conn.userId} was not stopped: ${err instanceof Error ? err.message : err}`);
  }
}
