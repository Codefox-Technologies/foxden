import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { encodeRevocationCursor } from "@codefox/shared/contracts/revocations.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { DbOrTx } from "@/db/client";
import { accessEvents, identities } from "@/db/schema";

/**
 * The server half of the access-change feed.
 *
 * This is how the console's grant and revoke buttons reach a running product.
 * Codefox Admin is never on an app's request path (invariant 1), so nothing it
 * writes has any effect until the product comes and reads it — which makes this
 * endpoint's correctness the correctness of the whole control mechanism.
 *
 * Three properties the query below must keep:
 *
 *  1. **Strictly after the cursor, ordered by it, ascending.** A consumer saves
 *     `nextCursor` and asks again; anything that reorders or skips loses a row
 *     permanently, and the lost row is as likely to be a revocation as not.
 *  2. **`nextCursor` is the last row served, not the table's maximum.** Serving
 *     the maximum on a truncated page tells the consumer it is caught up when
 *     it is not — the definition of a silently-dropped revocation.
 *  3. **Scoped to the asking app.** The caller proves which app it is by
 *     signing with that app's own secret; the `app` parameter selects the rows,
 *     and the route checks the two agree.
 */

export interface FeedQuery {
  app: AppId;
  /** Exclusive lower bound, zero-padded 20-digit. `REVOCATION_CURSOR_START`
   *  ("000…0") for a cold start. */
  since: string;
  kinds: Array<"granted" | "revoked">;
  limit: number;
}

/** One row, in the shape `accessChangePageSchema` validates on the consumer. */
export type FeedEntry =
  | {
      kind: "granted";
      orgId: string;
      id: string;
      identityId: string;
      app: AppId;
      externalUserId: string;
      grantedAt: string;
      role: string;
      expiresAt: string | null;
      cursor: string;
    }
  | {
      kind: "revoked";
      orgId: string;
      id: string;
      identityId: string;
      app: AppId;
      externalUserId: string;
      revokedAt: string;
      reason: string;
      cursor: string;
    };

export interface FeedPage {
  entries: FeedEntry[];
  nextCursor: string;
  servedAt: string;
}

export async function readFeed(db: DbOrTx, query: FeedQuery): Promise<FeedPage> {
  // `since` arrives as a zero-padded decimal string because that is what makes
  // cursors compare correctly as plain strings on the consumer. The column is a
  // bigserial, so the comparison here has to happen as a number — casting the
  // parameter rather than the column keeps the index usable.
  const sinceNumeric = sql`cast(${query.since} as bigint)`;

  const rows = await db
    .select({
      id: accessEvents.id,
      cursor: accessEvents.cursor,
      kind: accessEvents.kind,
      identityId: accessEvents.identityId,
      app: accessEvents.app,
      externalUserId: accessEvents.externalUserId,
      reason: accessEvents.reason,
      createdAt: accessEvents.createdAt,
      orgId: identities.orgId,
      // The role a `granted` row refers to lives on `app_grants`, not on the
      // event — the event records *that* access changed, the grant records what
      // it is. Joined rather than denormalized so a role correction does not
      // require rewriting history that has already been served.
      role: sql<string | null>`(
        select g.role from app_grants g
        where g.identity_id = access_events.identity_id
          and g.app = access_events.app
        order by g.granted_at desc
        limit 1
      )`,
    })
    .from(accessEvents)
    .innerJoin(identities, eq(accessEvents.identityId, identities.id))
    .where(
      and(
        eq(accessEvents.app, query.app),
        gt(accessEvents.cursor, sinceNumeric),
        inArray(accessEvents.kind, query.kinds),
      ),
    )
    .orderBy(asc(accessEvents.cursor))
    .limit(query.limit);

  const entries: FeedEntry[] = rows.map((row) => {
    const cursor = encodeRevocationCursor(row.cursor);
    const base = {
      orgId: row.orgId,
      id: row.id,
      identityId: row.identityId,
      app: row.app,
      externalUserId: row.externalUserId,
      cursor,
    };
    return row.kind === "revoked"
      ? {
          ...base,
          kind: "revoked" as const,
          revokedAt: row.createdAt.toISOString(),
          // The DB check constraint (`access_events_reason_ck`) makes a revoked
          // row without a reason impossible, so this fallback is unreachable —
          // it exists so a corrupted row degrades to a valid, if vague, entry
          // rather than failing the consumer's whole page.
          reason: row.reason ?? "grant_revoked",
        }
      : {
          ...base,
          kind: "granted" as const,
          grantedAt: row.createdAt.toISOString(),
          // Same reasoning: a grant event whose grant row has vanished still
          // has to serialize. An empty role is refused by `appRoleSchema`, so
          // fall back to the app's least-privileged word rather than "".
          role: row.role ?? "member",
          // Grants do not carry an expiry in this schema yet; the column is the
          // upgrade path and `null` is "perpetual", which is what every grant
          // created today is.
          expiresAt: null,
        };
  });

  return {
    entries,
    // Rule 2: the last row actually served. On an empty page the consumer's own
    // cursor is echoed, so it stays where it was rather than jumping forward.
    nextCursor: entries.at(-1)?.cursor ?? query.since,
    servedAt: new Date().toISOString(),
  };
}

/** The newest events across every app — the console's own feed view. */
export async function recentEvents(
  db: DbOrTx,
  limit = 50,
  apps?: readonly AppId[],
): Promise<
  Array<{
    id: string;
    cursor: string;
    kind: "granted" | "revoked";
    app: AppId;
    email: string;
    reason: string | null;
    createdAt: Date;
  }>
> {
  const rows = await db
    .select({
      id: accessEvents.id,
      cursor: accessEvents.cursor,
      kind: accessEvents.kind,
      app: accessEvents.app,
      email: identities.email,
      reason: accessEvents.reason,
      createdAt: accessEvents.createdAt,
    })
    .from(accessEvents)
    .innerJoin(identities, eq(accessEvents.identityId, identities.id))
    .where(apps ? inArray(accessEvents.app, [...apps]) : undefined)
    .orderBy(desc(accessEvents.cursor))
    .limit(limit);

  return rows.map((r) => ({ ...r, cursor: encodeRevocationCursor(r.cursor) }));
}

/**
 * The highest cursor per app — how far a caught-up consumer would be.
 *
 * The console shows this beside each app's last-seen cursor so an operator can
 * see, at a glance, that Fennec is 40 events behind. A consumer silently
 * falling behind is the failure mode this whole design is most exposed to, and
 * an unmonitored pull feed is one nobody notices has stopped.
 */
export async function headCursors(db: DbOrTx): Promise<Record<string, string>> {
  const rows = await db
    .select({ app: accessEvents.app, head: sql<string>`max(${accessEvents.cursor})::text` })
    .from(accessEvents)
    .groupBy(accessEvents.app);
  return Object.fromEntries(
    rows.map((r) => [r.app, encodeRevocationCursor(BigInt(r.head ?? "0"))]),
  );
}
