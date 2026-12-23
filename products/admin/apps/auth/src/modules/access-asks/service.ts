import { eq, sql } from "drizzle-orm";
import { isGrantable, type OrgKind } from "@codefox/shared/auth/grants.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { Db, DbOrTx } from "@/db/client";
import { identities, orgs } from "@/db/schema";
import { installedProducts } from "@/lib/configured-apps";
import { writeAudit } from "@/modules/audit/service";
import { activeOwners, hasLiveGrant } from "@/modules/grants/service";
import * as copy from "@/modules/notifications/copy";
import { conn, inbox } from "@/modules/notifications/service";
import { TOPIC } from "@/modules/notifications/topics";

/**
 * There is no table: an ask is the Owners' bell notice, one per person and app, and it goes when the notice
 * does.
 */

const keyOf = (identityId: string, app: AppId) => `ask:${identityId}:${app}`;

/** Null unless this app is one they could be given and do not have. */
async function asker(db: DbOrTx, identityId: string, app: AppId) {
  if (!installedProducts().includes(app)) return null;
  const [person] = await db
    .select({ id: identities.id, name: identities.name, email: identities.email, kind: identities.kind, status: identities.status, org: orgs.kind, orgStatus: orgs.status })
    .from(identities)
    .innerJoin(orgs, eq(orgs.id, identities.orgId))
    .where(eq(identities.id, identityId));
  if (!person || person.kind !== "person" || person.status !== "active" || person.orgStatus !== "active") return null;
  if (!isGrantable(app, person.org as OrgKind)) return null;
  return (await hasLiveGrant(db, identityId, app)) ? null : person;
}

export async function canAskFor(db: DbOrTx, identityId: string, app: AppId): Promise<boolean> {
  return (await asker(db, identityId, app)) !== null;
}

/** `unheard`: no Owner takes these notices, so the person has to write to one. */
export async function askForApp(db: Db, identityId: string, app: AppId): Promise<"asked" | "unheard" | "not_askable"> {
  return db.transaction(async (tx) => {
    const person = await asker(tx, identityId, app);
    if (!person) return "not_askable";
    const told = await inbox.notify(conn(tx), {
      to: (await activeOwners(tx)).map((owner) => owner.id),
      topic: TOPIC.access.id,
      tone: "accent",
      ...copy.askedForApp(person, app),
      href: `/people/${identityId}?give=${app}`,
      actorName: copy.personLabel(person),
      groupKey: keyOf(identityId, app),
    });
    if (told.length === 0) return "unheard";
    await writeAudit(tx, { actorIdentityId: identityId, action: "access.asked", entityType: "identity", entityId: identityId, after: { app } });
    return "asked";
  });
}

/** Requests no Owner has answered, oldest first: each is one notice per Owner, so they are read once per key. */
export async function openAsks(db: DbOrTx): Promise<Array<{ identityId: string; name: string | null; email: string; app: AppId; askedAt: Date }>> {
  const rows = await db.execute<{ group_key: string; asked_at: string | Date }>(sql`
    SELECT group_key, min(created_at) AS asked_at FROM inbox_notices WHERE group_key LIKE 'ask:%' GROUP BY group_key ORDER BY 2`);
  const out: Awaited<ReturnType<typeof openAsks>> = [];
  for (const row of rows) {
    const [, identityId, app] = row.group_key.split(":");
    // One that was since given, suspended or uninstalled is no longer a request.
    const person = await asker(db, identityId ?? "", app as AppId);
    if (person) out.push({ identityId: person.id, name: person.name, email: person.email, app: app as AppId, askedAt: new Date(row.asked_at) });
  }
  return out;
}

export async function answerAsk(db: Db, identityId: string, app: AppId): Promise<void> {
  try {
    const asks = await db.execute(sql`DELETE FROM inbox_notices WHERE group_key = ${keyOf(identityId, app)} RETURNING id`);
    if ((asks as unknown as unknown[]).length === 0) return;
    await inbox.notify(conn(db), { to: [identityId], topic: TOPIC.access.id, tone: "success", ...copy.appGiven(app), href: "/profile" });
  } catch (error) {
    // The access is given whatever happens to the notice.
    console.warn(`[access-asks] ask not answered: ${String(error).slice(0, 200)}`);
  }
}
