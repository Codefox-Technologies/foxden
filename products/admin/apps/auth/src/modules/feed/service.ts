import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { encodeRevocationCursor } from "@codefox/shared/contracts/revocations.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { DbOrTx } from "@/db/client";
import { accessEvents, identities } from "@/db/schema";

/**
 * A product changes nothing until it reads this feed, so three properties must hold:
 * 1. **Strictly after the cursor, ascending.** Anything that reorders or skips loses a row for good, and it
 * may be a revocation.
 * 2. **`nextCursor` is the last row served, not the table's maximum**, or a truncated page drops revocations
 * silently.
 * 3. **Scoped to the asking app**: the route checks that `app` is the one whose secret signed.
 */

interface FeedQuery {
  app: AppId;
  /** Exclusive lower bound, zero-padded 20-digit. `REVOCATION_CURSOR_START` for a cold start. */
  since: string;
  kinds: Array<"granted" | "revoked">;
  limit: number;
}

type FeedEntry =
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

interface FeedPage {
  entries: FeedEntry[];
  nextCursor: string;
  servedAt: string;
  /** A product switches a person off only for a removal written after it. */
  switchOffAfter?: string;
}

/**
 * Null on a database with no mark (`feed_marks`): the page then carries none, and no product switches anybody
 * off.
 */
export async function switchOffMark(db: DbOrTx): Promise<bigint | null> {
  const rows = await db.execute<{ cursor: string }>(sql`select cursor::text as cursor from feed_marks where key = 'switch_off_after'`);
  const [row] = rows as unknown as { cursor: string }[];
  return row ? BigInt(row.cursor) : null;
}

export async function readFeed(db: DbOrTx, query: FeedQuery): Promise<FeedPage> {
  // The parameter is cast, not the column, so the index stays usable.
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
      // The role lives on `app_grants`, not on the event, so it is joined: a role correction never rewrites history
      // already served.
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

  const mark = await switchOffMark(db);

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
          // `access_events_reason_ck` makes this unreachable; a corrupted row then degrades to a vague entry instead of
          // failing the consumer's whole page.
          reason: row.reason ?? "grant_revoked",
        }
      : {
          ...base,
          kind: "granted" as const,
          grantedAt: row.createdAt.toISOString(),
          // A grant event whose grant row has vanished must still serialize. `appRoleSchema` refuses "", so it falls
          // back to the least-privileged word.
          role: row.role ?? "member",
          // `null` is "perpetual": grants carry no expiry.
          expiresAt: null,
        };
  });

  return {
    entries,
    // The last row served. On an empty page the consumer's own cursor is echoed, so it never jumps forward.
    nextCursor: entries.at(-1)?.cursor ?? query.since,
    servedAt: new Date().toISOString(),
    ...(mark === null ? {} : { switchOffAfter: encodeRevocationCursor(mark) }),
  };
}
