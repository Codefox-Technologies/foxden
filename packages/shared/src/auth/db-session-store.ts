/**
 * The browser session's queries over a product's own tables; the policy is in `db-session.ts`. The cookie value
 * (`ses_` + `newToken()`) and the row id (its bare SHA-256 hex) must stay byte for byte, or every live session is
 * signed out.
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

/** The session table; every product spells these columns the same way. */
export interface SessionsTable {
  id: Col;
  userId: Col;
  ip: Col;
  userAgent: Col;
  expiresAt: Col;
  /**
   * Admin's `sid` for a Codefox sign-in (`codefox_sid`, nullable), so a suite sign-out ends exactly that browser's
   * sessions.
   */
  codefoxSid?: Col;
}

export interface UsersTable {
  id: Col;
  $inferSelect: unknown;
}

export interface DbSessionStoreOptions<TUsers extends UsersTable> {
  sessions: SessionsTable;
  users: TUsers;
  /**
   * The product's "may this account hold a session" conditions. They run on every request, so switching an account
   * off ends every browser it is open in, not just its next sign-in.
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
  /** The assertion's `auth_time`: when the person last actually signed in to Admin, in seconds. */
  authTime?: number;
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
  /** End every session of that browser's Admin session. Returns how many ended. */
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
