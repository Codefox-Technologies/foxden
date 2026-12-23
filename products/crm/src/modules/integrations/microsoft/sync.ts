import { eq, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import { env, microsoftMailConfig } from "@/config/env";
import { microsoftConnections, users } from "@/db/schema";
import {
  backfillContactHistory,
  runAutoSync,
  syncPersonFromArctic,
  type AutoSyncSummary,
  type SyncProvider,
} from "@/modules/integrations/google/auto-sync";
import { connectionKey, getAccessToken } from "./connection";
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
 * Only how to read a Microsoft 365 mailbox; what lands on a timeline and which lead moves is
 * `integrations/google/auto-sync.ts`.
 */
const microsoftSync: SyncProvider<GraphMailQuery> = {
  id: "microsoft",
  mailSource: "outlook-sync",
  eventSource: "outlook-cal-sync",
  mailCause: "Outlook sync",
  idPrefix: "outlook",
  messageIdField: "outlookMessageId",
  // `mock` serves the panel and never writes.
  live: () => env().MICROSOFT_PROVIDER === "microsoft",
  connections: () =>
    db
      .select({
        userId: microsoftConnections.userId,
        userName: users.name,
        userEmail: users.email,
        accountEmail: microsoftConnections.accountEmail,
        autoSyncAt: microsoftConnections.autoSyncAt,
        backfillCursor: microsoftConnections.backfillCursor,
        backfillStartedAt: microsoftConnections.backfillStartedAt,
      })
      .from(microsoftConnections)
      .innerJoin(users, eq(users.id, microsoftConnections.userId))
      // A disabled rep's mailbox is never read.
      .where(isNull(users.disabledAt)),
  saveProgress: async (userId, progress) => {
    await db
      .update(microsoftConnections)
      .set({ ...progress, updatedAt: new Date() })
      .where(eq(microsoftConnections.userId, userId));
  },
  token: (userId) => getAccessToken(db, userId),
  clientId: () => microsoftMailConfig()?.clientId ?? null,
  key: (userId) => connectionKey(db, userId),
  backfillQueries: (emails) => graphBackfillQueries(emails),
  incrementalQueries: (emails, lastSyncAt, now) => graphIncrementalQueries(emails, lastSyncAt, now),
  searchAll: (accessToken, accountEmail, query) => graphSearchAll(accessToken, accountEmail, query),
  olderThan: (query, oldestMs) => graphOlderThan(query, oldestMs),
  listEvents: (accessToken, opts) => graphListEvents(accessToken, opts),
  eventsGone: { prefix: OUTLOOK_EVENT_PREFIX, check: (accessToken, ids) => graphEventsGone(accessToken, ids) },
};

export function runMicrosoftAutoSync(): Promise<AutoSyncSummary> {
  return runAutoSync(microsoftSync);
}

/** Job `calendar.from_arctic`, for the person's Outlook calendar. */
export function syncOutlookPersonFromArctic(userId: string): Promise<AutoSyncSummary> {
  return syncPersonFromArctic(userId, microsoftSync);
}

/** The last 90 days. */
export function backfillMicrosoftContact(contactId: string): Promise<{ emails: number }> {
  return backfillContactHistory(contactId, microsoftSync);
}
