import "server-only";
import { sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { Db, DbOrTx } from "@/db/client";
import { accessEvents } from "@/db/schema";
import { newId } from "@/common/ids";
import { writeAudit } from "@/modules/audit/service";
import { switchOffMark } from "@/modules/feed/service";

/**
 * People removed before products began switching a removed person off (the feed's mark). They cannot sign in,
 * but each product still has them as they were. Nothing reaches back on its own: an Owner says so, which
 * writes each removal again, after the mark. Nothing of theirs is deleted.
 */

export interface EarlierRemoval {
  identityId: string;
  name: string;
  email: string;
  suspended: boolean;
  apps: AppId[];
  since: Date;
}

interface Row extends Record<string, unknown> {
  identity_id: string;
  app: AppId;
  reason: "identity_suspended" | "identity_deleted" | "grant_revoked";
  external_user_id: string;
  created_at: Date;
  name: string | null;
  email: string;
  status: string;
}

/** Each (person, product) whose LATEST feed entry is a removal written at or before the mark. */
async function rows(db: DbOrTx, identityId?: string): Promise<Row[]> {
  const mark = await switchOffMark(db);
  if (mark === null) return [];
  const found = await db.execute<Row>(sql`
    select l.identity_id, l.app, l.reason, l.external_user_id, l.created_at, i.name, i.email, i.status
      from (select distinct on (e.identity_id, e.app) e.* from access_events e order by e.identity_id, e.app, e.cursor desc) l
      join identities i on i.id = l.identity_id
     where l.kind = 'revoked' and l.reason in ('identity_suspended', 'identity_deleted', 'grant_revoked')
       and l.cursor <= ${mark.toString()}::bigint
       and l.external_user_id not like 'unlinked:%'
       ${identityId ? sql`and l.identity_id = ${identityId}` : sql``}
     order by l.created_at, l.identity_id, l.app`);
  return found as unknown as Row[];
}

export async function earlierRemovals(db: DbOrTx, identityId?: string): Promise<EarlierRemoval[]> {
  const people = new Map<string, EarlierRemoval>();
  for (const row of await rows(db, identityId)) {
    let at = people.get(row.identity_id);
    if (!at) people.set(row.identity_id, (at = { identityId: row.identity_id, name: row.name ?? row.email, email: row.email, suspended: row.status === "suspended", apps: [], since: new Date(row.created_at) }));
    at.apps.push(row.app);
  }
  return [...people.values()];
}

/**
 * Only what `earlierRemovals` lists at this moment is written, so somebody given access back since is not
 * removed again. Returns how many people it was written for.
 */
export async function switchOffEarlierRemovals(db: Db, input: { identityIds: readonly string[] | "all"; actorIdentityId: string }): Promise<number> {
  return db.transaction(async (tx) => {
    const wanted = input.identityIds === "all" ? null : new Set(input.identityIds);
    const mine = (await rows(tx)).filter((row) => !wanted || wanted.has(row.identity_id));
    const apps = new Map<string, AppId[]>();
    for (const row of mine) {
      await tx.insert(accessEvents).values({ id: newId("evt"), kind: "revoked", identityId: row.identity_id, app: row.app, externalUserId: row.external_user_id, reason: row.reason });
      apps.set(row.identity_id, [...(apps.get(row.identity_id) ?? []), row.app]);
    }
    for (const [identityId, list] of apps) {
      await writeAudit(tx, { actorIdentityId: input.actorIdentityId, action: "identity.switched_off_in_products", entityType: "identity", entityId: identityId, after: { apps: list } });
    }
    return apps.size;
  });
}
