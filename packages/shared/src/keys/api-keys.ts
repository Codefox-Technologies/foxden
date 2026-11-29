/**
 * The API / MCP key store: mint, authenticate, revoke and list the opaque keys
 * a product issues, behind whatever prefix that product already issues them
 * under.
 *
 * **Why this is here.** Corsac, Pampas and Fennec each carried the same five
 * operations — mint a `<prefix>`+random key and return the plaintext exactly
 * once, store only its digest (plus a 12-character display prefix where there
 * is a column for one), look a presented key up by that digest and bump
 * `last_used_at`, revoke idempotently under `revoked_at IS NULL`, and list a
 * holder's keys newest-first. What this does
 * NOT touch: the four prefixes (`csk_`, `pfk_`,
 * `fmk_`, `cfa_`) and the two scope vocabularies (`full` vs `readwrite`) are
 * wire format, "not worth a breaking change". So is the digest: Corsac and
 * Pampas store a bare sha256, Fennec and Admin a purpose-keyed HMAC. `digest`
 * is therefore a function the product supplies, never a choice made here — and
 * so is the randomness, which keeps this module free of a token dependency.
 *
 * **The table stays in the product** (`AGENTS.md`: ports, never tables), the
 * same seam `jobs/outbox.ts` and `mcp/audit-rail.ts` use. It arrives as
 * {@link ApiKeysTable}: the Drizzle table plus the names of the columns this
 * file touches. Names rather than column references because the three products
 * spell the digest column differently (`digestSha256`, `tokenHash`) and
 * renaming one is a migration's worth of blast radius for nothing — and a name
 * is what an insert needs anyway.
 *
 * What is deliberately NOT here: what a key is *allowed* to do. Corsac's scope
 * refusal, Fennec's owner join and role, Admin's live `management` grant all
 * stay in their products. This store answers "is this key live, and whose is
 * it" and nothing else.
 */

import { and, desc, eq, isNull, type SQL } from "drizzle-orm";

/** A Drizzle column, unopened: see `mcp/audit-rail.ts` on why it is `any`. */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Col = any;

/**
 * A Drizzle condition — an owner scope, a listing filter — as the *product*
 * built it. Deliberately not `SQL`: a consumer resolves drizzle to its own
 * copy (AGENTS.md, "optional peer deps resolve to the CONSUMER's copy"), and
 * the two nominally identical `SQL` classes are not assignable to each other.
 * It is passed straight back to the builders, never read here.
 */
type Condition = unknown;

/**
 * The product's key table, named by the columns this file touches.
 *
 * Every field but `table` is a **property name on that table**, so the store
 * can both build an insert and read a row back without knowing the product's
 * spelling. `prefix` and `expiresAt` are absent in the products that have no
 * such column, and their behaviour is absent with them: no prefix is stored,
 * and a key never expires.
 */
export interface ApiKeysTable {
  /** The Drizzle table itself: the insert / update / select target. */
  table: { $inferSelect: unknown };
  /** `digestSha256` in Corsac and Pampas, `tokenHash` in Fennec. */
  digest: string;
  /**
   * The four columns all three products already spell the same way. State one
   * only where yours differs.
   */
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
 * A Drizzle connection or transaction, as the product holds it. Every method
 * takes one rather than the store holding a default, so a product's key module
 * never has to import its db client — `lib/api/keys.ts` stays loadable (and
 * unit-testable) with no environment, which is how Corsac and Pampas had it.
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

/**
 * Why a presented key was refused. `expired` exists only for a table that has
 * an expiry column, so a product without one cannot be handed a reason it can
 * never see — Corsac distinguishes `expired`, Pampas distinguishes `revoked`,
 * and neither union has to grow to accommodate the other.
 */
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
  /** `csk_`, `pfk_`, `fmk_` … — wire format, per product (inventory §4). */
  mintPrefix: string;
  /** The random half of a key. Supplied so this module needs no token dependency. */
  newSecret: () => string;
  /** How the product stores a key at rest: bare sha256, or a purpose-keyed HMAC. */
  digest: (token: string) => string;
  /**
   * What a plaintext must look like to be worth a lookup. Defaults to the mint
   * prefix; Pampas pins the whole shape.
   */
  shape?: RegExp;
  now?: () => Date;
}

export interface ApiKeyStore<TRow, TReason extends string> {
  /** The configured digest, for a product whose lookup needs its own query. */
  digest(token: string): string;
  /** `values` carries the product's own columns: label, owner, scope, expiry. */
  mint(dbx: Conn, values: Record<string, unknown>): Promise<MintedKey>;
  /**
   * Resolve a presented plaintext to its live row, bumping `lastUsedAt` — and
   * only on acceptance, so a dead key cannot keep reading as recently used.
   */
  authenticate(
    dbx: Conn,
    token: string,
  ): Promise<{ ok: true; row: TRow } | { ok: false; reason: TReason }>;
  /**
   * Stamp `revokedAt`, never delete: the row stays for the record. Idempotent
   * — the `IS NULL` guard keeps the first revoke's instant and makes a second
   * one a no-op. `scope` is the product's own extra condition (an owner id),
   * so revoking someone else's key reports false rather than succeeding.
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
    // The plaintext leaves here and is never written down: the row holds a
    // one-way digest of it, so nothing can recover the key from the database.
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
