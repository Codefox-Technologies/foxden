/**
 * The `OAuthStore` port (`./oauth.ts`) over a product's two Drizzle tables. Products spell the columns
 * differently, so the tables arrive as arguments and the compiler cannot check that their schema files agree.
 * Apart from `oauth.ts`, so the grant itself needs no drizzle.
 */
import { and, eq, isNull } from "drizzle-orm";
import type { OAuthStore, RegisteredClient, StoredAuthCode } from "./oauth.ts";

/** A Drizzle column, unopened: see `audit-rail.ts` on why it is `any`. */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Col = any;

/** A Drizzle table, indexed by property name. */
type Table = Record<string, Col>;

/** The query builders this file drives, with the table types erased (see `audit-rail.ts`). */
/* eslint-disable @typescript-eslint/no-explicit-any */
interface AnyDb {
  select: (fields?: Record<string, unknown>) => any;
  insert: (table: unknown) => any;
  update: (table: unknown) => any;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface DrizzleOAuthStoreOptions {
  /** `oauth_clients` (Admin: `mcp_oauth_clients`). */
  clients: unknown;
  /** `oauth_auth_codes` (Admin: `mcp_oauth_codes`). */
  codes: unknown;
  /**
   * The property on `clients` that holds a confidential client's sha256 secret. Default `"clientSecretHash"`; some
   * products spell it `"secretHash"`.
   */
  secretHashColumn?: string;
  /** The property on `codes` naming the person. Default `"userId"`; Admin `"identityId"`. */
  userColumn?: string;
  /**
   * Stamp every client this store inserts as hand-made (a `manual` column). Only for the store behind a "create a
   * client by hand" form.
   */
  manual?: boolean;
  /**
   * Maps the core's code hash to the stored one, on insert and lookup alike: a keyed hash means a DB dump alone
   * cannot test a guessed code. Default: stored as the core hands it.
   */
  storedCodeHash?: (digest: string) => string;
  /** Also set this property to now on a CIMD write-through (Admin's `updatedAt`). */
  touchOnUpsert?: string;
}

/**
 * `upsertClient` updates only `clientName` and `redirectUris`, never a secret or the `manual` flag: a fetched
 * document is public and self-asserted. `claimCode` flips `consumed_at` only where it is still null, which is the
 * single-use guarantee.
 */
export function drizzleOAuthStore(db: unknown, opts: DrizzleOAuthStoreOptions): OAuthStore {
  const d = db as AnyDb;
  const clients = opts.clients as Table;
  const codes = opts.codes as Table;
  const secretKey = opts.secretHashColumn ?? "clientSecretHash";
  const userKey = opts.userColumn ?? "userId";
  const stored = opts.storedCodeHash ?? ((h: string) => h);

  return {
    async insertClient(c: RegisteredClient) {
      await d.insert(clients).values({
        clientId: c.clientId,
        clientName: c.clientName,
        redirectUris: c.redirectUris,
        [secretKey]: c.secretHash ?? null,
        ...(opts.manual !== undefined ? { manual: opts.manual } : {}),
      });
    },
    async upsertClient(c: RegisteredClient) {
      const set: Record<string, unknown> = { clientName: c.clientName, redirectUris: c.redirectUris };
      if (opts.touchOnUpsert) set[opts.touchOnUpsert] = new Date();
      await d
        .insert(clients)
        .values({ clientId: c.clientId, clientName: c.clientName, redirectUris: c.redirectUris })
        .onConflictDoUpdate({ target: clients.clientId, set });
    },
    async findClient(clientId: string) {
      const [row] = (await d
        .select({
          clientId: clients.clientId,
          clientName: clients.clientName,
          redirectUris: clients.redirectUris,
          secretHash: clients[secretKey],
        })
        .from(clients)
        .where(eq(clients.clientId, clientId))
        .limit(1)) as Array<RegisteredClient & { secretHash: string | null }>;
      if (!row) return null;
      const { secretHash, ...client } = row;
      return secretHash ? { ...client, secretHash } : client;
    },
    async insertCode(row: StoredAuthCode & { codeHash: string; scope: string | null }) {
      await d.insert(codes).values({
        id: row.id,
        codeHash: stored(row.codeHash),
        clientId: row.clientId,
        [userKey]: row.userId,
        redirectUri: row.redirectUri,
        codeChallenge: row.codeChallenge,
        scope: row.scope,
        expiresAt: row.expiresAt,
      });
    },
    async findCodeByHash(codeHash: string) {
      const [row] = (await d
        .select({
          id: codes.id,
          clientId: codes.clientId,
          userId: codes[userKey],
          redirectUri: codes.redirectUri,
          codeChallenge: codes.codeChallenge,
          scope: codes.scope,
          expiresAt: codes.expiresAt,
        })
        .from(codes)
        .where(eq(codes.codeHash, stored(codeHash)))
        .limit(1)) as StoredAuthCode[];
      return row ?? null;
    },
    async claimCode(id: string) {
      const claimed = (await d
        .update(codes)
        .set({ consumedAt: new Date() })
        .where(and(eq(codes.id, id), isNull(codes.consumedAt)))
        .returning({ id: codes.id })) as unknown[];
      return claimed.length > 0;
    },
  };
}
