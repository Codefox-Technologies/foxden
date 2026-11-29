import { eq, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import { env } from "@/config/env";
import { microsoftConnections, users } from "@/db/schema";
import {
  backfillContactHistory,
  runAutoSync,
  type AutoSyncSummary,
  type SyncProvider,
} from "@/modules/integrations/google/auto-sync";
import { getAccessToken } from "./connection";
import {
  OUTLOOK_EVENT_PREFIX,
  graphBackfillQueries,
  graphEventsGone,
  graphIncrementalQueries,
  graphListEvents,
  graphOlderThan,
  graphSearchAll,
  type GraphMailQuery,
} from "./graph";

/**
 * Outlook mail and calendar as the sync brain's second fetcher. Everything
 * about what lands on a timeline, which lead moves and which task is raised is
 * `integrations/google/auto-sync.ts`, shared with Gmail; this file only says
 * how to read a Microsoft 365 mailbox.
 */
const microsoftSync: SyncProvider<GraphMailQuery> = {
  mailSource: "outlook-sync",
  eventSource: "outlook-cal-sync",
  mailCause: "Outlook sync",
  idPrefix: "outlook",
  messageIdField: "outlookMessageId",
  // The real provider only: `mock` serves the panel and never writes.
  live: () => env().MICROSOFT_PROVIDER === "microsoft",
  connections: () =>
    db
      .select({
        userId: microsoftConnections.userId,
        userName: users.name,
        autoSyncAt: microsoftConnections.autoSyncAt,
        backfillCursor: microsoftConnections.backfillCursor,
        backfillStartedAt: microsoftConnections.backfillStartedAt,
      })
      .from(microsoftConnections)
      .innerJoin(users, eq(users.id, microsoftConnections.userId))
      // A disabled rep's mailbox is never read, as on the Google side.
      .where(isNull(users.disabledAt)),
  saveProgress: async (userId, progress) => {
    await db
      .update(microsoftConnections)
      .set({ ...progress, updatedAt: new Date() })
      .where(eq(microsoftConnections.userId, userId));
  },
  token: (userId) => getAccessToken(db, userId),
  backfillQueries: (emails) => graphBackfillQueries(emails),
  incrementalQueries: (emails, lastSyncAt, now) => graphIncrementalQueries(emails, lastSyncAt, now),
  searchAll: (accessToken, accountEmail, query) => graphSearchAll(accessToken, accountEmail, query),
  olderThan: (query, oldestMs) => graphOlderThan(query, oldestMs),
  listEvents: (accessToken, opts) => graphListEvents(accessToken, opts),
  eventsGone: { prefix: OUTLOOK_EVENT_PREFIX, check: (accessToken, ids) => graphEventsGone(accessToken, ids) },
};

/** Job `microsoft.auto_sync`: one tick over every connected Outlook mailbox. */
export function runMicrosoftAutoSync(): Promise<AutoSyncSummary> {
  return runAutoSync(microsoftSync);
}

/** Job `microsoft.backfill_contact`: a new contact's last 90 days from every connected Outlook mailbox. */
export function backfillMicrosoftContact(contactId: string): Promise<{ emails: number }> {
  return backfillContactHistory(contactId, microsoftSync);
}
