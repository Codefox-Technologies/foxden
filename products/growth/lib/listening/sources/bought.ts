import { and, asc, eq, inArray, like, sql } from "drizzle-orm";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage, MANAGE_REFUSAL } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { jobOutbox, listeningSources, watchItems } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/service";
import { isSocialError } from "@/lib/social/errors";
import { storeHeard } from "../intake";
import { getListeningSettings } from "../settings";
import { openSourceSecrets, sealSourceSecrets } from "./box";
import {
  candidateOfPushed,
  isSlug,
  mintProviderSecret,
  PROVIDER_LIMITS,
  PROVIDER_PREFIX,
  readBatch,
  SIGNATURE_HEADER,
  slugOf,
  verifyPush,
  type PushedMention,
  type ProviderConfig,
  type ProviderSecrets,
} from "./provider";
import { fetchRedditToken, redditConfigOf, type RedditConfig, type RedditSecrets } from "./reddit";
import { PROVIDER_REFUSE, REDDIT_REFUSE } from "./words";
import { keepingDays } from "../words";

/**
 * Reddit's app secret is sealed and never shown again. A provider's door, `receivePush`, checks the signature first,
 * then the limit, then the batch's shape, answers 202 and stores in the background, never a 500.
 */

const manager = (by: User) => canManage(by) && by.kind !== "agent";

export interface RedditAppInput {
  clientId?: unknown;
  secret?: unknown;
  username?: unknown;
  subreddits?: unknown;
  approved?: unknown;
}

export function subredditsOf(raw: unknown): Refused | string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.some((s) => typeof s !== "string")) return { error: REDDIT_REFUSE.subreddit(String(raw)) };
  const out: string[] = [];
  for (const s of raw as string[]) {
    const name = s.trim().replace(/^\/?r\//i, "");
    if (!name) continue;
    if (!/^[A-Za-z0-9_]{2,21}$/.test(name)) return { error: REDDIT_REFUSE.subreddit(s) };
    if (!out.some((o) => o.toLowerCase() === name.toLowerCase())) out.push(name);
  }
  return out.length > 20 ? { error: REDDIT_REFUSE.subreddits } : out;
}

/** Nothing is kept unless Reddit answers a token for what was typed. */
export async function saveRedditApp(db: Db, by: User, input: RedditAppInput, now: Date = new Date()): Promise<Refused | { turnedOn: boolean }> {
  if (!manager(by)) return { error: MANAGE_REFUSAL };
  const clientId = typeof input.clientId === "string" ? input.clientId.trim() : "";
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(clientId)) return { error: REDDIT_REFUSE.clientId };
  const username = typeof input.username === "string" ? input.username.trim().replace(/^\/?u\//i, "") : "";
  if (!/^[A-Za-z0-9_-]{3,20}$/.test(username)) return { error: REDDIT_REFUSE.username };
  const subreddits = subredditsOf(input.subreddits);
  if (!Array.isArray(subreddits)) return subreddits;
  if (input.approved !== true) return { error: REDDIT_REFUSE.approved };
  const [row] = await db.select().from(listeningSources).where(eq(listeningSources.id, "reddit"));
  if (!row) return { error: REDDIT_REFUSE.notSetUp };
  const kept = openSourceSecrets<RedditSecrets>("reddit", row.credentialBox);
  const typed = typeof input.secret === "string" ? input.secret.trim() : "";
  const secret = typed || (kept?.secret ?? "");
  if (!secret) return { error: REDDIT_REFUSE.secret };
  const config: RedditConfig = { client_id: clientId, username, subreddits, approved_by: by.id, approved_at: now.toISOString() };
  // Asked once, before anything is kept.
  let token: { token: string; until: string };
  try {
    token = await fetchRedditToken(config, secret, now);
  } catch (err) {
    return { error: REDDIT_REFUSE.refused(isSocialError(err) ? err.detail : "it did not answer.") };
  }
  return db.transaction(async (tx) => {
    const [now2] = await tx.select().from(listeningSources).where(eq(listeningSources.id, "reddit")).for("update");
    const turnsOn = !now2!.isOn && !now2!.credentialBox;
    await tx
      .update(listeningSources)
      .set({
        config: { ...now2!.config, ...config },
        credentialBox: sealSourceSecrets("reddit", { secret, token: token.token, tokenUntil: token.until } satisfies RedditSecrets),
        changedBy: by.id,
        changedAt: now,
        nextReadAt: now,
        state: "ok",
        stateDetail: null,
        ...(turnsOn ? { isOn: true } : {}),
      })
      .where(eq(listeningSources.id, "reddit"));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "listening.source_set_up", targetType: "listening_source", targetId: "reddit", meta: { source: "reddit", subreddits: subreddits.length, turned_on: turnsOn } });
    return { turnedOn: turnsOn };
  });
}

/** Never its secret. */
export async function redditAppView(dbx: DbOrTx) {
  const [row] = await dbx.select({ config: listeningSources.config, box: listeningSources.credentialBox }).from(listeningSources).where(eq(listeningSources.id, "reddit"));
  const c = redditConfigOf(row?.config ?? {});
  return { clientId: c.client_id ?? "", username: c.username ?? "", subreddits: c.subreddits ?? [], approved: !!c.approved_by, secretKept: !!row?.box };
}

export interface ProviderView {
  id: string;
  slug: string;
  label: string;
  termsUrl: string;
  keepHours: number | null;
  sendsToAi: boolean;
  watchItemIds: string[];
  address: string;
  lastReadAt: Date | null;
  lastFound: number;
}

export const doorOf = (slug: string) => `${env().BASE_URL.replace(/\/+$/, "")}/api/listening/in/${slug}`;

export async function listProviders(dbx: DbOrTx): Promise<ProviderView[]> {
  const rows = await dbx.select().from(listeningSources).where(and(like(listeningSources.id, `${PROVIDER_PREFIX}%`), eq(listeningSources.kind, "push"))).orderBy(asc(listeningSources.id));
  return rows
    .filter((r) => !(r.config as ProviderConfig).removed_at && r.credentialBox)
    .map((r) => {
      const c = r.config as ProviderConfig;
      const slug = r.id.slice(PROVIDER_PREFIX.length);
      return { id: r.id, slug, label: r.label, termsUrl: c.terms_url ?? "", keepHours: r.keepHours, sendsToAi: r.sendsToAi, watchItemIds: c.watch_item_ids ?? [], address: doorOf(slug), lastReadAt: r.lastReadAt, lastFound: r.lastFound };
    });
}

export interface ProviderInput {
  name?: unknown;
  termsUrl?: unknown;
  licence?: unknown;
  keepHours?: unknown;
  sendsToAi?: unknown;
  watchItemIds?: unknown;
}

/** A manager's. The one time the secret is ever shown. */
export async function addProvider(db: Db, by: User, input: ProviderInput, now: Date = new Date()): Promise<Refused | { provider: ProviderView; secret: string }> {
  if (!manager(by)) return { error: MANAGE_REFUSAL };
  const name = typeof input.name === "string" ? input.name.trim().replace(/\s+/g, " ") : "";
  if (!name || name.length > PROVIDER_LIMITS.name) return { error: PROVIDER_REFUSE.name };
  const termsUrl = typeof input.termsUrl === "string" ? input.termsUrl.trim() : "";
  if (!/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(termsUrl) || termsUrl.length > 2_000) return { error: PROVIDER_REFUSE.termsUrl };
  if (input.licence !== true) return { error: PROVIDER_REFUSE.licence };
  const settings = await getListeningSettings(db);
  const max = keepingDays(settings.keepDays) * 24;
  const keepHours = input.keepHours === undefined || input.keepHours === null || input.keepHours === "" ? null : Number(input.keepHours);
  if (keepHours !== null && (!Number.isInteger(keepHours) || keepHours < 1 || keepHours > max)) return { error: PROVIDER_REFUSE.keepHours(max) };
  const ids = input.watchItemIds === undefined ? [] : input.watchItemIds;
  if (!Array.isArray(ids) || ids.some((i) => typeof i !== "string")) return { error: PROVIDER_REFUSE.items };
  const watchIds = [...new Set(ids as string[])];
  if (watchIds.length && (await db.select({ id: watchItems.id }).from(watchItems).where(inArray(watchItems.id, watchIds))).length !== watchIds.length) return { error: PROVIDER_REFUSE.items };
  const secret = mintProviderSecret();
  return db.transaction(async (tx) => {
    // Unique against every provider ever added: a removed one's address is never reused.
    const taken = new Set((await tx.select({ id: listeningSources.id }).from(listeningSources).where(like(listeningSources.id, `${PROVIDER_PREFIX}%`))).map((r) => r.id.slice(PROVIDER_PREFIX.length)));
    const base = slugOf(name).slice(0, PROVIDER_LIMITS.slug - 4);
    let slug = base;
    for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
    const id = `${PROVIDER_PREFIX}${slug}`;
    const config: ProviderConfig = { terms_url: termsUrl, licence_by: by.id, licence_at: now.toISOString(), watch_item_ids: watchIds };
    await tx.insert(listeningSources).values({
      id,
      kind: "push",
      label: name,
      isOn: true,
      config: config as Record<string, unknown>,
      credentialBox: sealSourceSecrets(id, { secret } satisfies ProviderSecrets),
      keepHours,
      sendsToAi: input.sendsToAi === true,
      everyMinutes: 15,
      changedBy: by.id,
      changedAt: now,
    });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "listening.provider_added", targetType: "listening_source", targetId: id, meta: { sends_to_ai: input.sendsToAi === true } });
    const provider = (await listProviders(tx)).find((p) => p.id === id)!;
    return { provider, secret };
  });
}

/** Its secret is deleted and its door refuses from then; what it sent stays. */
export async function removeProvider(db: Db, by: User, sourceId: unknown, now: Date = new Date()): Promise<Refused | { removed: true }> {
  if (!manager(by)) return { error: MANAGE_REFUSAL };
  if (typeof sourceId !== "string" || !sourceId.startsWith(PROVIDER_PREFIX)) return { error: PROVIDER_REFUSE.notFound };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(listeningSources).where(eq(listeningSources.id, sourceId)).for("update");
    if (!row || row.kind !== "push" || !row.credentialBox || (row.config as ProviderConfig).removed_at) return { error: PROVIDER_REFUSE.notFound };
    await tx
      .update(listeningSources)
      .set({ credentialBox: null, isOn: false, config: { ...row.config, removed_at: now.toISOString() }, changedBy: by.id, changedAt: now })
      .where(eq(listeningSources.id, sourceId));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "listening.provider_removed", targetType: "listening_source", targetId: sourceId });
    return { removed: true as const };
  });
}

export interface DoorAnswer {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

const no = (status: number, error: string, headers?: Record<string, string>): DoorAnswer => ({ status, body: { error }, ...(headers ? { headers } : {}) });

/** A secret no door has, checked against when the address names no door at all. */
const UNKNOWN_DOOR_SECRET = "no-door-0123456789abcdef0123456789abcdef";

/**
 * The signature first (a door that does not exist refuses like a wrong signature, so nothing can be learnt from it),
 * then the limit, then the body. Queued once per batch id.
 */
export async function receivePush(db: Db, slug: string, body: string, signature: string | null, now: Date = new Date()): Promise<DoorAnswer> {
  const refused = () => no(401, `The ${SIGNATURE_HEADER} header does not match this door's secret, or its time is more than 5 minutes off.`);
  // After the same work, so nothing is learnt from it either.
  if (!isSlug(slug)) {
    verifyPush(UNKNOWN_DOOR_SECRET, body, signature, now);
    return refused();
  }
  const [row] = await db.select().from(listeningSources).where(eq(listeningSources.id, `${PROVIDER_PREFIX}${slug}`));
  const secrets = row && row.kind === "push" && !(row.config as ProviderConfig).removed_at ? openSourceSecrets<ProviderSecrets>(row.id, row.credentialBox) : null;
  // A door that does not exist does the same work as one that does.
  if (!row || !secrets) {
    verifyPush(UNKNOWN_DOOR_SECRET, body, signature, now);
    return refused();
  }
  if (!verifyPush(secrets.secret, body, signature, now)) return refused();
  const limit = rateLimitInfo("growth-listening-in", row.id, { max: PROVIDER_LIMITS.perMinute, windowMs: 60_000 });
  if (!limit.ok) return no(429, "At most 60 batches a minute.", { "retry-after": String(Math.max(1, limit.resetSeconds)) });
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return no(400, "The body is not JSON.");
  }
  const batch = readBatch(parsed);
  if ("error" in batch) return no(400, batch.error);
  // Counted in the database, so it holds however many app processes answer, and under the provider's lock, so two
  // batches at once cannot both take the last place.
  const queued = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`listening.door:${row.id}`}))`);
    const [recent] = await tx.select({ n: sql<number>`count(*)::int` }).from(jobOutbox).where(and(eq(jobOutbox.kind, "listening.intake"), sql`${jobOutbox.payload}->>'source' = ${row.id}`, sql`${jobOutbox.createdAt} > ${new Date(now.getTime() - 60_000).toISOString()}::timestamptz`));
    if ((recent?.n ?? 0) >= PROVIDER_LIMITS.perMinute) return "full" as const;
    return enqueueJob(tx, "listening.intake", { source: row.id, batch: { batch_id: batch.batchId, mentions: batch.mentions } }, { idempotencyKey: intakeKey(row.id, batch.batchId) });
  });
  if (queued === "full") return no(429, "At most 60 batches a minute.", { "retry-after": "60" });
  // Said, so a provider knows nothing more was stored.
  if (!queued) return { status: 202, body: { accepted: 0, duplicate: true, batch_id: batch.batchId } };
  return { status: 202, body: { accepted: batch.mentions.length, batch_id: batch.batchId } };
}

/** A removed provider's batch is dropped. */
export async function runIntake(db: Db, payload: Record<string, unknown>, now: Date = new Date()): Promise<number> {
  const source = String(payload.source ?? "");
  const [row] = await db.select().from(listeningSources).where(eq(listeningSources.id, source));
  if (!row || row.kind !== "push" || !row.credentialBox || (row.config as ProviderConfig).removed_at) return 0;
  const raw = (payload.batch ?? {}) as { mentions?: Array<Omit<PushedMention, "publishedAt"> & { publishedAt: string }> };
  const items = ((row.config as ProviderConfig).watch_item_ids ?? []).length
    ? (row.config as ProviderConfig).watch_item_ids!
    : (await db.select({ id: watchItems.id }).from(watchItems).where(eq(watchItems.state, "on"))).map((w) => w.id);
  const slug = row.id.slice(PROVIDER_PREFIX.length);
  const candidates = (raw.mentions ?? []).map((m) => candidateOfPushed({ ...m, publishedAt: new Date(m.publishedAt) }, slug, row.label, items, row.keepHours));
  const done = await storeHeard(db, row.id, candidates, now);
  await db.update(listeningSources).set({ lastReadAt: now, lastFound: done.stored.length }).where(eq(listeningSources.id, row.id));
  // Stored: the job keeps which batch it was, never what it held, so nothing outlives the keeping rules or a Forget in
  // the queue. The batch id still dedups a resend.
  const batchId = String((payload.batch as { batch_id?: unknown } | undefined)?.batch_id ?? "");
  if (batchId) await db.update(jobOutbox).set({ payload: { source: row.id, batch: { batch_id: batchId } } }).where(eq(jobOutbox.idempotencyKey, intakeKey(row.id, batchId)));
  return done.stored.length;
}

const intakeKey = (source: string, batchId: string) => `listening.intake:${source}:${batchId}`;

type QueuedBatch = { source?: string; batch?: { batch_id?: string; mentions?: Array<{ author?: { key?: string | null } | null }> } };

/**
 * A batch never stored keeps nothing past its provider's keeping hours, or past the workspace's keeping period: what
 * it held is dropped, which batch it was stays.
 */
export async function sweepIntakeBatches(db: Db, now: Date = new Date()): Promise<number> {
  const settings = await getListeningSettings(db);
  const providers = await db.select({ id: listeningSources.id, keepHours: listeningSources.keepHours }).from(listeningSources).where(eq(listeningSources.kind, "push"));
  let n = 0;
  for (const p of providers) {
    const hours = p.keepHours ?? keepingDays(settings.keepDays) * 24;
    const cut = await db.execute(sql`
      UPDATE job_outbox SET payload = jsonb_build_object('source', payload->'source', 'batch', jsonb_build_object('batch_id', payload->'batch'->'batch_id'))
       WHERE kind = 'listening.intake' AND status <> 'running' AND payload->>'source' = ${p.id} AND payload->'batch' ? 'mentions'
         AND created_at < ${new Date(now.getTime() - hours * 3_600_000).toISOString()}::timestamptz
      RETURNING id`);
    n += cut.length;
  }
  return n;
}

/**
 * Their mentions in the queue go, in the caller's transaction. `authorKey` is the stored key
 * (`provider:<slug>:<key>`).
 */
export async function forgetInQueue(tx: DbOrTx, source: string, authorKey: string): Promise<void> {
  if (!source.startsWith(PROVIDER_PREFIX) || !authorKey.startsWith(`${source}:`)) return;
  const raw = authorKey.slice(source.length + 1);
  const jobs = await tx.select({ id: jobOutbox.id, payload: jobOutbox.payload }).from(jobOutbox).where(and(eq(jobOutbox.kind, "listening.intake"), sql`${jobOutbox.payload}->>'source' = ${source}`, sql`${jobOutbox.payload}->'batch' ? 'mentions'`));
  for (const j of jobs) {
    const p = j.payload as QueuedBatch;
    const mentionsIn = p.batch?.mentions ?? [];
    const left = mentionsIn.filter((m) => m.author?.key !== raw);
    if (left.length !== mentionsIn.length) await tx.update(jobOutbox).set({ payload: { ...p, batch: { ...p.batch, mentions: left } } }).where(eq(jobOutbox.id, j.id));
  }
}
