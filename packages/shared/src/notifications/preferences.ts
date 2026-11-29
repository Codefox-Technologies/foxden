/**
 * A person's notification choices, per topic: whether it reaches their in-app
 * feed, and whether it is emailed at once, in a digest, or not at all. The
 * stored half of what the bell's settings modal (`NotificationSettingsDialog`)
 * draws, over the wire in `./email.ts`.
 *
 * **The table stays in the product** (ports, never tables), the way
 * `./store.ts` takes the feed's: one row per person per topic they have
 * changed, `(user_id, topic)` unique. A topic nobody has touched is the
 * product's default, so a new topic needs no migration and no backfill.
 * Library keeps its own richer choices (organisation defaults, digest hours)
 * and maps them onto the same wire; it does not use this file.
 *
 * The rules (defaults, what a topic offers, keeping the half of a change that
 * did not change) are `./core.ts`'s, shared with the raw postgres.js adapter
 * in `./sql.ts`; this file is only how a Drizzle table is read and written.
 *
 * What the product still owns: its topics, their words and defaults, which
 * kinds of event fall under which topic, and the decision at each fan-out
 * (`wants`) to skip a feed row or an email the person turned off.
 */

import { and, eq, inArray, sql } from "drizzle-orm";
import { preferenceStoreOver, type Conn, type PreferenceRow, type PreferenceStore } from "./core.ts";

export type { Choice, Conn, PreferenceStore, TopicSpec } from "./core.ts";

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Col = any;

/* eslint-disable @typescript-eslint/no-explicit-any */
interface AnyDb {
  select: (fields?: Record<string, unknown>) => any;
  insert: (table: unknown) => any;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** The product's preferences table, named by the columns this file touches. */
export interface PreferencesTable {
  /** The Drizzle table itself. */
  table: unknown;
  /** Property names; state one only where yours differs. */
  userId?: string;
  topic?: string;
  inbox?: string;
  emailWhen?: string;
  updatedAt?: string;
}

/** The suite's preference store (`./core.ts`) over a product's Drizzle table. */
export function createPreferenceStore(options: PreferencesTable): PreferenceStore {
  const cols = options.table as Record<string, Col>;
  const userId = options.userId ?? "userId";
  const topicCol = options.topic ?? "topic";
  const inbox = options.inbox ?? "inbox";
  const emailWhen = options.emailWhen ?? "emailWhen";
  const updatedAt = options.updatedAt ?? "updatedAt";
  const asDb = (dbx: Conn) => dbx as AnyDb;
  const fields = { userId: cols[userId], topic: cols[topicCol], inbox: cols[inbox], email: cols[emailWhen] };

  return preferenceStoreOver({
    async ofPerson(dbx, user) {
      return (await asDb(dbx).select(fields).from(options.table).where(eq(cols[userId], user))) as PreferenceRow[];
    },
    async ofTopic(dbx, userIds, topic) {
      return (await asDb(dbx)
        .select(fields)
        .from(options.table)
        .where(and(inArray(cols[userId], [...userIds]), eq(cols[topicCol], topic)))) as PreferenceRow[];
    },
    async upsert(dbx, rows) {
      await asDb(dbx)
        .insert(options.table)
        .values(rows.map((r) => ({ [userId]: r.userId, [topicCol]: r.topic, [inbox]: r.inbox, [emailWhen]: r.email, [updatedAt]: new Date() })))
        .onConflictDoUpdate({
          target: [cols[userId], cols[topicCol]],
          set: { [inbox]: sql`excluded.${sql.identifier(cols[inbox].name)}`, [emailWhen]: sql`excluded.${sql.identifier(cols[emailWhen].name)}`, [updatedAt]: new Date() },
        });
    },
  });
}
