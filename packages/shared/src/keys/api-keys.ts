/**
 * Mints, authenticates, revokes and lists a product's opaque keys. It answers "is this key live, and whose is it"
 * and nothing else: what a key may do stays in the product.
 * Prefixes (`csk_`, `pfk_`, `fmk_`, `cfa_`) and digests (a bare sha256 in some products, a purpose-keyed HMAC in
 * others) are wire format, never changed here, so the product supplies both.
 * The table arrives as its Drizzle table plus property names, because products spell the digest column
 * differently.
 */

import { and, desc, eq, isNull, type SQL } from "drizzle-orm";

/** A Drizzle column, unopened: see `mcp/audit-rail.ts` on why it is `any`. */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Col = any;

/**
 * A Drizzle condition as the *product* built it. Not `SQL`: a consumer resolves drizzle to its own copy, and the
 * two `SQL` classes are not assignable to each other. Never read here.
 */
type Condition = unknown;

/**
 * Every field but `table` is a **property name on that table**. Without `prefix` none is stored; without
 * `expiresAt` a key never expires.
 */
export interface ApiKeysTable {
  /** The Drizzle table itself: the insert / update / select target. */
  table: { $inferSelect: unknown };
  /** `digestSha256` in Corsac and Pampas, `tokenHash` in Fennec. */
  digest: string;
  /** State one only where yours differs. */
  id?: string;
  lastUsedAt?: string;
  revokedAt?: string;
  createdAt?: string;
  /** The 12-character display prefix, where the product stores one (Fennec). */
  prefix?: string;
  /** Expiry, where the product has one (Corsac). Absent = keys never expire. */
  expiresAt?: string;
}

/**
 * A connection or transaction. Every method takes one, so a product's key module never imports its db client and
 * loads with no environment.
 */
export type Conn = unknown;

/** The query builders this file drives, with the table types erased (see `jobs/outbox.ts`). */
/* eslint-disable @typescript-eslint/no-explicit-any */
interface AnyDb {
  select: (fields?: Record<string, unknown>) => any;
  insert: (table: unknown) => any;
  update: (table: unknown) => any;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

type RowOf<T extends ApiKeysTable> = T["table"]["$inferSelect"];

/** `expired` exists only for a table that has an expiry column. */
export type ApiKeyRefusal<T extends ApiKeysTable> =
  | "malformed"
  | "unknown"
  | "revoked"
  | (T extends { expiresAt: string } ? "expired" : never);

export interface MintedKey {
  id: string;
  /** The plaintext. It leaves this function exactly once and is never stored. */
  key: string;
  /** The first 12 characters, for telling keys apart in a list. */
  prefix: string;
  createdAt: Date;
}

export interface ApiKeyStoreOptions<TTable extends ApiKeysTable> {
  table: TTable;
  newId: () => string;
  /** `csk_`, `pfk_`, `fmk_`: wire format, per product. */
  mintPrefix: string;
  /** The random half of a key. Supplied so this module needs no token dependency. */
  newSecret: () => string;
  /** How the product stores a key at rest: bare sha256, or a purpose-keyed HMAC. */
  digest: (token: string) => string;
  /** What a plaintext must look like to be worth a lookup. Defaults to the mint prefix. */
  shape?: RegExp;
  now?: () => Date;
}

export interface ApiKeyStore<TRow, TReason extends string> {
  /** The configured digest, for a product whose lookup needs its own query. */
  digest(token: string): string;
  /** `values` carries the product's own columns: label, owner, scope, expiry. */
  mint(dbx: Conn, values: Record<string, unknown>): Promise<MintedKey>;
  /** Bumps `lastUsedAt` only on acceptance, so a dead key cannot keep reading as recently used. */
  authenticate(
    dbx: Conn,
    token: string,
  ): Promise<{ ok: true; row: TRow } | { ok: false; reason: TReason }>;
  /**
   * Stamps `revokedAt`, never deletes. A second revoke keeps the first one's instant. `scope` is the product's own
   * condition (an owner id), so revoking someone else's key reports false.
   */
  revoke(dbx: Conn, id: string, opts?: { scope?: Condition }): Promise<boolean>;
  /** Newest-first. `columns` projects — a listing must never return the digest. */
  list<T = TRow>(dbx: Conn, opts?: { columns?: Record<string, Col>; where?: Condition }): Promise<T[]>;
  /** Best-effort `lastUsedAt` bump for a product that authenticates itself. */
  touch(dbx: Conn, id: string): Promise<Date>;
}

/** `<prefix>` + 8 characters. A prefix is not a credential. */
const PREFIX_LEN = 12;

export function createApiKeyStore<TTable extends ApiKeysTable>(
  options: ApiKeyStoreOptions<TTable>,
): ApiKeyStore<RowOf<TTable>, ApiKeyRefusal<TTable>> {
  const { table, newId, mintPrefix, newSecret, digest, shape, now = () => new Date() } = options;
  const cols = table.table as unknown as Record<string, Col>;
  const id = table.id ?? "id";
  const lastUsedAt = table.lastUsedAt ?? "lastUsedAt";
  const revokedAt = table.revokedAt ?? "revokedAt";
  const createdAt = table.createdAt ?? "createdAt";
  const asDb = (dbx: Conn) => dbx as AnyDb;
  const accepts = (token: string) =>
    shape ? shape.test(token) : token.startsWith(mintPrefix);
  const refuse = (reason: "malformed" | "unknown" | "revoked" | "expired") =>
    ({ ok: false as const, reason: reason as ApiKeyRefusal<TTable> });

  async function mint(dbx: Conn, values: Record<string, unknown>): Promise<MintedKey> {
    const key = `${mintPrefix}${newSecret()}`;
    const minted = { id: newId(), key, prefix: key.slice(0, PREFIX_LEN), createdAt: now() };
    const row: Record<string, unknown> = {
      ...values,
      [id]: minted.id,
      [table.digest]: digest(key),
      [createdAt]: minted.createdAt,
    };
    if (table.prefix) row[table.prefix] = minted.prefix;
    await asDb(dbx).insert(table.table).values(row);
    // The row holds only a one-way digest, so nothing can recover the key from the database.
    return minted;
  }

  async function touch(dbx: Conn, keyId: string): Promise<Date> {
    const at = now();
    await asDb(dbx)
      .update(table.table)
      .set({ [lastUsedAt]: at })
      .where(eq(cols[id], keyId));
    return at;
  }

  async function authenticate(dbx: Conn, token: string) {
    if (!accepts(token)) return refuse("malformed");
    const rows = (await asDb(dbx)
      .select()
      .from(table.table)
      .where(eq(cols[table.digest], digest(token)))
      .limit(1)) as Array<Record<string, unknown>>;
    const row = rows[0];
    if (!row) return refuse("unknown");
    if (row[revokedAt]) return refuse("revoked");
    const expiry = table.expiresAt ? (row[table.expiresAt] as Date | null) : null;
    if (expiry && expiry <= now()) return refuse("expired");
    const at = await touch(dbx, row[id] as string);
    return { ok: true as const, row: { ...row, [lastUsedAt]: at } as RowOf<TTable> };
  }

  async function revoke(dbx: Conn, keyId: string, opts: { scope?: Condition } = {}): Promise<boolean> {
    const rows = (await asDb(dbx)
      .update(table.table)
      .set({ [revokedAt]: now() })
      .where(and(eq(cols[id], keyId), isNull(cols[revokedAt]), opts.scope as SQL | undefined))
      .returning({ id: cols[id] })) as unknown[];
    return rows.length > 0;
  }

  async function list<T = RowOf<TTable>>(
    dbx: Conn,
    opts: { columns?: Record<string, Col>; where?: Condition } = {},
  ): Promise<T[]> {
    const conn = asDb(dbx);
    return (opts.columns ? conn.select(opts.columns) : conn.select())
      .from(table.table)
      .where(opts.where)
      .orderBy(desc(cols[createdAt]));
  }

  return { digest, mint, authenticate, revoke, list, touch };
}
