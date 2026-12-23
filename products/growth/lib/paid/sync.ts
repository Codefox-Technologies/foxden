import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { adAccounts, adAudienceDestinations, adAudiencePeople, adAudienceRuns, adAudiences, contacts, type AdAccountPlatform, type ReleasedAudience } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { tellManagers } from "@/lib/notifications/tell";
import { zoneDate, wallTimeToUtc } from "@/lib/time/zones";
import { openAccount } from "./accounts";
import { previewAudience, releasedScope } from "./audiences";
import { FREE_MAIL } from "./freemail";
import { regionOf, sameSent, sentFor } from "./hash";
import { refreshHeld } from "./held";
import { ADS_JOINS, adsWhyNot, getAdsSettings, liveReach, NAMED_OF } from "./permission";
import { adapterFor } from "./platforms";
import { LIMITS } from "./platforms/limits";
import { isAdPlatformError, type Account, type AdPlatform, type Conn, type HashedRow } from "./platforms/types";
import { failureWords, guardWords, SYNC_REFUSE } from "./words";

/**
 * A sync reads the released copy, never the segment as it is now, and sends removes first (the safe direction), then
 * adds. A row of who is in is written only after the platform accepted its batch, so a killed run starts again from
 * the difference and sends no one twice. One run per destination at a time (`sending`); a dead worker's claim is
 * taken over after a quarter of an hour. A run that would add more than ten times the people the release counted adds
 * nobody and pauses the audience; removals still run.
 * A no, a Do not mail entry, an archive or an erase marks the person's rows `removing` everywhere and queues their
 * removal at once (`markRemovingFor`, the tick's sweep as the net under it); an erased person's rows keep only the
 * hashes, until the platform confirmed the removal.
 */

export type SyncWhy = "release" | "daily" | "asked" | "removal" | "remake";
const CLAIM_STALE_MS = 15 * 60_000;
const RETRY_MS = 15 * 60_000;
export const SYNC_NOW_GAP_MS = 10 * 60_000;
const USABLE = sql`c.normalized_email ~ '^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$'`;

function batchOf(account: Account): number {
  const own = Number((account.config as { practice?: { batch?: number } }).practice?.batch);
  return Number.isInteger(own) && own > 0 ? own : LIMITS[account.platform].audienceBatch;
}

const hhmm = (d: Date) => d.toISOString().slice(11, 16);

/** One job per destination, reason and minute (the claim keeps runs apart). */
export async function queueSyncs(dbx: DbOrTx, audienceId: string, accountIds: readonly string[], why: SyncWhy, now: Date): Promise<void> {
  const minute = now.toISOString().slice(0, 16);
  for (const accountId of accountIds) await enqueueJob(dbx, "paid.audience_sync", { audienceId, accountId, why }, { idempotencyKey: `paid-sync:${audienceId}:${accountId}:${why}:${minute}` });
}

async function shouldBeIn(dbx: DbOrTx, audienceId: string, r: ReleasedAudience, platform: AdAccountPlatform): Promise<Refused | Map<string, { sent: Record<string, string>; contactId: string | null; extra?: HashedRow["extra"] }>> {
  const scope = releasedScope(r);
  if ("error" in scope) return scope;
  const reach = await liveReach(dbx, r);
  const rows = (await dbx.execute(sql`
    SELECT c.id, c.normalized_email AS email, c.first_name, c.last_name, c.company, c.attributes->>'country' AS country,
      (ap.answer = 'yes' AND ap.named @> ARRAY[${NAMED_OF[platform]}]::text[]) AS named_yes
    FROM contacts c ${ADS_JOINS}
    WHERE (${scope}) AND (${adsWhyNot(reach, platform)}) IS NULL AND ${USABLE}
      AND NOT EXISTS (SELECT 1 FROM ad_audience_held h WHERE h.audience_id = ${audienceId} AND h.contact_id = c.id AND h.let_in_at IS NULL)`)) as unknown as Array<{ id: string; email: string; first_name: string | null; last_name: string | null; company: string | null; country: string | null; named_yes: boolean | null }>;
  const out = new Map<string, { sent: Record<string, string>; contactId: string | null; extra?: HashedRow["extra"] }>();
  if (r.kind === "companies") {
    // A company, by its email domain, named by the company its people most often give (or its domain).
    const by = new Map<string, Map<string, number>>();
    for (const row of rows) {
      const domain = row.email.slice(row.email.lastIndexOf("@") + 1);
      if (FREE_MAIL.includes(domain)) continue;
      const names = by.get(domain) ?? new Map<string, number>();
      const name = (row.company ?? "").trim() || domain;
      names.set(name, (names.get(name) ?? 0) + 1);
      by.set(domain, names);
    }
    for (const [domain, names] of by) {
      const name = [...names].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0]![0];
      out.set(domain, { sent: { companyName: name, companyEmailDomain: domain }, contactId: null });
    }
    return out;
  }
  for (const row of rows) {
    // Their country and consent go with an add (never kept): a service drops a person in a consent-required region
    // without a granted consent, a second net under the rule.
    const region = regionOf(row.country);
    out.set(row.id, { sent: sentFor(platform, r.sendNames, row), contactId: row.id, extra: { ...(region ? { region } : {}), consent: row.named_yes ? "granted" : "unspecified" } });
  }
  return out;
}

/**
 * In their key's order: a run dated in the past (the demo's seed) and the worker's run of the same destination can
 * both hold the claim, and written in one order they wait for each other instead of deadlocking.
 */
function byMemberKey<T extends { memberKey: string }>(rows: T[]): T[] {
  return rows.sort((x, y) => (x.memberKey < y.memberKey ? -1 : x.memberKey > y.memberKey ? 1 : 0));
}

/** Claim a destination for one run; null when another run holds it. */
async function claim(db: Db, audienceId: string, accountId: string, now: Date) {
  const [row] = await db
    .update(adAudienceDestinations)
    .set({ state: "sending", syncStartedAt: now })
    .where(
      and(
        eq(adAudienceDestinations.audienceId, audienceId),
        eq(adAudienceDestinations.accountId, accountId),
        ne(adAudienceDestinations.state, "removed"),
        or(ne(adAudienceDestinations.state, "sending"), isNull(adAudienceDestinations.syncStartedAt), lt(adAudienceDestinations.syncStartedAt, new Date(now.getTime() - CLAIM_STALE_MS))),
      ),
    )
    .returning();
  return row ?? null;
}

/** The managers are told once per destination and cause. */
async function fail(db: Db, a: { id: string; name: string }, accountId: string, platform: AdAccountPlatform, kind: string, detail: string | null, now: Date, opts: { retry?: boolean; told: string | null; words?: string; retryAfterSeconds?: number | null }): Promise<void> {
  // The service's own Retry-After when it asked for longer than Growth's wait.
  const retryAt = opts.retry ? new Date(now.getTime() + Math.max(RETRY_MS, (opts.retryAfterSeconds ?? 0) * 1000)) : null;
  // The time it tries again, on the workspace's clock (the zone its sync time is set in).
  const zone = (await getAdsSettings(db)).syncZone;
  const local = retryAt ? zoneDate(retryAt, zone) : null;
  const words = opts.words ?? failureWords(kind, LIMITS[platform].company, detail, local ? `${String(local.hour).padStart(2, "0")}:${String(local.minute).padStart(2, "0")}` : null);
  await db
    .update(adAudienceDestinations)
    .set({ state: "failed", failureKind: kind, failureDetail: words, syncStartedAt: null, ...(retryAt ? { syncRequestedAt: retryAt } : { syncRequestedAt: null }), failureTold: kind })
    .where(and(eq(adAudienceDestinations.audienceId, a.id), eq(adAudienceDestinations.accountId, accountId)));
  if (opts.told !== kind) {
    await tellManagers(db, { topic: "trouble", tone: "warning", title: `${a.name}: ${LIMITS[platform].label} needs a look`, body: words, href: `/ads/${a.id}`, groupKey: `ad-destination:${a.id}:${accountId}:${kind}` });
  }
}

export interface RunResult {
  outcome: "done" | "partial" | "failed" | "guarded" | "skipped";
  added: number;
  removed: number;
}

/** `still` reads each batch again just before it goes and drops whoever may no longer be sent. */
async function inBatches(
  platform: AdPlatform,
  conn: Conn,
  account: Account,
  listId: string,
  op: "add" | "remove",
  rows: HashedRow[],
  now: Date,
  keep: (accepted: string[]) => Promise<void>,
  still?: (batch: HashedRow[]) => Promise<HashedRow[]>,
  opts?: { limitedDataUse?: boolean },
): Promise<{ done: number; refused: number }> {
  const size = batchOf(account);
  let done = 0;
  let refused = 0;
  for (let i = 0; i < rows.length; i += size) {
    const batch = still ? await still(rows.slice(i, i + size)) : rows.slice(i, i + size);
    if (!batch.length) continue;
    const answer = await platform.changePeople(conn, account, listId, op, batch, now, opts);
    await keep(answer.accepted);
    done += answer.accepted.length;
    refused += answer.refused.length + (answer.unreadable ?? 0);
  }
  return { done, refused };
}

/**
 * A company list the platform takes only whole: the full set in one call, then the rows made to match what was sent.
 * Guarded, the list keeps who is in less who leaves. A list left with nobody is deleted at the platform, and made
 * anew when a company matches again.
 */
async function replaceWhole(
  db: Db,
  platform: AdPlatform,
  conn: Conn,
  account: Account,
  a: { id: string; name: string },
  dest: { remoteListId: string | null },
  current: ReadonlyArray<{ memberKey: string; sent: Record<string, string> }>,
  should: ReadonlyMap<string, { sent: Record<string, string> }>,
  toRemove: ReadonlyArray<{ memberKey: string }>,
  toAdd: ReadonlyArray<{ key: string }>,
  guarded: boolean,
  remake: boolean,
  now: Date,
): Promise<{ listId: string | null; added: number; removed: number }> {
  const leaving = new Set(toRemove.map((r) => r.memberKey));
  const keep: HashedRow[] = guarded ? current.filter((r) => !leaving.has(r.memberKey)).map((r) => ({ key: r.memberKey, sent: r.sent })) : [...should].map(([key, v]) => ({ key, sent: v.sent }));
  let listId = remake ? null : dest.remoteListId;
  const added = guarded ? 0 : toAdd.length;
  if (!leaving.size && !added && (listId || !keep.length)) return { listId, added: 0, removed: 0 };
  const where = and(eq(adAudienceDestinations.audienceId, a.id), eq(adAudienceDestinations.accountId, account.id));
  if (!keep.length) {
    if (listId) await platform.emptyOrDeleteList(conn, account, listId, now);
    listId = null;
  } else {
    listId = (await platform.replaceCompanies!(conn, account, { name: a.name, remoteId: listId, owner: a.id }, keep, now)).remoteId;
  }
  await db.transaction(async (tx) => {
    await tx.update(adAudienceDestinations).set({ remoteListId: listId }).where(where);
    await tx.delete(adAudiencePeople).where(and(eq(adAudiencePeople.audienceId, a.id), eq(adAudiencePeople.accountId, account.id)));
    if (keep.length) await tx.insert(adAudiencePeople).values(byMemberKey(keep.map((r) => ({ audienceId: a.id, accountId: account.id, memberKey: r.key, contactId: null, sent: r.sent, sentAt: new Date() }))));
  });
  return { listId, added, removed: leaving.size };
}

export async function syncDestination(db: Db, audienceId: string, accountId: string, why: SyncWhy, now: Date = new Date()): Promise<RunResult> {
  const [a] = await db.select().from(adAudiences).where(eq(adAudiences.id, audienceId)).limit(1);
  const skipped: RunResult = { outcome: "skipped", added: 0, removed: 0 };
  // Paused by the ten-times guard, its destinations still take people out: removals still run, nobody is added.
  const removalsOnly = a?.state === "paused" && a.guardedAt !== null;
  if (!a?.released || (a.state !== "live" && !removalsOnly) || !a.released.accountIds.includes(accountId)) return skipped;
  const [before] = await db.select({ state: adAudienceDestinations.state }).from(adAudienceDestinations).where(and(eq(adAudienceDestinations.audienceId, audienceId), eq(adAudienceDestinations.accountId, accountId))).limit(1);
  const dest = await claim(db, audienceId, accountId, now);
  if (!dest) return skipped;
  const opened = await openAccount(db, accountId);
  if ("error" in opened) {
    const platform = (await db.execute(sql`SELECT platform FROM ad_accounts WHERE id = ${accountId}`)) as unknown as Array<{ platform: AdAccountPlatform }>;
    await fail(db, a, accountId, platform[0]?.platform ?? "google", "disconnected", opened.error, now, { told: dest.failureTold });
    return { outcome: "failed", added: 0, removed: 0 };
  }
  const { conn, account } = opened;
  if (opened.connection.state !== "connected") {
    // The platform ended the sign-in (or refused it): nothing is tried until a person reconnects it.
    const why = opened.connection.brokenReason === "forbidden" ? "forbidden" : "auth_revoked";
    await fail(db, a, accountId, account.platform, why, null, now, { told: dest.failureTold });
    return { outcome: "failed", added: 0, removed: 0 };
  }
  const platform = adapterFor(conn.platform)!;
  const runId = newId("adr");
  await db.insert(adAudienceRuns).values({ id: runId, audienceId, accountId, why, startedAt: now });
  let added = 0;
  let removed = 0;
  let unusable = 0;
  try {
    await refreshHeld(db, audienceId, a.released.accountIds.length ? await platformsOf(db, a.released.accountIds) : [], now);
    const should = await shouldBeIn(db, audienceId, a.released, account.platform);
    if ("error" in should) throw new Error(should.error);
    const current = await db.select().from(adAudiencePeople).where(and(eq(adAudiencePeople.audienceId, audienceId), eq(adAudiencePeople.accountId, accountId)));
    const have = new Map(current.map((r) => [r.memberKey, r]));
    const toRemove = current.filter((r) => r.removing || !should.has(r.memberKey) || !sameSent(r.sent, should.get(r.memberKey)!.sent));
    const changed = new Set(toRemove.filter((r) => !r.removing && should.has(r.memberKey)).map((r) => r.memberKey));
    const toAdd = [...should].filter(([key]) => !have.has(key) || changed.has(key)).map(([key, v]) => ({ key, ...v }));
    // The ten-times guard: a rule that suddenly matches the whole book adds nobody.
    const tenTimes = should.size > 10 * Math.max(a.releasedCount ?? 0, 1);
    const guarded = removalsOnly || tenTimes;

    let listId: string | null = dest.remoteListId;
    if (a.kind === "companies" && platform.replaceCompanies) {
      const whole = await replaceWhole(db, platform, conn, account, a, dest, current, should, toRemove, toAdd, guarded, why === "remake", now);
      listId = whole.listId;
      added = whole.added;
      removed = whole.removed;
      if (guarded && !removalsOnly) await guard(db, a, should.size, now);
    } else {
      if (!listId || why === "remake") {
        const made = await platform.ensureList(conn, account, { name: a.name, kind: a.kind, remoteId: listId, owner: a.id }, now);
        listId = made.remoteId;
        await db.update(adAudienceDestinations).set({ remoteListId: listId }).where(and(eq(adAudienceDestinations.audienceId, audienceId), eq(adAudienceDestinations.accountId, accountId)));
      }

      const removeRows = toRemove.map((r) => ({ key: r.memberKey, sent: r.sent }));
      const r1 = await inBatches(platform, conn, account, listId, "remove", removeRows, now, async (accepted) => {
        if (accepted.length) await db.delete(adAudiencePeople).where(and(eq(adAudiencePeople.audienceId, audienceId), eq(adAudiencePeople.accountId, accountId), inArray(adAudiencePeople.memberKey, accepted)));
      });
      removed = r1.done;
      if (!guarded) {
        const byKey = new Map(toAdd.map((x) => [x.key, x]));
        // A no, a Do not mail entry, an archive or an erase that came while this run sends leaves its later batches: the
        // leaving path already ran and found no row for them, so the person is never added after it.
        const still = async (batch: HashedRow[]): Promise<HashedRow[]> => {
          const ids = batch.map((r) => byKey.get(r.key)?.contactId).filter((x): x is string => !!x);
          if (!ids.length) return batch;
          const allowed = new Set(((await db.execute(sql`
            SELECT c.id FROM contacts c LEFT JOIN ad_permissions ap ON ap.contact_id = c.id
            WHERE c.id IN ${ids} AND ap.answer IS DISTINCT FROM 'no' AND c.archived_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.normalized_email = c.normalized_email AND s.removed_at IS NULL)`)) as unknown as Array<{ id: string }>).map((r) => r.id));
          return batch.filter((r) => {
            const contactId = byKey.get(r.key)?.contactId;
            return !contactId || allowed.has(contactId);
          });
        };
        const r2 = await inBatches(
          platform,
          conn,
          account,
          listId,
          "add",
          // Each row's country and consent go with it, never kept.
          toAdd.map((x) => ({ key: x.key, sent: x.sent, ...(x.extra ? { extra: x.extra } : {}) })),
          now,
          async (accepted) => {
            if (!accepted.length) return;
            // A person erased while their batch was at the platform is kept without a contact, so the tick's net takes them out.
            // The share lock holds an erase back until the rows naming the others are in.
            await db.transaction(async (tx) => {
              const ids = [...new Set(accepted.map((key) => byKey.get(key)!.contactId).filter((x): x is string => !!x))];
              const here = new Set(ids.length ? (await tx.select({ id: contacts.id }).from(contacts).where(inArray(contacts.id, ids)).for("share")).map((r) => r.id) : []);
              await tx
                .insert(adAudiencePeople)
                // When the platform took them (not the run's start): the tick's sweep compares a no's time with it.
                .values(byMemberKey(accepted.map((key) => {
                  const contactId = byKey.get(key)!.contactId;
                  return { audienceId, accountId, memberKey: key, contactId: contactId && here.has(contactId) ? contactId : null, sent: byKey.get(key)!.sent, sentAt: new Date() };
                })))
                .onConflictDoNothing();
            });
          },
          a.kind === "people" ? still : undefined,
          account.platform === "meta" && (await getAdsSettings(db)).metaLimitedDataUse ? { limitedDataUse: true } : undefined,
        );
        added = r2.done;
        unusable = r2.refused;
      } else if (!removalsOnly) {
        await guard(db, a, should.size, now);
      }
    }

    const size = listId ? await platform.listSize(conn, account, listId, now) : null;
    const min = LIMITS[account.platform].minMatched;
    const state = guarded ? "paused" : size?.building ? "building" : size && size.value !== null && min !== null && size.value < min ? "too_small" : "in_step";
    await db
      .update(adAudienceDestinations)
      .set({
        state,
        sizeWords: size ? (state === "too_small" ? `${size.words}; ${min} needed` : size.words) : null,
        sizeValue: size?.value ?? null,
        sizeReadAt: size ? now : null,
        lastSyncedAt: now,
        syncRequestedAt: null,
        syncStartedAt: null,
        failureKind: null,
        failureDetail: null,
        failureTold: null,
      })
      .where(and(eq(adAudienceDestinations.audienceId, audienceId), eq(adAudienceDestinations.accountId, accountId)));
    const story = await previewAudience(db, { released: a.released, kind: a.kind, accountIds: [accountId], audienceId });
    const leftOut: Record<string, number> = "error" in story ? {} : { not_asked: story.notAsked, said_no: story.saidNo, do_not_mail: story.doNotMail, no_address: story.noAddress, region: story.region, not_named: Object.values(story.notNamedFor).reduce((s, x) => s + x, 0) };
    await db
      .update(adAudienceRuns)
      .set({ finishedAt: now, added, removed, held: "error" in story ? 0 : story.heldForPerson, unusable, leftOut, outcome: guarded ? "guarded" : unusable ? "partial" : "done" })
      .where(eq(adAudienceRuns.id, runId));
    if (added || removed) await writeAudit(db, { actor: { type: "system" }, action: "paid.audience_synced", targetType: "ad_audience", targetId: audienceId, meta: { account_id: accountId, added, removed, held: "error" in story ? 0 : story.heldForPerson } });
    return { outcome: guarded ? "guarded" : unusable ? "partial" : "done", added, removed };
  } catch (err) {
    if (!isAdPlatformError(err)) {
      // Not the platform's answer (a crash, a bug): the claim is let go, and the job's own retries run it again.
      await db.update(adAudienceDestinations).set({ state: before && before.state !== "sending" ? before.state : "pending", syncStartedAt: null }).where(and(eq(adAudienceDestinations.audienceId, audienceId), eq(adAudienceDestinations.accountId, accountId)));
      await db.update(adAudienceRuns).set({ finishedAt: new Date(), added, removed, outcome: "failed", failureKind: "crash" }).where(eq(adAudienceRuns.id, runId));
      throw err;
    }
    await db.update(adAudienceRuns).set({ finishedAt: now, added, removed, outcome: added || removed ? "partial" : "failed", failureKind: err.kind }).where(eq(adAudienceRuns.id, runId));
    if (err.kind === "gone") {
      // The platform deleted the list: nobody is in it any more, and the next sync makes it anew.
      await db.delete(adAudiencePeople).where(and(eq(adAudiencePeople.audienceId, audienceId), eq(adAudiencePeople.accountId, accountId)));
      await db.update(adAudienceDestinations).set({ remoteListId: null }).where(and(eq(adAudienceDestinations.audienceId, audienceId), eq(adAudienceDestinations.accountId, accountId)));
    }
    const accountOnly = err.scope === "account" && (err.kind === "auth_revoked" || err.kind === "forbidden");
    if (accountOnly) await db.update(adAccounts).set({ state: "broken", stateDetail: err.detail }).where(eq(adAccounts.id, accountId));
    else if (err.kind === "auth_revoked" || err.kind === "forbidden") {
      const { breakConnection } = await import("./accounts");
      await breakConnection(db, opened.connection, err.kind, now);
    }
    await fail(db, a, accountId, account.platform, err.kind, err.detail, now, { retry: err.kind === "transient" || err.kind === "rate_limited" || err.kind === "gone", told: dest.failureTold, retryAfterSeconds: err.retryAfterSeconds, ...(accountOnly ? { words: err.detail } : {}) });
    return { outcome: "failed", added, removed };
  }
}

async function platformsOf(dbx: DbOrTx, accountIds: readonly string[]): Promise<AdAccountPlatform[]> {
  const rows = (await dbx.execute(sql`SELECT DISTINCT platform FROM ad_accounts WHERE id IN ${[...accountIds]}`)) as unknown as Array<{ platform: AdAccountPlatform }>;
  return rows.map((r) => r.platform);
}

async function guard(db: Db, a: typeof adAudiences.$inferSelect, would: number, now: Date): Promise<void> {
  if (a.state !== "live") return;
  const [seg] = (await db.execute(sql`SELECT name FROM segments WHERE id = ${a.segmentId}`)) as unknown as Array<{ name: string }>;
  await db.update(adAudiences).set({ state: "paused", guardedAt: now, guardedCount: would, updatedAt: now }).where(eq(adAudiences.id, a.id));
  await db.update(adAudienceDestinations).set({ state: "paused" }).where(and(eq(adAudienceDestinations.audienceId, a.id), ne(adAudienceDestinations.state, "removed"), ne(adAudienceDestinations.state, "sending")));
  await writeAudit(db, { actor: { type: "system" }, action: "paid.audience_guarded", targetType: "ad_audience", targetId: a.id, meta: { would, released: a.releasedCount ?? 0 } });
  await tellManagers(db, { topic: "trouble", tone: "warning", title: `${a.name} was paused: ten times the people released`, body: guardWords(a.name, seg?.name ?? "Its segment", would, a.releasedCount ?? 0), href: `/ads/${a.id}`, groupKey: `ad-guard:${a.id}` });
}

/** Outside the daily sync. An erase marks them in the database, as the contact goes (`0304_ad_sync.sql`). */
export async function markRemovingFor(dbx: DbOrTx, contactIds: readonly string[], now: Date): Promise<number> {
  if (!contactIds.length) return 0;
  const marked = (await dbx.execute(sql`
    UPDATE ad_audience_people p SET removing = true, removing_since = ${now.toISOString()}::timestamptz
    WHERE NOT p.removing AND p.contact_id IN ${[...contactIds]}
    RETURNING p.audience_id, p.account_id`)) as unknown as Array<{ audience_id: string; account_id: string }>;
  await queueRemovals(dbx, marked.map((m) => ({ audienceId: m.audience_id, accountId: m.account_id })), now);
  return marked.length;
}

async function queueRemovals(dbx: DbOrTx, pairs: ReadonlyArray<{ audienceId: string; accountId: string }>, now: Date): Promise<void> {
  const minute = now.toISOString().slice(0, 16);
  for (const key of new Set(pairs.map((p) => `${p.audienceId} ${p.accountId}`))) {
    const [audienceId, accountId] = key.split(" ") as [string, string];
    await enqueueJob(dbx, "paid.audience_remove_people", { audienceId, accountId }, { idempotencyKey: `paid-remove-people:${audienceId}:${accountId}:${minute}` });
  }
}

const CURSOR_OVERLAP_MS = 10 * 60_000;

/**
 * The net under every leaving path: it reads ten minutes back for a transaction still open, marks any row sent at or
 * after its person's no, however long ago (a sync still running wrote it), and any row that lost its contact.
 */
async function sweepRemovals(db: Db, now: Date): Promise<number> {
  const [s] = (await db.execute(sql`SELECT removal_cursor_at, now() AS db_now FROM ad_settings WHERE id = 'default'`)) as unknown as Array<{ removal_cursor_at: string | null; db_now: string }>;
  const since = s?.removal_cursor_at ? new Date(new Date(s.removal_cursor_at).getTime() - CURSOR_OVERLAP_MS).toISOString() : "-infinity";
  const marked = (await db.execute(sql`
    UPDATE ad_audience_people p SET removing = true, removing_since = ${now.toISOString()}::timestamptz
    WHERE NOT p.removing AND (
      p.contact_id IN (
        SELECT c.id FROM contacts c JOIN suppressions sup ON sup.normalized_email = c.normalized_email AND sup.removed_at IS NULL WHERE sup.created_at > ${since}::timestamptz
        UNION SELECT ap.contact_id FROM ad_permissions ap WHERE ap.answer = 'no' AND ap.since > ${since}::timestamptz
        UNION SELECT c.id FROM contacts c WHERE c.archived_at > ${since}::timestamptz)
      OR EXISTS (SELECT 1 FROM ad_permissions ap WHERE ap.contact_id = p.contact_id AND ap.answer = 'no' AND ap.since <= p.sent_at)
      OR EXISTS (SELECT 1 FROM contacts c WHERE c.id = p.contact_id AND c.archived_at <= p.sent_at)
      OR EXISTS (SELECT 1 FROM contacts c JOIN suppressions sup ON sup.normalized_email = c.normalized_email AND sup.removed_at IS NULL WHERE c.id = p.contact_id AND sup.created_at <= p.sent_at)
      OR (p.contact_id IS NULL AND EXISTS (SELECT 1 FROM ad_audiences a WHERE a.id = p.audience_id AND a.kind = 'people')))
    RETURNING p.audience_id`)) as unknown as unknown[];
  if (s) await db.execute(sql`UPDATE ad_settings SET removal_cursor_at = ${s.db_now}::timestamptz WHERE id = 'default'`);
  // Only under a sign-in that stands (a broken or ended one is tried again once a person reconnects it), and not while
  // a refused removal backs off.
  const owed = (await db.execute(sql`
    SELECT DISTINCT p.audience_id, p.account_id FROM ad_audience_people p
    JOIN ad_accounts acc ON acc.id = p.account_id JOIN ad_connections cn ON cn.id = acc.connection_id
    WHERE p.removing AND cn.state = 'connected' AND acc.state <> 'removed'`)) as unknown as Array<{ audience_id: string; account_id: string }>;
  const due: Array<{ audienceId: string; accountId: string }> = [];
  for (const o of owed) if (!(await backingOff(db, o.audience_id, o.account_id, now))) due.push({ audienceId: o.audience_id, accountId: o.account_id });
  await queueRemovals(db, due, now);
  return marked.length;
}

/** After a removal the platform refused: ten minutes, doubling with each refusal in a row, to six hours at most. */
export const REMOVAL_RETRY: RetryPolicy = { baseMs: 10 * 60_000, capMs: 6 * 3_600_000 };

async function backingOff(db: Db, audienceId: string, accountId: string, now: Date): Promise<boolean> {
  const runs = await db
    .select({ outcome: adAudienceRuns.outcome, finishedAt: adAudienceRuns.finishedAt })
    .from(adAudienceRuns)
    .where(and(eq(adAudienceRuns.audienceId, audienceId), eq(adAudienceRuns.accountId, accountId), eq(adAudienceRuns.why, "removal")))
    .orderBy(desc(adAudienceRuns.startedAt))
    .limit(8);
  const refused = runs.findIndex((r) => r.outcome !== "failed");
  const inARow = refused === -1 ? runs.length : refused;
  if (!inARow || !runs[0]?.finishedAt) return false;
  const wait = retryDelayMs(REMOVAL_RETRY, inARow);
  return now.getTime() - runs[0].finishedAt.getTime() < wait;
}

export async function removePeople(db: Db, audienceId: string, accountId: string, now: Date = new Date()): Promise<{ removed: number }> {
  const rows = await db.select().from(adAudiencePeople).where(and(eq(adAudiencePeople.audienceId, audienceId), eq(adAudiencePeople.accountId, accountId), eq(adAudiencePeople.removing, true)));
  if (!rows.length) return { removed: 0 };
  const [dest] = await db.select().from(adAudienceDestinations).where(and(eq(adAudienceDestinations.audienceId, audienceId), eq(adAudienceDestinations.accountId, accountId))).limit(1);
  const opened = await openAccount(db, accountId);
  // A disconnected account cannot be changed: the rows wait. A broken sign-in is not tried: they wait for a person to reconnect it.
  if ("error" in opened || opened.connection.state !== "connected" || !dest?.remoteListId) return { removed: 0 };
  const runId = newId("adr");
  await db.insert(adAudienceRuns).values({ id: runId, audienceId, accountId, why: "removal", startedAt: now });
  try {
    const done = await inBatches(adapterFor(opened.conn.platform)!, opened.conn, opened.account, dest.remoteListId, "remove", rows.map((r) => ({ key: r.memberKey, sent: r.sent })), now, async (accepted) => {
      if (accepted.length) await db.delete(adAudiencePeople).where(and(eq(adAudiencePeople.audienceId, audienceId), eq(adAudiencePeople.accountId, accountId), inArray(adAudiencePeople.memberKey, accepted)));
    });
    await db.update(adAudienceRuns).set({ finishedAt: now, removed: done.done, outcome: "done" }).where(eq(adAudienceRuns.id, runId));
    return { removed: done.done };
  } catch (err) {
    if (!isAdPlatformError(err)) throw err;
    await db.update(adAudienceRuns).set({ finishedAt: now, outcome: "failed", failureKind: err.kind }).where(eq(adAudienceRuns.id, runId));
    return { removed: 0 };
  }
}

/**
 * The list deleted where the platform can, emptied where it cannot (Google). When the last goes, the audience is
 * removed.
 */
export async function removeDestination(db: Db, audienceId: string, accountId: string, now: Date = new Date()): Promise<{ removed: boolean }> {
  const [dest] = await db.select().from(adAudienceDestinations).where(and(eq(adAudienceDestinations.audienceId, audienceId), eq(adAudienceDestinations.accountId, accountId))).limit(1);
  if (!dest || dest.state === "removed") return { removed: false };
  if (dest.remoteListId) {
    const named = async () => {
      const [n] = await db.select({ name: adAudiences.name, platform: adAccounts.platform }).from(adAudiences).innerJoin(adAccounts, eq(adAccounts.id, accountId)).where(eq(adAudiences.id, audienceId)).limit(1);
      return { name: n?.name ?? "An audience", label: n ? LIMITS[n.platform].label : "the platform" };
    };
    // Its people stay on it until a person deletes the list there.
    const left = async (why: string) => {
      const { name, label } = await named();
      await tellManagers(db, { topic: "trouble", tone: "warning", title: `${name}: its list at ${label} was left there`, body: `It could not be deleted (${why}), so its people stay on it. Delete it in ${label}'s ad manager.`, href: "/ads#accounts", groupKey: `ad-list-left:${audienceId}:${accountId}` });
    };
    const opened = await openAccount(db, accountId);
    if ("error" in opened) await left(opened.error);
    else {
      try {
        await adapterFor(opened.conn.platform)!.emptyOrDeleteList(opened.conn, opened.account, dest.remoteListId, now);
      } catch (err) {
        if (!isAdPlatformError(err) || err.kind === "transient" || err.kind === "rate_limited") throw err;
        // Refused for the key or the sign-in: never forgotten. The list and its rows stay, the removal is owed, and the tick
        // tries it again under a sign-in that stands.
        if (err.kind === "auth_revoked") {
          await db.update(adAudienceDestinations).set({ removeOwedAt: dest.removeOwedAt ?? now, failureKind: err.kind, failureDetail: err.detail }).where(and(eq(adAudienceDestinations.audienceId, audienceId), eq(adAudienceDestinations.accountId, accountId)));
          const { name, label } = await named();
          await tellManagers(db, { topic: "trouble", tone: "warning", title: `${name}: its list at ${label} waits to be deleted`, body: `${label} refused the key (${err.detail}). Its list is deleted once the key works again; until then its people stay on it.`, href: "/ads#accounts", groupKey: `ad-list-owed:${audienceId}:${accountId}` });
          return { removed: false };
        }
        if (err.kind !== "gone") await left(err.detail);
      }
    }
  }
  await db.transaction(async (tx) => {
    await tx.delete(adAudiencePeople).where(and(eq(adAudiencePeople.audienceId, audienceId), eq(adAudiencePeople.accountId, accountId)));
    await tx.update(adAudienceDestinations).set({ state: "removed", removedAt: now, remoteListId: null, syncRequestedAt: null, syncStartedAt: null, removeOwedAt: null }).where(and(eq(adAudienceDestinations.audienceId, audienceId), eq(adAudienceDestinations.accountId, accountId)));
    const [left] = (await tx.execute(sql`SELECT count(*)::int AS n FROM ad_audience_destinations WHERE audience_id = ${audienceId} AND state <> 'removed'`)) as unknown as Array<{ n: number }>;
    const [a] = await tx.select({ state: adAudiences.state, released: adAudiences.released }).from(adAudiences).where(eq(adAudiences.id, audienceId)).limit(1);
    if ((left?.n ?? 0) === 0 && a && (a.state === "live" || a.state === "paused")) await tx.update(adAudiences).set({ state: "removed", updatedAt: now }).where(eq(adAudiences.id, audienceId));
  });
  return { removed: true };
}

/** Stopping is never held: a tool too. A draft or a waiting one was never sent: it is archived. */
export async function removeAudience(db: Db, by: User, audienceId: string, accountId: string | null, now: Date = new Date()): Promise<Refused | { removing: string[]; archived: boolean }> {
  if (by.kind === "agent" || !canManage(by)) return { error: SYNC_REFUSE.remove };
  const [a] = await db.select().from(adAudiences).where(eq(adAudiences.id, audienceId)).limit(1);
  if (!a || a.archivedAt) return { error: "No audience has that id: list_ad_audiences names them." };
  if (a.state === "draft" || a.state === "waiting") {
    await db.transaction(async (tx) => {
      await tx.update(adAudiences).set({ archivedAt: now, askedAt: null, askedBy: null, askedFor: null, askNote: null, askedFingerprint: null, updatedAt: now }).where(eq(adAudiences.id, audienceId));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.audience_removed", targetType: "ad_audience", targetId: audienceId, meta: { archived: true } });
    });
    return { removing: [], archived: true };
  }
  const dests = await db.select({ accountId: adAudienceDestinations.accountId }).from(adAudienceDestinations).where(and(eq(adAudienceDestinations.audienceId, audienceId), ne(adAudienceDestinations.state, "removed")));
  const ids = accountId ? dests.filter((d) => d.accountId === accountId).map((d) => d.accountId) : dests.map((d) => d.accountId);
  if (accountId && !ids.length) return { error: SYNC_REFUSE.noDestination };
  await db.transaction(async (tx) => {
    if (a.released) {
      // Narrowing what was released, at once: these destinations are no longer synced.
      const released = { ...a.released, accountIds: a.released.accountIds.filter((x) => !ids.includes(x)) };
      const { fingerprintOf } = await import("./fingerprint");
      await tx.update(adAudiences).set({ released, releasedFingerprint: fingerprintOf(released), updatedAt: now }).where(eq(adAudiences.id, audienceId));
    }
    // Each request is its own job (a second press, or a destination removed again, is never one already done).
    for (const id of ids) await enqueueJob(tx, "paid.audience_remove", { audienceId, accountId: id }, { idempotencyKey: `paid-remove:${audienceId}:${id}:${randomUUID()}` });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.audience_removed", targetType: "ad_audience", targetId: audienceId, meta: { destinations: ids.length } });
  });
  return { removing: ids, archived: false };
}

/** Only what was released, at most once every ten minutes per destination. */
export async function syncNow(db: Db, audienceId: string, now: Date = new Date()): Promise<Refused | { queued: string[] }> {
  const [a] = await db.select().from(adAudiences).where(eq(adAudiences.id, audienceId)).limit(1);
  if (!a || a.state !== "live" || !a.released) return { error: SYNC_REFUSE.notLive };
  const dests = await db.select().from(adAudienceDestinations).where(and(eq(adAudienceDestinations.audienceId, audienceId), inArray(adAudienceDestinations.accountId, a.released.accountIds.length ? a.released.accountIds : ["none"])));
  const recent = dests.filter((d) => d.lastSyncedAt && now.getTime() - d.lastSyncedAt.getTime() < SYNC_NOW_GAP_MS);
  if (recent.length === dests.length && dests.length) return { error: SYNC_REFUSE.tooSoon(hhmm(recent.sort((x, y) => y.lastSyncedAt!.getTime() - x.lastSyncedAt!.getTime())[0]!.lastSyncedAt!)) };
  const due = dests.filter((d) => !recent.includes(d) && d.state !== "removed").map((d) => d.accountId);
  await db.update(adAudienceDestinations).set({ syncRequestedAt: now }).where(and(eq(adAudienceDestinations.audienceId, audienceId), inArray(adAudienceDestinations.accountId, due.length ? due : ["none"])));
  await queueSyncs(db, audienceId, due, "asked", now);
  return { queued: due };
}

/**
 * The daily sync's time most lately passed: today's on the clock it is set in, or the day before's while today's is
 * still ahead. A day whose sync the tick missed (the box down over its time) is owed from then on, past midnight too,
 * not skipped to the next day's time.
 */
function lastDailyAt(now: Date, time: string, zone: string): Date {
  const today = zoneDate(now, zone);
  const on = (back: number) => wallTimeToUtc(new Date(Date.UTC(today.year, today.month - 1, today.day - back)).toISOString().slice(0, 10), time, zone).at;
  const at = on(0);
  return at.getTime() <= now.getTime() ? at : on(1);
}

export async function dueSyncs(db: Db, now: Date): Promise<Array<{ audienceId: string; accountId: string; why: SyncWhy }>> {
  const s = await getAdsSettings(db);
  const at = lastDailyAt(now, s.syncAt, s.syncZone);
  const rows = (await db.execute(sql`
    SELECT d.audience_id, d.account_id, d.sync_requested_at, d.last_synced_at FROM ad_audience_destinations d
    JOIN ad_audiences a ON a.id = d.audience_id
    WHERE a.state = 'live' AND a.archived_at IS NULL AND d.state <> 'removed' AND d.state <> 'sending'
      AND a.released->'accountIds' ? d.account_id
      AND ((d.sync_requested_at IS NOT NULL AND d.sync_requested_at <= ${now.toISOString()}::timestamptz)
        OR d.last_synced_at IS NULL OR d.last_synced_at < ${at.toISOString()}::timestamptz)`)) as unknown as Array<{ audience_id: string; account_id: string; sync_requested_at: string | null; last_synced_at: string | null }>;
  return rows.map((r) => ({ audienceId: r.audience_id, accountId: r.account_id, why: r.sync_requested_at ? (r.last_synced_at ? "asked" : "release") : "daily" }));
}

export const PAID_TICK_MS = 5 * 60_000;

export async function runPaidTick(db: Db, jobId: string | null, now: Date = new Date()): Promise<{ syncs: number; removing: number; checks: number }> {
  if (jobId) {
    const { enqueueNextRun } = await import("@/lib/jobs/service");
    await enqueueNextRun(db, "paid.tick", jobId, new Date(now.getTime() + PAID_TICK_MS));
  }
  const removing = await sweepRemovals(db, now);
  // A list whose deletion was refused for the key: tried again each hour while its sign-in stands (a broken one waits
  // for a person to reconnect it).
  const owed = (await db.execute(sql`
    SELECT d.audience_id, d.account_id FROM ad_audience_destinations d
    JOIN ad_accounts acc ON acc.id = d.account_id JOIN ad_connections cn ON cn.id = acc.connection_id
    WHERE d.remove_owed_at IS NOT NULL AND d.state <> 'removed' AND cn.state = 'connected' AND acc.state <> 'removed'`)) as unknown as Array<{ audience_id: string; account_id: string }>;
  const hour = now.toISOString().slice(0, 13);
  for (const o of owed) await enqueueJob(db, "paid.audience_remove", { audienceId: o.audience_id, accountId: o.account_id }, { idempotencyKey: `paid-remove-owed:${o.audience_id}:${o.account_id}:${hour}` });
  const due = await dueSyncs(db, now);
  const minute = now.toISOString().slice(0, 16);
  for (const d of due) await enqueueJob(db, "paid.audience_sync", { audienceId: d.audienceId, accountId: d.accountId, why: d.why }, { idempotencyKey: `paid-sync:${d.audienceId}:${d.accountId}:${d.why}:${minute}` });
  const stale = (await db.execute(sql`SELECT id FROM ad_accounts WHERE state <> 'removed' AND (checked_at IS NULL OR checked_at < ${new Date(now.getTime() - 86_400_000).toISOString()}::timestamptz)`)) as unknown as Array<{ id: string }>;
  const day = now.toISOString().slice(0, 10);
  for (const a of stale) await enqueueJob(db, "paid.account_check", { accountId: a.id }, { idempotencyKey: `paid-check:${a.id}:${day}` });
  const slot = `${now.toISOString().slice(0, 15)}0`;
  const [started] = (await db.execute(sql`SELECT EXISTS (SELECT 1 FROM ad_conversions WHERE state IN ('live', 'paused')) AS any`)) as unknown as Array<{ any: boolean }>;
  if (started?.any) await enqueueJob(db, "paid.conversions_collect", {}, { idempotencyKey: `paid-collect:${slot}` });
  const { queueDueSends } = await import("./send");
  await queueDueSends(db, now);
  const { dueSpendReads } = await import("./spend");
  await dueSpendReads(db, now);
  return { syncs: due.length, removing, checks: stale.length };
}
