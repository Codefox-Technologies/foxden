/**
 * Invitations: issue one, find the live one a link names, claim it once,
 * withdraw the open ones for an address.
 *
 * **Why this is here.** `user_invites` is written the same way in Fennec and
 * Corsac (and nearly so in Cape and Arctic): store only the digest of a random
 * token with an expiry, treat a row as live while it is unused, unrevoked and
 * unexpired, and claim it with one conditional UPDATE so two people cannot both
 * accept it. The token mint and the live test are `auth/link-token.ts`
 * (`issueLinkToken`, `linkTokenDigest`); this file is the queries around them.
 *
 * **Each product keeps what it decided:** its table, its lifetime
 * (`LINK_TTL_MS`: Corsac seven days, Fennec fourteen), its token format
 * (Fennec's token and its purpose-keyed digest are `newToken` and `digest`
 * here), the account an acceptance creates, and the audit row. The table is
 * named by its columns, as `keys/api-keys.ts` does; conditions the product
 * builds with its own drizzle (an address match, an organisation) are passed
 * as `where`. Not adopted, and why: Arctic's invites are raw postgres.js with no
 * Drizzle table to hand over, and Cape's acceptance locks the row `for update`
 * and stamps expiry from the database clock, which this store does not.
 */

import { and, eq, gt, isNull } from "drizzle-orm";
import { issueLinkToken, linkTokenDigest } from "./link-token.ts";

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Col = any;
/** A Drizzle condition as the product built it (see `keys/api-keys.ts` on why not `SQL`). */
type Condition = unknown;
export type Conn = unknown;

export interface InvitesTable {
  table: { $inferSelect: unknown };
  /** Property names; state one only where yours differs. */
  tokenHash?: string;
  expiresAt?: string;
  usedAt?: string;
  /** `null` for a table with no `revoked_at` column. */
  revokedAt?: string | null;
}

export interface InviteStoreOptions {
  /** How a token is stored at rest. Default: its SHA-256 (`linkTokenDigest`). */
  digest?: (token: string) => string;
  /** The raw token. Default: `newToken()` from `auth/tokens.ts`. */
  newToken?: () => string;
  now?: () => Date;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
interface AnyDb {
  select: (fields?: Record<string, unknown>) => any;
  insert: (table: unknown) => any;
  update: (table: unknown) => any;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface InviteStore<TRow> {
  /**
   * Insert an invitation lasting `ttlMs`; `values` carries the product's own
   * columns (id, email, role, who invited). Returns the raw token, which the
   * caller emails or shows once and which is never stored.
   */
  issue(dbx: Conn, args: { ttlMs: number; values: Record<string, unknown> }): Promise<{ token: string; expiresAt: Date }>;
  /** Unused, unrevoked and strictly before expiry, plus the product's own `where`. */
  live(where?: Condition): unknown;
  /** The live invitation a presented token names, or null. */
  findLive(dbx: Conn, token: string, opts?: { where?: Condition }): Promise<TRow | null>;
  /** Mark every live invitation matching `where` used, and return them. One statement, so a race has one winner. */
  claim(dbx: Conn, where: Condition): Promise<TRow[]>;
  /** Withdraw the open invitations matching `where` (used and revoked ones are left alone). Returns how many. */
  revoke(dbx: Conn, where: Condition): Promise<number>;
}

export function createInviteStore<T extends InvitesTable>(
  options: T & InviteStoreOptions,
): InviteStore<T["table"]["$inferSelect"]> {
  const { now = () => new Date() } = options;
  const table = options;
  const digest = options.digest ?? linkTokenDigest;
  const cols = table.table as unknown as Record<string, Col>;
  const tokenHash = table.tokenHash ?? "tokenHash";
  const expiresAt = table.expiresAt ?? "expiresAt";
  const usedAt = table.usedAt ?? "usedAt";
  const revokedAt = table.revokedAt === undefined ? "revokedAt" : table.revokedAt;
  const asDb = (dbx: Conn) => dbx as AnyDb;
  const open = (where?: Condition) =>
    and(isNull(cols[usedAt]), revokedAt ? isNull(cols[revokedAt]) : undefined, where as never);
  const live = (where?: Condition) => and(open(where), gt(cols[expiresAt], now()));

  return {
    async issue(dbx, { ttlMs, values }) {
      const link = options.newToken
        ? { token: options.newToken(), expiresAt: new Date(now().getTime() + ttlMs) }
        : issueLinkToken(ttlMs, now());
      await asDb(dbx)
        .insert(table.table)
        .values({ ...values, [tokenHash]: digest(link.token), [expiresAt]: link.expiresAt });
      return { token: link.token, expiresAt: link.expiresAt };
    },
    live,
    async findLive(dbx, token, opts = {}) {
      const rows = (await asDb(dbx)
        .select()
        .from(table.table)
        .where(and(eq(cols[tokenHash], digest(token)), live(opts.where)))
        .limit(1)) as unknown[];
      return (rows[0] ?? null) as T["table"]["$inferSelect"] | null;
    },
    async claim(dbx, where) {
      return asDb(dbx)
        .update(table.table)
        .set({ [usedAt]: now() })
        .where(live(where))
        .returning();
    },
    async revoke(dbx, where) {
      if (!revokedAt) throw new Error("this invitation table has no revoked_at column");
      const rows = (await asDb(dbx)
        .update(table.table)
        .set({ [revokedAt]: now() })
        .where(open(where))
        .returning({ id: cols.id })) as unknown[];
      return rows.length;
    },
  };
}
