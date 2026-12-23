import { and, eq, isNotNull, lt, ne, or, sql } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { postTargets, socialAccounts, users } from "@/lib/db/schema";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { checkAccount, markBroken } from "./accounts";
import { clearAccountFigures } from "./figures";
import { NETWORKS } from "./networks";
import { BY_HAND } from "./words";

/** So a dead grant is found before a post needs it. */
const DAY_MS = 86_400_000;

export async function enqueueAccountChecksOnBoot(dbx: DbOrTx = getDb()): Promise<void> {
  await enqueueChainOnBoot(dbx, "social.check_accounts", `social.check_accounts:boot:${new Date().toISOString().slice(0, 10)}`);
}

async function warnEnding(db: Db, now: Date): Promise<number> {
  const soon = await db
    .select()
    .from(socialAccounts)
    .where(and(eq(socialAccounts.state, "connected"), isNotNull(socialAccounts.tokenExpiresAt), lt(socialAccounts.tokenExpiresAt, new Date(now.getTime() + 7 * DAY_MS))));
  let told = 0;
  for (const a of soon) {
    const left = a.tokenExpiresAt!.getTime() - now.getTime();
    if (left <= 0) {
      await markBroken(db, a, "expired", null, now);
      continue;
    }
    const stage = left <= DAY_MS ? DAY_MS : 7 * DAY_MS;
    // Told already at this stage.
    if (a.warnedAt && a.tokenExpiresAt!.getTime() - a.warnedAt.getTime() <= stage) continue;
    const label = NETWORKS[a.network].label;
    const notice = { topic: "trouble" as const, tone: "warning" as const, title: `${label}, ${a.handle}: the connection ends ${left <= DAY_MS ? "tomorrow" : "within a week"}`, body: `Reconnect it on Accounts before then, or posts for it will not go.`, href: "/social/accounts", groupKey: `account-ending:${a.id}:${left <= DAY_MS ? "day" : "week"}` };
    if (a.ownerId) await tellPerson(db, a.ownerId, notice);
    else await tellManagers(db, notice);
    await db.update(socialAccounts).set({ warnedAt: now }).where(eq(socialAccounts.id, a.id));
    told++;
  }
  return told;
}

async function cutLeavers(db: Db, now: Date): Promise<number> {
  const own = await db.select().from(socialAccounts).where(and(isNotNull(socialAccounts.ownerId), ne(socialAccounts.state, "disconnected")));
  const { decideAccess } = await import("@/lib/access/feed");
  let cut = 0;
  for (const a of own) {
    let allow = true;
    try {
      allow = (await decideAccess(a.ownerId!)).allow;
    } catch {
      allow = true;
    }
    if (allow) continue;
    await db.update(socialAccounts).set({ state: "disconnected", credentialBox: null, brokenReason: "owner_left", disconnectedAt: now }).where(eq(socialAccounts.id, a.id));
    await clearAccountFigures(db, [a.id]);
    await writeAudit(db, { actor: { type: "system" }, action: "social.account_disconnected", targetType: "social_account", targetId: a.id, meta: { network: a.network, owner_left: true } });
    const label = a.network === "other" && typeof a.config.networkName === "string" ? a.config.networkName : NETWORKS[a.network].label;
    await tellManagers(db, { topic: "trouble", tone: "warning", title: `${label}, ${a.handle} was disconnected`, body: "Its owner no longer has access. Their posts to it will not go.", href: "/social/accounts", groupKey: `account-left:${a.id}` });
    // Only their owner could mark them, so they are not posted and their posts settle, never Overdue for ever.
    const due = await db.update(postTargets).set({ state: "skipped", failure: "owner_left", failureDetail: BY_HAND.ownerLeft, leaseUntil: null }).where(and(eq(postTargets.accountId, a.id), eq(postTargets.state, "by_hand"))).returning({ postId: postTargets.postId });
    if (due.length) {
      const { settle } = await import("./publish");
      for (const { postId } of due) {
        await db.transaction((tx) => settle(tx, postId, now));
        await tellManagers(db, { topic: "trouble", tone: "warning", title: `${label}, ${a.handle}: ${BY_HAND.ownerLeft}`, body: "Its owner was to post it by hand and no longer has access, so nobody can mark it posted.", href: `/posts/${postId}`, groupKey: `by-hand-left:${postId}:${a.id}` });
      }
    }
    cut++;
  }
  return cut;
}

/**
 * Cleaned once access is refused and Admin's people feed says they have left, never on a refused access check alone,
 * and only on a second look at least seven days after the first: a revocation that lasts past one check must not cost
 * a person their connections. A look that finds them back lets the first one go. A place cleaned is kept as done.
 */
async function cleanLeaverPlaces(db: Db, now: Date): Promise<number> {
  const { adminSaysLeft, GONE_LOOK_AGAIN_MS, letGoPersonGone, notePersonGone, peopleWithPlaces, removePersonPlaces } = await import("./service-accounts");
  const { decideAccess } = await import("@/lib/access/feed");
  let cleaned = 0;
  for (const id of await peopleWithPlaces(db)) {
    let refused: boolean;
    try {
      refused = !(await decideAccess(id)).allow;
    } catch {
      // Not known this time: nothing is removed.
      continue;
    }
    const [person] = refused ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.id, id)).limit(1) : [];
    if (!person || !(await adminSaysLeft(db, person))) {
      await letGoPersonGone(db, id);
      continue;
    }
    const firstSeen = await notePersonGone(db, person.id, now);
    if (now.getTime() - firstSeen.getTime() < GONE_LOOK_AGAIN_MS) continue;
    cleaned += (await removePersonPlaces(db, { id: person.id, name: person.name || person.email }, now)).length;
  }
  return cleaned;
}

export async function runAccountChecks(db: Db, jobId: string, now: Date = new Date()): Promise<{ checked: number; warned: number; cut: number }> {
  await enqueueNextRun(db, "social.check_accounts", jobId, new Date(now.getTime() + DAY_MS));
  const cut = await cutLeavers(db, now);
  await cleanLeaverPlaces(db, now);
  const live = await db.select({ id: socialAccounts.id }).from(socialAccounts).where(or(eq(socialAccounts.state, "connected"), and(eq(socialAccounts.state, "broken"), sql`${socialAccounts.brokenReason} IN ('server_gone')`)));
  for (const a of live) {
    try {
      await checkAccount(db, a.id, { daily: true }, now);
    } catch (err) {
      console.error(`social.check_accounts: ${a.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const warned = await warnEnding(db, now);
  return { checked: live.length, warned, cut };
}

