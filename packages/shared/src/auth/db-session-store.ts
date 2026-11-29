/**
 * The browser session's queries, over a product's own two tables.
 *
 * `db-session.ts` holds the decisions (token shape, digest, the 30-day
 * rolling policy); this file holds the four statements Cape, Corsac, Pampas
 * and Library each wrote around them, which differed only in the "is this
 * account switched off" predicate. Cape had not even taken the decisions: it
 * re-derived the same constants by hand. The tables stay in the product
 * (`AGENTS.md`: ports, never tables), arriving as arguments the way
 * `keys/api-keys.ts` takes its key table.
 *
 * Byte-for-byte compatibility is the point, not a nicety: the cookie value is
 * `ses_` + `newToken()` and the row id its bare SHA-256 hex, exactly
 * as every one of the four stored it, so no live session is signed out by the
 * move. `tests/product-auth.test.ts` pins both.
 */

import { and, eq, gt } from "drizzle-orm";
import {
  DEFAULT_SESSION_POLICY,
  newSessionToken,
  renewedExpiry,
  sessionDigest,
  sessionExpiry,
  type SessionPolicy,
} from "./db-session.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** A Drizzle column, unopened: see `mcp/audit-rail.ts` on why it is `any`. */
type Col = any;
/** The query builders this file drives, with the table types erased (see `jobs/outbox.ts`). */
interface AnyDb {
  select: (fields?: Record<string, unknown>) => any;
  insert: (table: unknown) => any;
  update: (table: unknown) => any;
  delete: (table: unknown) => any;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** The session table. Every product spells these five columns the same way. */
export interface SessionsTable {
  id: Col;
  userId: Col;
  ip: Col;
  userAgent: Col;
  expiresAt: Col;
  /**
   * The suite session (Admin's `sid`) a Codefox sign-in belongs to, so a suite sign-out can end exactly
   * the sessions of that browser (`codefox_sid`, nullable). A product without the column is never told.
   */
  codefoxSid?: Col;
}

/** The user table, read only through its id and `$inferSelect`. */
export interface UsersTable {
  id: Col;
  $inferSelect: unknown;
}

export interface DbSessionStoreOptions<TUsers extends UsersTable> {
  sessions: SessionsTable;
  users: TUsers;
  /**
   * The product's "may this account hold a session at all" conditions, built
   * with its own drizzle (`isNull(users.deactivatedAt)`, Library's
   * `eq(users.kind, "person")`). They run on every request, so switching an
   * account off kills every browser it is open in, not just its next sign-in.
   * Passed straight back to `and()`, never read here.
   */
  live?: unknown[];
  /** Cookie-value prefix, `ses_` in every product. */
  prefix?: string;
  policy?: SessionPolicy;
}

export interface SessionMeta {
  ip?: string;
  userAgent?: string;
  /** The assertion's `sid`, on a Codefox sign-in; none on the password door. */
  codefoxSid?: string | null;
}

export interface DbSessionStore<User> {
  createSession(db: unknown, userId: string, meta: SessionMeta): Promise<{ token: string; expiresAt: Date }>;
  /** The user behind a live session, renewing it when under half its life is left. */
  getSessionUser(db: unknown, token: string): Promise<User | null>;
  destroySession(db: unknown, token: string): Promise<void>;
  /** Sign a person out everywhere. */
  destroyUserSessions(db: unknown, userId: string): Promise<void>;
  /** The suite session a browser session belongs to, or null (a password sign-in, or no column). */
  sessionSid(db: unknown, token: string): Promise<string | null>;
  /** A suite sign-out: end every session of that browser's Admin session. How many ended. */
  destroySessionsBySid(db: unknown, sid: string): Promise<number>;
}

export function createDbSessionStore<TUsers extends UsersTable>(
  options: DbSessionStoreOptions<TUsers>,
): DbSessionStore<TUsers["$inferSelect"]> {
  const { sessions, users, live = [], prefix = "ses_", policy = DEFAULT_SESSION_POLICY } = options;
  const asDb = (db: unknown) => db as AnyDb;

  return {
    async createSession(db, userId, meta) {
      const token = newSessionToken(prefix);
      const expiresAt = sessionExpiry(new Date(), policy);
      await asDb(db).insert(sessions).values({
        id: sessionDigest(token),
        userId,
        ip: meta.ip ?? null,
        userAgent: meta.userAgent ?? null,
        expiresAt,
        ...(sessions.codefoxSid ? { codefoxSid: meta.codefoxSid ?? null } : {}),
      });
      return { token, expiresAt };
    },

    async getSessionUser(db, token) {
      const now = new Date();
      const id = sessionDigest(token);
      const [row] = await asDb(db)
        .select({ user: users, expiresAt: sessions.expiresAt })
        .from(sessions)
        .innerJoin(users, eq(sessions.userId, users.id))
        .where(and(eq(sessions.id, id), gt(sessions.expiresAt, now), ...(live as never[])));
      if (!row) return null;
      const renewed = renewedExpiry(row.expiresAt, now, policy);
      if (renewed) await asDb(db).update(sessions).set({ expiresAt: renewed }).where(eq(sessions.id, id));
      return row.user;
    },

    async destroySession(db, token) {
      await asDb(db).delete(sessions).where(eq(sessions.id, sessionDigest(token)));
    },

    async destroyUserSessions(db, userId) {
      await asDb(db).delete(sessions).where(eq(sessions.userId, userId));
    },

    async sessionSid(db, token) {
      if (!sessions.codefoxSid) return null;
      const [row] = await asDb(db)
        .select({ sid: sessions.codefoxSid })
        .from(sessions)
        .where(eq(sessions.id, sessionDigest(token)));
      return (row?.sid as string | null | undefined) ?? null;
    },

    async destroySessionsBySid(db, sid) {
      if (!sessions.codefoxSid || !sid) return 0;
      const ended = await asDb(db)
        .delete(sessions)
        .where(eq(sessions.codefoxSid, sid))
        .returning({ id: sessions.id });
      return (ended as unknown[]).length;
    },
  };
}
