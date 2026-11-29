/**
 * What the notification feed and a person's notification choices ARE, apart
 * from how a product reaches its tables: the verbs (`NotificationStore`,
 * `PreferenceStore`), their options, and every rule that does not depend on the
 * database driver (a topic's default, a choice the topic does not offer, the
 * half of a change that did not change, the sweep's batches).
 *
 * **Why this is its own file.** The suite has two kinds of product database
 * code: Drizzle tables (Corsac, Pulse's API, Library, Pampas, Cape, Fennec,
 * Culpeo) and raw postgres.js (Arctic, which has no Drizzle at all). Each kind
 * gets an adapter beside this file, `./store.ts` and `./preferences.ts` for
 * Drizzle and `./sql.ts` for postgres.js, and both are built from what is
 * here, so the wire a bell reads is the same whichever adapter wrote it. This
 * file imports no driver, so a product that never installed drizzle-orm can
 * take the raw adapter without it.
 */

import type { EmailPreferences, EmailWhen, PreferencesChange } from "./email.ts";

/** A connection or transaction, as the product holds it (a Drizzle db, or a postgres.js `sql`). */
export type Conn = unknown;

/**
 * A condition as the *product* built it, in its own driver's terms (a Drizzle
 * `SQL`, a postgres.js fragment). Deliberately not typed: a consumer resolves
 * its driver to its own copy, and two nominally identical classes are not
 * assignable to each other. Passed straight back to the driver, never read here.
 */
export type Condition = unknown;

/** A keyset cursor: the last row of the previous page. */
export interface NotificationCursor {
  createdAt: string;
  id: string;
}

export interface ListOptions {
  limit?: number;
  /** Only rows with no `readAt`. */
  unreadOnly?: boolean;
  before?: NotificationCursor;
  /** The product's own extra condition (an organisation, an inbox flag). */
  where?: Condition;
}

export interface ScopeOptions {
  where?: Condition;
}

export interface NotificationStore<TRow> {
  /** Insert one or more rows the product has built; returns them as stored. */
  write(dbx: Conn, rows: Record<string, unknown> | Array<Record<string, unknown>>): Promise<TRow[]>;
  /**
   * One person's feed, newest first. Ordered and paged at millisecond
   * precision: a cursor round-trips through a JS Date while Postgres stores
   * microseconds, so a finer order would skip or repeat a row at a page edge.
   */
  list(dbx: Conn, userId: string, opts?: ListOptions): Promise<TRow[]>;
  unreadCount(dbx: Conn, userId: string, opts?: ScopeOptions): Promise<number>;
  /**
   * Mark this person's unread rows read: the ids given, or every one when
   * `ids` is omitted. Scoped to `userId`, so a caller can never mark someone
   * else's row. An empty list marks nothing. Returns how many flipped.
   */
  markRead(dbx: Conn, userId: string, ids?: readonly string[], opts?: ScopeOptions): Promise<number>;
  /** Delete this person's rows: the ids given, or the whole feed. Scoped like `markRead`. */
  clear(dbx: Conn, userId: string, ids?: readonly string[], opts?: ScopeOptions): Promise<number>;
  /**
   * Delete every row older than `olderThan`, a batch at a time so the first
   * sweep of a long-lived install never holds one long lock. Returns the count.
   */
  sweep(dbx: Conn, opts: { olderThan: Date; batch?: number }): Promise<number>;
}

export const SWEEP_BATCH = 5_000;

/**
 * The sweep's loop, for every adapter: take up to `batch` ids older than the
 * cut-off, delete those, and stop once a take comes back short.
 */
export async function sweepInBatches(
  batch: number,
  take: (limit: number) => Promise<string[]>,
  remove: (ids: string[]) => Promise<number>,
): Promise<number> {
  let removed = 0;
  for (;;) {
    const old = await take(batch);
    if (old.length === 0) break;
    removed += await remove(old);
    if (old.length < batch) break;
  }
  return removed;
}

/** One topic as the product defines it: its words, what it offers, and its default. */
export interface TopicSpec {
  id: string;
  label: string;
  hint?: string;
  /** The email choices it offers. A product with no digest offers `["now", "off"]`. */
  offers: readonly EmailWhen[];
  /** Until the person chooses. */
  defaults: { inbox: boolean; email: EmailWhen };
  /** False where the feed row cannot be turned off (a product's own safety notice). Defaults to true. */
  inboxChoice?: boolean;
}

/** What reaches a person for one topic. */
export interface Choice {
  inbox: boolean;
  email: EmailWhen;
  own: boolean;
}

export interface PreferenceStore {
  /** Every topic's choice for this person, their own where they made one. */
  choicesOf(dbx: Conn, userId: string, topics: readonly TopicSpec[]): Promise<Record<string, Choice>>;
  /** The wire the modal reads. */
  preferencesOf(dbx: Conn, userId: string, topics: readonly TopicSpec[], opts: { mail: boolean; settingsHref?: string | null }): Promise<EmailPreferences>;
  /** Stores a change already read by `readPreferencesChange`, keeping each topic's other half as it was. */
  apply(dbx: Conn, userId: string, topics: readonly TopicSpec[], change: PreferencesChange): Promise<void>;
  /** For a fan-out: what each of these people wants for one topic. One query, however many people. */
  wants(dbx: Conn, userIds: readonly string[], topic: TopicSpec): Promise<Map<string, Choice>>;
}

/** One stored choice, as an adapter reads and writes it. */
export interface PreferenceRow {
  userId: string;
  topic: string;
  inbox: boolean;
  email: EmailWhen;
}

/**
 * How an adapter reaches the product's preferences table: one person's rows,
 * one topic's rows for many people, and an upsert keyed on `(user, topic)`.
 * Everything else a `PreferenceStore` does is {@link preferenceStoreOver}'s.
 */
export interface PreferenceRows {
  ofPerson(dbx: Conn, userId: string): Promise<PreferenceRow[]>;
  ofTopic(dbx: Conn, userIds: readonly string[], topic: string): Promise<PreferenceRow[]>;
  upsert(dbx: Conn, rows: PreferenceRow[]): Promise<void>;
}

/** A `PreferenceStore` over an adapter's three reads and writes. */
export function preferenceStoreOver(rows: PreferenceRows): PreferenceStore {
  const choiceFrom = (spec: TopicSpec, row: PreferenceRow | undefined): Choice =>
    row
      ? { inbox: spec.inboxChoice === false ? true : row.inbox, email: spec.offers.includes(row.email) ? row.email : spec.defaults.email, own: true }
      : { ...spec.defaults, own: false };

  const store: PreferenceStore = {
    async choicesOf(dbx, user, topics) {
      const mine = await rows.ofPerson(dbx, user);
      return Object.fromEntries(topics.map((t) => [t.id, choiceFrom(t, mine.find((r) => r.topic === t.id))]));
    },

    async preferencesOf(dbx, user, topics, { mail, settingsHref = null }) {
      const choices = await store.choicesOf(dbx, user, topics);
      return {
        mail,
        settingsHref,
        topics: topics.map((t) => ({
          id: t.id,
          label: t.label,
          hint: t.hint,
          offers: t.offers,
          email: choices[t.id]!.email,
          own: choices[t.id]!.own,
          ...(t.inboxChoice === false ? {} : { inbox: choices[t.id]!.inbox }),
        })),
      };
    },

    async apply(dbx, user, topics, change) {
      const ids = new Set([...Object.keys(change.email), ...Object.keys(change.inbox)]);
      if (ids.size === 0) return;
      const now = await store.choicesOf(dbx, user, topics);
      await rows.upsert(
        dbx,
        [...ids].map((id) => ({ userId: user, topic: id, inbox: change.inbox[id] ?? now[id]!.inbox, email: change.email[id] ?? now[id]!.email })),
      );
    },

    async wants(dbx, userIds, topic) {
      const out = new Map<string, Choice>();
      if (userIds.length === 0) return out;
      const found = await rows.ofTopic(dbx, userIds, topic.id);
      for (const id of userIds) out.set(id, choiceFrom(topic, found.find((r) => r.userId === id)));
      return out;
    },
  };
  return store;
}
