import { archiveOnFinish } from "@/lib/emails/archive";
import { and, eq, sql } from "drizzle-orm";
import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import { MAILABILITY_JOINS, WHY_NOT_MAILABLE } from "@/lib/audience/consent";
import { isEmail } from "@/lib/audience/email";
import { writeAudit } from "@/lib/audit/write";
import { env } from "@/lib/config/env";
import type { Db, Tx } from "@/lib/db/client";
import { campaignRecipients, campaigns, SUITE_SERVICE_ID, topics, type PauseReason, type SkipReason, type SuppressionReason, type Variant } from "@/lib/db/schema";
import { emitGrowthEvent } from "@/lib/outgoing-events/emit";
import { mailConfigured, mailIdentity, mailService, suiteSend, type GrowthMail, type SendResult } from "@/lib/email/transport";
import { routesInUse, type Route } from "@/lib/delivery/routes";
import { enqueueJob } from "@/lib/jobs/service";
import { giveBackToDailyAllowance, takeFromDailyAllowance } from "@/lib/mail/allowance";
import { UNCHECKED_RECIPIENTS } from "@/lib/mail/words";
import { getCampaign, senderDomainStatus, type CampaignRow } from "./campaigns";
import { classify } from "./classify";
import { countsOf, refreshCounts } from "./counts";
import { messageFor, type ContactValues } from "./freeze";
import { riding } from "./riding";
import { pauseCampaign, evaluateSelfPause } from "./pausing";
import { stopsJourney, whyStopped } from "@/lib/journeys/domains";
import { processPace, type Pace } from "./pace";
import { sendingLimits } from "./limits";
import { atCap, frequencyCap, lockForCap } from "./cap";
import { tellPerson } from "./notify";
import { decideTest, testRowsLeft, testSent } from "./subject-test";
import { versionOf } from "./versions";
import { HEAD } from "@/lib/brand/head";
import { OUTAGE_REST_MS, noteFailure, noteTaken, restService, serviceAnswersAgain } from "@/lib/delivery/failover";
import { honoursRetryKey } from "@/lib/delivery/identity";
import { pickRoute } from "@/lib/delivery/pick";
import { afterRefusedAtSend } from "@/lib/delivery/reports/refused";
import { cannotWordsFor } from "@/lib/delivery/words";

/**
 * What a recipient row says, and so what can never happen twice:
 * - `queued`: never handed over. Claimed with `FOR UPDATE SKIP LOCKED`; its share of the daily limit is taken once
 * (`allowance_taken`).
 * - `sending`, claimed: the claiming worker's attempt (its `attempts` number) while the lease runs. Nothing has gone
 * yet.
 * - `sending`, handed over: in one statement, just before the call, the row is found still this attempt's own and
 * marked (`first_attempt_at`, `first_provider`), its lease renewed. From then on Growth does not know the message has
 * not gone.
 * - `sent`: the mail service took it.
 * Every write a worker makes about a row it claimed is made only while the row is still its attempt's own.
 * `recordSent` alone is written whatever happened since: it is the truth.
 * The failure paths:
 * 1. The worker dies after the claim and before the call: nothing went, and the next batch takes the row as new.
 * 2. It dies after the provider took the message: the row is in doubt. Over Resend it is retried with the same key,
 * only within `RETRY_WINDOW_MS` and only to the service and account that may have taken it. With no key (SMTP) it is
 * never sent blind: it is failed ("may or may not have gone"); a delivery report puts it right.
 * 3. `stop`: nothing went; the row and the rest of the batch go back to `queued`, and the campaign pauses.
 * 4. `slow`: nothing went; the row waits the time asked, and the process's pace holds.
 * 5. `refused`: nothing went; the row is `failed`.
 * 6. `unknown`: the row stays `sending`, in doubt, and is tried again (as 2); after `MAX_ATTEMPTS` it is `failed`.
 * 7. The contact unsubscribed, was put on the do-not-mail list or was erased after the fan-out: checked in the claim
 * and once more just before the call, and `skipped`.
 * 8. Paused or cancelled while a batch ran: checked before each call; what was not handed over goes back to `queued`.
 * 9. The daily limit, or the sending domain's, is used up: the rest stays `queued` until the next UTC day
 * (`waiting_until`).
 * 10. The message cannot be written: found before the hand-over starts, so the row is `failed`, never in doubt, and
 * its share of the day is given back.
 * 11. The database fails while recording a send: written again (`RECORD_TRIES`), else the row is in doubt (2). Any
 * other database failure during a hand-over stops the batch taking rows; the hand-overs under way settle before the
 * job throws, so none goes on unwatched.
 * 12. The person is at the frequency cap (`./cap.ts`): checked for new rows only, after the mailability check and
 * before the daily limit is taken, with the batch's contacts locked in id order. A campaign's row is `skipped`
 * (`capped`): a newsletter never goes late. A journey's row waits in `queued`, and once held a whole window
 * (`capped_at`) is `skipped`. A row in doubt is never checked again.
 * A test's phases only narrow which queued rows a batch may claim.
 */

/** Well past one call: the Resend driver gives up on an answer after 15 seconds. */
export const ROW_LEASE_MS = 2 * 60_000;
/** How many times the record of a message the provider took is written before the row is left in doubt, waits doubling. */
export const RECORD_TRIES = 6;
const RECORD_FIRST_WAIT_MS = 500;
/** How long Resend keeps a retry key, less an hour: a row left in doubt longer is never sent blind again. */
export const RETRY_WINDOW_MS = 23 * 60 * 60_000;
export const MAX_ATTEMPTS = 5;
/**
 * One address the provider will not take is that address's; this many in a row, with nothing taken between, is the
 * provider refusing what Growth sends (a From or a Reply-To it will not carry), and the rest of the audience must not
 * be failed one by one.
 */
export const REFUSED_RUN = 10;
/** The uncertain row's words. */
export const IN_DOUBT = `The mail service may or may not have taken it, and ${HEAD.name} did not send it again so that nobody gets it twice.`;
export const unwritten = (err: unknown): string =>
  `This message could not be written, so it was not sent: ${String(err instanceof Error ? err.message : err).replace(/\s+/g, " ").trim().slice(0, 200)}`;

export const batchSizeFor = (ratePerSecond: number): number => Math.max(10, Math.min(500, Math.round(ratePerSecond * 4)));

/** How many hand-overs one batch keeps in flight at once: one over SMTP (one at a time per connection), up to 16 over an API. */
export const concurrencyFor = (kind: string, ratePerSecond: number): number => (kind === "smtp" ? 1 : Math.max(1, Math.min(16, Math.ceil(ratePerSecond / 2))));

export const SEND_RETRY: RetryPolicy = { baseMs: 15_000, capMs: 10 * 60_000 };
const backoffMs = (attempts: number): number => retryDelayMs(SEND_RETRY, attempts);

export interface SendDeps {
  now: () => Date;
  send: (msg: GrowthMail) => Promise<SendResult>;
  configured: () => boolean | Promise<boolean>;
  provider: () => string;
  /** A message in doubt is retried only under the service and account it went to. */
  identity: () => string;
  baseUrl: () => string;
  pace: Pace;
  /** The main, then the fallback. */
  routes: (db: Db, deps: SendDeps) => Promise<Route[]>;
}

export const defaultSendDeps = (): SendDeps => ({
  now: () => new Date(),
  send: suiteSend,
  configured: mailConfigured,
  provider: () => mailService().provider,
  identity: mailIdentity,
  baseUrl: () => env().BASE_URL,
  pace: processPace,
  routes: routesInUse,
});

interface Claimed extends ContactValues {
  retry: boolean;
  route: Route;
  /** The subject it goes with, in a test of two subjects; null for a campaign with one. */
  variant: Variant | null;
  conditionsMet: string[];
  attempts: number;
}

type SendPayload = { campaignId: string; chain: number };

export async function runSendBatch(db: Db, payload: SendPayload, jobId: string, deps: SendDeps = defaultSendDeps()): Promise<void> {
  const now = deps.now();
  let c = await getCampaign(db, payload.campaignId);
  if (!c || c.state !== "sending" || c.sendChain !== payload.chain || !c.frozen || !c.fanoutDone) return;

  if (!(await deps.configured())) return void (await pauseCampaign(db, c.id, { reason: "mail_off" }, now));
  const counts = countsOf(c.counts);
  // A lookup that could not be made never changes the domain's last answer. A journey's email keeps going for as long
  // as the journey is live, so it stops only when the domain failed two checks in a row, never passed, or is gone; a
  // campaign's to more than 100 people stops while it does not pass.
  if (c.journeyId !== null) {
    const domain = await senderDomainStatus(db, c.frozen.sender.domainId);
    if (!domain || stopsJourney(domain)) return void (await pauseCampaign(db, c.id, { reason: "domain", detail: domain ? whyStopped(domain) : c.frozen.sender.domain }, now));
  } else if (counts.total - counts.skipped > UNCHECKED_RECIPIENTS) {
    // Every version's sender: the first whose domain stops passing pauses it.
    const senders = [c.frozen.sender, ...(c.frozen.versions ?? []).map((v) => v.sender)].filter((s, i, all) => all.findIndex((x) => x.domainId === s.domainId) === i);
    for (const sender of senders) {
      const domain = await senderDomainStatus(db, sender.domainId);
      if (!domain || domain.removed || domain.status !== "passing") return void (await pauseCampaign(db, c.id, { reason: "domain", detail: sender.domain }, now));
    }
  }
  if (await evaluateSelfPause(db, c.id, now)) return;
  if (c.waitingUntil && c.waitingUntil.getTime() > now.getTime()) return next(db, c, jobId, c.waitingUntil);
  // A test between its halves and the rest: nothing goes until the winner is chosen.
  if (c.testPhase === "waiting") {
    const auto = c.frozen.subjectTest?.pick === "auto" && c.testDecideAt;
    if (!auto || c.testDecideAt!.getTime() > now.getTime()) return auto ? next(db, c, jobId, c.testDecideAt!) : undefined;
    const decided = await decideTest(db, c.id, now);
    if (!decided) return;
    c = decided;
  }

  // Picked once: the main, or while it cannot take mail the fallback, where the sender's domain may go. A row left in
  // doubt goes back only to the service it first went to.
  const routes = await deps.routes(db, deps);
  // The fallback carries the send only where every version's sender's domain may go.
  const domains = [c.frozen!.sender, ...(c.frozen!.versions ?? []).map((v) => v.sender)].filter((s, i, all) => all.findIndex((x) => x.domainId === s.domainId) === i);
  const picked = await pickRoute(db, routes, { domains, recipients: counts.total - counts.skipped, journey: c.journeyId !== null });
  const route = picked.route;
  if (!route) return void (await pauseCampaign(db, c.id, picked.why ? { reason: "provider", detail: picked.why } : { reason: "mail_off" }, now));
  const limits = await sendingLimits(db);
  // The pace is the lower of the instance's and the service's own most a second (Amazon's MaxSendRate).
  const rate = route.maxRate ? Math.min(limits.ratePerSecond, route.maxRate) : limits.ratePerSecond;
  deps.pace.setRate(rate);
  const rows = await claim(db, c, batchSizeFor(rate), now, route, routes, c.testPhase === "testing");
  if (rows.length) await handOver(db, c, rows, deps, concurrencyFor(route.kind, rate), picked.alternate, picked.alternateWhy);
  await afterBatch(db, c, jobId, deps);
}

/** In one transaction. While a test is sending its halves (`onlyTest`), only the test rows are claimed. */
async function claim(db: Db, c: CampaignRow, size: number, now: Date, route: Route, routes: Route[], onlyTest = false): Promise<Claimed[]> {
  const frozen = c.frozen!;
  return db.transaction(async (tx) => {
    const stale = (await tx.execute(sql`
      SELECT contact_id, attempts, first_attempt_at, first_provider FROM campaign_recipients
      WHERE campaign_id = ${c.id} AND state = 'sending' AND next_attempt_at <= ${now.toISOString()}
      ORDER BY contact_id LIMIT ${size} FOR UPDATE SKIP LOCKED`)) as unknown as Array<{ contact_id: string; attempts: number; first_attempt_at: string | null; first_provider: string | null }>;
    const retry: string[] = [];
    const retryRoute = new Map<string, Route>();
    // Claimed by a worker that died or was held up before its hand-over: nothing went, nothing is in doubt.
    const unsent: string[] = [];
    for (const r of stale) {
      if (r.first_attempt_at === null) {
        unsent.push(r.contact_id);
        continue;
      }
      const first = r.first_attempt_at ? new Date(r.first_attempt_at).getTime() : now.getTime();
      // Blind: no retry key (Amazon SES, Postmark, SMTP), the key forgotten (past the window), or its service out of use
      // or under another account, which never saw the key. Each fails as in doubt rather than risk a second copy.
      const own = routes.find((x) => r.first_provider === null || x.identity === r.first_provider);
      const blind = !own || !honoursRetryKey(own.identity) || now.getTime() - first > RETRY_WINDOW_MS || own.state === "refused" || own.state === "unreadable";
      // Its own service rests: the row waits for it there, never goes elsewhere.
      if (!blind && own.state === "resting" && r.attempts < MAX_ATTEMPTS) {
        await setRow(tx, c.id, r.contact_id, { nextAttemptAt: own.restingUntil && own.restingUntil.getTime() > now.getTime() ? own.restingUntil : new Date(now.getTime() + OUTAGE_REST_MS) });
        continue;
      }
      if (blind || r.attempts >= MAX_ATTEMPTS) {
        await setRow(tx, c.id, r.contact_id, { state: "failed", failure: blind ? IN_DOUBT : `The mail service did not answer after ${MAX_ATTEMPTS} tries. ${IN_DOUBT}`, nextAttemptAt: null });
      } else {
        retry.push(r.contact_id);
        retryRoute.set(r.contact_id, own);
      }
    }
    const fresh = (await tx.execute(sql`
      SELECT contact_id, allowance_taken, capped_at, variant FROM campaign_recipients
      WHERE campaign_id = ${c.id} AND state = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= ${now.toISOString()})${onlyTest ? sql` AND in_test` : sql``}
        AND (send_at IS NULL OR send_at <= ${now.toISOString()})
      ORDER BY contact_id LIMIT ${Math.max(0, size - retry.length - unsent.length)} FOR UPDATE SKIP LOCKED`)) as unknown as Array<{ contact_id: string; allowance_taken: boolean; capped_at: string | null; variant: Variant | null }>;
    const ids = [...retry, ...unsent, ...fresh.map((r) => r.contact_id)];
    if (ids.length === 0) return [];

    const state = await mailabilityNow(tx, frozen.topic.id, ids);
    const ok = new Set<string>();
    for (const id of ids) {
      const s = state.get(id);
      const why: SkipReason | null = !s ? "erased" : s.why ?? (isEmail(s.contact.email) ? null : "no_address");
      if (why) await setRow(tx, c.id, id, { state: "skipped", skipReason: why, suppression: why === "suppressed" ? s?.suppression ?? null : null, nextAttemptAt: null });
      else ok.add(id);
    }
    const cap = frozen.pastCap ? null : await frequencyCap(tx);
    if (cap) {
      const offered = fresh.filter((r) => ok.has(r.contact_id));
      const lockedIds = await lockForCap(tx, offered.map((r) => r.contact_id));
      // A contact another write holds stays queued, untouched, for the next batch.
      for (const r of offered) if (!lockedIds.has(r.contact_id)) ok.delete(r.contact_id);
      const candidates = offered.filter((r) => lockedIds.has(r.contact_id));
      const full = await atCap(tx, candidates.map((r) => r.contact_id), cap, now);
      const windowMs = cap.days * 86_400_000;
      for (const r of candidates) {
        const under = full.get(r.contact_id);
        if (!under) continue;
        ok.delete(r.contact_id);
        const firstHeld = r.capped_at ? new Date(r.capped_at) : now;
        const giveUp = new Date(firstHeld.getTime() + windowMs);
        if (c.journeyId === null || giveUp.getTime() <= now.getTime()) {
          await setRow(tx, c.id, r.contact_id, { state: "skipped", skipReason: "capped", cappedAt: firstHeld, nextAttemptAt: null });
        } else {
          await setRow(tx, c.id, r.contact_id, { cappedAt: firstHeld, nextAttemptAt: new Date(Math.min(under.getTime(), giveUp.getTime())) });
        }
      }
    }
    // The daily limit, from the workspace's day and the day of the domain its version is sent from: a take per domain in
    // the order of their ids, so two claims lock the same rows in the same order. What a take does not grant stays
    // queued.
    const owedByDomain = new Map<string, string[]>();
    for (const r of fresh) {
      if (!ok.has(r.contact_id) || r.allowance_taken) continue;
      const domainId = versionOf(frozen, r.variant).sender.domainId;
      owedByDomain.set(domainId, [...(owedByDomain.get(domainId) ?? []), r.contact_id]);
    }
    const kept = new Set<string>();
    const countedOn: Record<string, string> = {};
    let restAt: Date | null = null;
    for (const domainId of [...owedByDomain.keys()].sort()) {
      const owed = owedByDomain.get(domainId)!;
      const taken = await takeFromDailyAllowance(tx, owed.length, now, "campaigns", domainId);
      for (const id of owed.slice(0, taken.granted)) countedOn[id] = domainId;
      for (const id of owed.slice(taken.granted)) kept.add(id);
      restAt ??= taken.restAt;
    }
    if (owedByDomain.size) {
      if (restAt) await tx.update(campaigns).set({ waitingUntil: restAt }).where(eq(campaigns.id, c.id));
      else if (c.waitingUntil) await tx.update(campaigns).set({ waitingUntil: null }).where(eq(campaigns.id, c.id));
    }
    const going = ids.filter((id) => ok.has(id) && !kept.has(id));
    if (going.length === 0) return [];
    const marked = (await tx.execute(sql`
      UPDATE campaign_recipients r SET
        state = 'sending',
        attempts = r.attempts + 1,
        allowance_taken = true,
        allowance_domain_id = coalesce(${JSON.stringify(countedOn)}::jsonb ->> r.contact_id, r.allowance_domain_id),
        next_attempt_at = ${new Date(now.getTime() + ROW_LEASE_MS).toISOString()},
        email = c.email,
        updated_at = ${now.toISOString()}
      FROM contacts c
      WHERE r.campaign_id = ${c.id} AND r.contact_id IN ${going} AND c.id = r.contact_id
      RETURNING r.contact_id, r.attempts, r.variant, r.conditions_met`)) as unknown as Array<{ contact_id: string; attempts: number; variant: Variant | null; conditions_met: string[] | null }>;
    if (frozen.translations) {
      const byLanguage = new Map<string | null, string[]>();
      for (const m of marked) {
        const lang = riding(frozen, state.get(m.contact_id)!.contact);
        byLanguage.set(lang, [...(byLanguage.get(lang) ?? []), m.contact_id]);
      }
      for (const [lang, who] of byLanguage) await tx.execute(sql`UPDATE campaign_recipients SET language = ${lang} WHERE campaign_id = ${c.id} AND contact_id IN ${who}`);
    }
    return marked
      .sort((a, b) => (a.contact_id < b.contact_id ? -1 : 1))
      .map((m) => ({ ...state.get(m.contact_id)!.contact, retry: retryRoute.has(m.contact_id), route: retryRoute.get(m.contact_id) ?? route, attempts: m.attempts, variant: m.variant, conditionsMet: m.conditions_met ?? [] }));
  });
}

interface Now {
  contact: ContactValues;
  why: SkipReason | null;
  suppression: SuppressionReason | null;
}

async function mailabilityNow(tx: Tx, topicId: string, ids: readonly string[]): Promise<Map<string, Now>> {
  const rows = (await tx.execute(sql`
    SELECT c.id, c.email, c.first_name, c.last_name, c.company, c.attributes, c.language, ${WHY_NOT_MAILABLE} AS why, sup.reason AS suppression
    FROM contacts c ${MAILABILITY_JOINS(topicId)}
    WHERE c.id IN ${[...ids]}`)) as unknown as Array<{
    id: string;
    email: string;
    first_name: string | null;
    last_name: string | null;
    company: string | null;
    attributes: Record<string, string> | null;
    language: string | null;
    why: SkipReason | null;
    suppression: SuppressionReason | null;
  }>;
  return new Map(
    rows.map((r) => [
      r.id,
      { contact: { id: r.id, email: r.email, firstName: r.first_name, lastName: r.last_name, company: r.company, attributes: r.attributes ?? {}, language: r.language }, why: r.why, suppression: r.suppression },
    ]),
  );
}

/**
 * A hand-over that fails on the database stops the lanes taking rows; the batch throws only once every hand-over
 * under way has settled, so nothing goes on unwatched after the job has failed.
 */
async function handOver(db: Db, c: CampaignRow, rows: Claimed[], deps: SendDeps, width: number, alternate: Route | null = null, alternateWhy: string | null = null): Promise<void> {
  const frozen = c.frozen!;
  const baseUrl = deps.baseUrl();
  // "moved": the service rests and the rest of the batch goes back, to go through the fallback.
  let stopped: PauseReason | "gone" | "moved" | null = null;
  const failing = new Set(rows.filter((r) => r.route.failuresInRow > 0).map((r) => r.route.serviceId));
  const cleared = new Set<string>();
  let at = 0;
  let failed = null as { error: unknown } | null;
  let refusedRun: Claimed[] = [];
  const one = async (row: Claimed): Promise<void> => {
    if (stopped) return release(db, c.id, row);
    // Written before the hand-over starts: a message that cannot be written never reached the mail service, so its row
    // fails as unwritten, never as in doubt, and gives back its share of the day.
    let msg: GrowthMail;
    try {
      msg = messageFor(c.id, frozen, row, baseUrl, row.variant, row.conditionsMet);
    } catch (err) {
      // A retry was handed over before and may have gone: it stays what it was, in doubt, and is not tried again.
      if (row.retry) return setRow(db, c.id, row.id, { state: "failed", failure: IN_DOUBT, nextAttemptAt: null }, row.attempts);
      return backUnsent(db, c.id, row, { state: "failed", failure: unwritten(err), nextAttemptAt: null }, deps.now());
    }
    await deps.pace.take();
    const now = await beginHandOver(db, c.id, frozen.topic.id, row, row.route.identity, deps.now());
    if (now.campaign !== "sending") {
      stopped = "gone";
      return release(db, c.id, row);
    }
    if (now.why) {
      await setRow(db, c.id, row.id, { state: "skipped", skipReason: now.why, suppression: now.why === "suppressed" ? now.suppression : null, nextAttemptAt: null }, row.attempts);
      return;
    }
    // No longer this attempt's: this worker was held up past the row's lease and another took it (or a report moved
    // it). It is not this worker's to hand over, nor to write about.
    if (!now.mine) return;
    let result: SendResult;
    try {
      result = await row.route.send(msg);
    } catch (err) {
      const { verdict, detail, retryAfterMs, cause } = classify(err);
      const when = deps.now();
      const service = { id: row.route.serviceId, name: row.route.name };
      switch (verdict) {
        // A retry of a message left in doubt stays in doubt whatever this attempt says, so its window and its service
        // are judged by the next claim; only a first attempt goes back to the queue.
        case "stop": {
          // Proof nothing was taken: the row goes back either way. A refusal of the key, the quota or the setup rests the
          // service and, with a fallback that can take this send, the batch ends and the next goes through it; the
          // campaign never pauses for it. A refusal for reputation, or one nothing can move from, pauses as before.
          const moves = cause !== undefined && cause !== "reputation" && alternate !== null && alternate.serviceId !== row.route.serviceId;
          if (!stopped || stopped === "moved") stopped = moves ? "moved" : "provider";
          if (row.retry) await setRow(db, c.id, row.id, { state: "sending", nextAttemptAt: new Date(0) }, row.attempts);
          else await backUnsent(db, c.id, row, { state: "queued", nextAttemptAt: null, failure: null }, when);
          // A service rests only when the mail can move on (with nowhere to go, a resume tries it again at once); one its
          // provider stopped is marked so either way, and nothing moves from it.
          if (moves) await restService(db, { ...service, kind: serviceKind(row.route) }, cause!, detail, when, { campaignId: c.id, fallback: alternate!.name, fallbackId: alternate!.serviceId });
          else if (cause === "reputation") await restService(db, { ...service, kind: serviceKind(row.route) }, "reputation", detail, when, { campaignId: c.id });
          // A refusal that would have moved, with nowhere to move to, says why nothing moved.
          if (!moves) await pauseCampaign(db, c.id, { reason: "provider", detail: cause && cause !== "reputation" && alternateWhy ? `${cannotWordsFor(row.route.name, cause)} ("${detail}"), and ${alternateWhy}` : detail }, when);
          return;
        }
        case "slow":
          deps.pace.hold(retryAfterMs ?? 2000);
          if (row.retry) await setRow(db, c.id, row.id, { state: "sending", nextAttemptAt: new Date(when.getTime() + (retryAfterMs ?? 2000)) }, row.attempts);
          else await backUnsent(db, c.id, row, { state: "queued", nextAttemptAt: new Date(when.getTime() + (retryAfterMs ?? 2000)) }, when);
          return;
        case "refused":
          if (stopped) return release(db, c.id, row);
          await setRow(db, c.id, row.id, { state: "failed", failure: detail, nextAttemptAt: null }, row.attempts);
          // Postmark refusing an inactive recipient says the address will never take mail there: on the do-not-mail list it
          // goes.
          await afterRefusedAtSend(db, err, { address: row.email, campaignId: c.id, contactId: row.id, serviceId: row.route.serviceId, now: when });
          refusedRun.push(row);
          if (refusedRun.length >= REFUSED_RUN) {
            // Not these addresses: the provider refuses what is sent. The run waits for the resume, as a stop's row does.
            stopped = "provider";
            for (const r of refusedRun) await backUnsent(db, c.id, r, { state: "queued", nextAttemptAt: null, failure: null }, when, "failed");
            await pauseCampaign(db, c.id, { reason: "provider", detail: `it refused ${refusedRun.length} messages in a row: ${detail}` }, when);
          }
          return;
        case "not_sent":
          if (row.attempts >= MAX_ATTEMPTS) await setRow(db, c.id, row.id, { state: "failed", failure: `The mail service could not be reached after ${MAX_ATTEMPTS} tries: ${detail}`, nextAttemptAt: null }, row.attempts);
          else if (row.retry) await setRow(db, c.id, row.id, { state: "sending", nextAttemptAt: new Date(when.getTime() + backoffMs(row.attempts)) }, row.attempts);
          // Never taken: with the service resting it may go through the fallback at once, else after its wait.
          else await backUnsent(db, c.id, row, { state: "queued", nextAttemptAt: stopped === "moved" ? null : new Date(when.getTime() + backoffMs(row.attempts)) }, when);
          await outage(row, "not_sent", detail, when);
          return;
        case "unknown":
          // Left in doubt, under its lease: a later batch retries it with the same key, or fails it (`claim`).
          await setRow(db, c.id, row.id, { state: "sending", failure: detail, nextAttemptAt: new Date(when.getTime() + backoffMs(row.attempts)) }, row.attempts);
          await outage(row, "unknown", detail, when);
          return;
      }
    }
    refusedRun = [];
    if (failing.delete(row.route.serviceId)) await noteTaken(db, row.route.serviceId);
    // A service marked stopped by its provider took a message: it takes mail again (a person resumed and it answered).
    if (row.route.state === "refused" && !cleared.has(row.route.serviceId)) {
      cleared.add(row.route.serviceId);
      await serviceAnswersAgain(db, row.route.serviceId);
    }
    await recordSentSurely(db, c.id, row.id, result.messageId ?? null, deps.now());
  };
  /**
   * A run of calls that never reached the service, or got no answer, rests it. With a fallback the rest of the batch
   * goes back for it; else each row waits its own time.
   */
  const outage = async (row: Claimed, verdict: "not_sent" | "unknown", detail: string, when: Date) => {
    failing.add(row.route.serviceId);
    // With nowhere to move, the rows wait their own time on the same service: counted, never rested.
    const moves = alternate !== null && alternate.serviceId !== row.route.serviceId;
    const rested = await noteFailure(db, { id: row.route.serviceId, name: row.route.name, kind: serviceKind(row.route) }, verdict, detail, when, { campaignId: c.id, fallback: moves ? alternate!.name : null, fallbackId: moves ? alternate!.serviceId : null, rest: moves });
    if (rested && moves && !stopped) stopped = "moved";
  };
  const lanes = Array.from({ length: Math.min(width, rows.length) }, async () => {
    while (at < rows.length && !failed) {
      const row = rows[at++]!;
      try {
        await one(row);
      } catch (error) {
        failed ??= { error };
      }
    }
  });
  await Promise.all(lanes);
  if (failed) throw failed.error;
}

/** `mine` says whether the row was still this attempt's own and was marked: only then may the mail service be called. */
async function beginHandOver(
  db: Db,
  campaignId: string,
  topicId: string,
  row: Claimed,
  identity: string,
  now: Date,
): Promise<{ campaign: string | null; why: SkipReason | null; suppression: SuppressionReason | null; mine: boolean }> {
  const [r] = (await db.execute(sql`
    WITH now_state AS (
      SELECT cp.state AS campaign, CASE WHEN c.id IS NULL THEN 'erased' ELSE (${WHY_NOT_MAILABLE}) END AS why, sup.reason AS suppression
      FROM campaigns cp
      LEFT JOIN contacts c ON c.id = ${row.id}
      LEFT JOIN topics t ON t.id = ${topicId}
      LEFT JOIN subscriptions s ON s.contact_id = c.id AND s.topic_id = t.id
      LEFT JOIN suppressions sup ON sup.normalized_email = c.normalized_email AND sup.removed_at IS NULL
      WHERE cp.id = ${campaignId}
    ), handed AS (
      UPDATE campaign_recipients r SET
        first_attempt_at = coalesce(r.first_attempt_at, ${now.toISOString()}),
        first_provider = coalesce(r.first_provider, ${identity}),
        next_attempt_at = ${new Date(now.getTime() + ROW_LEASE_MS).toISOString()},
        updated_at = ${now.toISOString()}
      FROM now_state n
      WHERE r.campaign_id = ${campaignId} AND r.contact_id = ${row.id} AND r.state = 'sending' AND r.attempts = ${row.attempts}
        AND n.campaign = 'sending' AND n.why IS NULL
      RETURNING r.contact_id
    )
    SELECT n.campaign, n.why, n.suppression, EXISTS (SELECT 1 FROM handed) AS mine FROM now_state n`)) as unknown as Array<{
    campaign: string;
    why: SkipReason | null;
    suppression: SuppressionReason | null;
    mine: boolean;
  }>;
  return { campaign: r?.campaign ?? null, why: r?.why ?? null, suppression: r?.suppression ?? null, mine: r?.mine ?? false };
}

/**
 * Back to waiting, or closed as cancelled when the campaign was cancelled while the batch ran (a cancel skips only
 * what is queued at its moment). A retry stays in doubt. Only while the row is still this attempt's own.
 */
async function release(db: Db, campaignId: string, row: Claimed): Promise<void> {
  if (row.retry) return void (await setRow(db, campaignId, row.id, { state: "sending", nextAttemptAt: new Date(0) }, row.attempts));
  const [c] = await db.select({ state: campaigns.state }).from(campaigns).where(eq(campaigns.id, campaignId)).limit(1);
  const cancelled = c?.state === "cancelled";
  await backUnsent(db, campaignId, row, cancelled ? { state: "skipped", skipReason: "cancelled", nextAttemptAt: null } : { state: "queued", skipReason: null, nextAttemptAt: null }, new Date());
}

/**
 * A row (not a retry) that did not go, or was refused in a way that proves nothing was taken, goes back without its
 * share of today's limit (else it would go uncounted on the day it does go) and without the mark of a hand-over. Only
 * while the row is still this attempt's own (`state` is what it is now).
 */
async function backUnsent(
  db: Db,
  campaignId: string,
  row: Claimed,
  set: { state: "queued" | "skipped" | "failed"; skipReason?: "cancelled" | null; nextAttemptAt?: Date | null; failure?: string | null },
  now: Date,
  state: "sending" | "failed" = "sending",
): Promise<void> {
  await db.transaction(async (tx) => {
    const [was] = (await tx.execute(sql`
      SELECT allowance_taken, allowance_domain_id FROM campaign_recipients
      WHERE campaign_id = ${campaignId} AND contact_id = ${row.id} AND state = ${state} AND attempts = ${row.attempts} FOR UPDATE`)) as unknown as Array<{ allowance_taken: boolean; allowance_domain_id: string | null }>;
    if (!was) return;
    await tx
      .update(campaignRecipients)
      .set({ ...set, allowanceTaken: false, allowanceDomainId: null, firstAttemptAt: null, firstProvider: null, updatedAt: new Date() })
      .where(and(eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.contactId, row.id)));
    if (was.allowance_taken) await giveBackToDailyAllowance(tx, 1, now, was.allowance_domain_id);
  });
}

/** The worker knows the message went, so a database that fails here is asked again before the row is left in doubt. */
async function recordSentSurely(db: Db, campaignId: string, contactId: string, messageId: string | null, now: Date): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      return await recordSent(db, campaignId, contactId, messageId, now);
    } catch (err) {
      if (tries >= RECORD_TRIES) throw err;
      await new Promise((r) => setTimeout(r, RECORD_FIRST_WAIT_MS * 2 ** (tries - 1)));
    }
  }
}

/** The provider took it: `sent`, unless a report already said more (a report can arrive first). */
async function recordSent(db: Db, campaignId: string, contactId: string, messageId: string | null, now: Date): Promise<void> {
  await db.execute(sql`
    UPDATE campaign_recipients SET
      state = CASE WHEN state IN ('delivered', 'bounced', 'complained') THEN state ELSE 'sent' END,
      skip_reason = NULL, suppression = NULL, failure = NULL,
      provider_message_id = coalesce(${messageId}, provider_message_id),
      sent_at = coalesce(sent_at, ${now.toISOString()}),
      next_attempt_at = NULL,
      updated_at = ${now.toISOString()}
    WHERE campaign_id = ${campaignId} AND contact_id = ${contactId}`);
}

async function setRow(
  dbx: Db | Tx,
  campaignId: string,
  contactId: string,
  set: Partial<Pick<typeof campaignRecipients.$inferInsert, "state" | "skipReason" | "suppression" | "failure" | "nextAttemptAt" | "cappedAt">>,
  attempt?: number,
): Promise<void> {
  await dbx
    .update(campaignRecipients)
    .set({ ...set, updatedAt: new Date() })
    .where(
      and(
        eq(campaignRecipients.campaignId, campaignId),
        eq(campaignRecipients.contactId, contactId),
        ...(attempt === undefined ? [] : [eq(campaignRecipients.state, "sending"), eq(campaignRecipients.attempts, attempt)]),
      ),
    );
}

async function afterBatch(db: Db, c: CampaignRow, jobId: string, deps: SendDeps): Promise<void> {
  const counts = await refreshCounts(db, c.id);
  const now = deps.now();
  if (await evaluateSelfPause(db, c.id, now)) return;
  const fresh = await getCampaign(db, c.id);
  if (!fresh || fresh.state !== "sending" || fresh.sendChain !== c.sendChain) return;
  const testing = fresh.testPhase === "testing";
  if (testing && (await testRowsLeft(db, c.id)) === 0) return testSent(db, fresh, now);
  // A journey's email never finishes: with nothing left, it waits idle for the next person to reach it.
  if (counts.queued + counts.sending === 0) return fresh.journeyId === null ? finish(db, fresh, now) : undefined;
  // A queued row goes at the later of its held time and its send hour: greatest() reads past a null.
  const [due] = (await db.execute(sql`
    SELECT
      bool_or(state = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= ${now.toISOString()}) AND (send_at IS NULL OR send_at <= ${now.toISOString()})) AS queued_due,
      bool_or(state = 'sending' AND next_attempt_at <= ${now.toISOString()}) AS retry_due,
      min(CASE WHEN state = 'queued' THEN greatest(next_attempt_at, send_at) ELSE next_attempt_at END)
        FILTER (WHERE (CASE WHEN state = 'queued' THEN greatest(next_attempt_at, send_at) ELSE next_attempt_at END) > ${now.toISOString()}) AS soonest
    FROM campaign_recipients WHERE campaign_id = ${c.id} AND state IN ('queued', 'sending')${testing ? sql` AND in_test` : sql``}`)) as unknown as Array<{ queued_due: boolean | null; retry_due: boolean | null; soonest: string | null }>;
  const waiting = fresh.waitingUntil && fresh.waitingUntil.getTime() > now.getTime() ? fresh.waitingUntil : null;
  let runAt: Date = now;
  if (due?.retry_due) runAt = now;
  else if (due?.queued_due) runAt = waiting ?? now;
  else if (due?.soonest) {
    // Parked at a held row's time: none when one of this chain is already queued to run by then, which keeps it to one.
    // The key names the job that parks it: a key is used once for ever, so the parked job itself, run a moment early, can
    // park again. No sooner than a second after this job's own clock: a clock behind the database's would otherwise lease
    // the parked job again and again while the two disagree.
    const at = new Date(Math.max(new Date(due.soonest).getTime(), now.getTime() + 1000));
    const [queued] = (await db.execute(sql`
      SELECT 1 AS queued FROM job_outbox
      WHERE kind = 'campaign.send_batch' AND status = 'pending' AND payload ->> 'campaignId' = ${fresh.id}
        AND (payload ->> 'chain')::int = ${fresh.sendChain} AND run_at <= ${at.toISOString()}
      LIMIT 1`)) as unknown as Array<{ queued: number }>;
    if (queued) return;
    await enqueueJob(db, "campaign.send_batch", { campaignId: fresh.id, chain: fresh.sendChain }, { runAt: at, idempotencyKey: `campaign.send:${fresh.id}:${fresh.sendChain}:at:${at.toISOString()}:after:${jobId}` });
    return;
  } else runAt = new Date(now.getTime() + 15_000);
  await next(db, fresh, jobId, runAt);
}

const serviceKind = (r: Route): "suite" | "ses" | "postmark" | "smtp" => (r.serviceId === SUITE_SERVICE_ID ? "suite" : (r.kind as "ses" | "postmark" | "smtp"));

async function next(db: Db, c: CampaignRow, jobId: string, runAt: Date): Promise<void> {
  await enqueueJob(db, "campaign.send_batch", { campaignId: c.id, chain: c.sendChain }, { runAt, idempotencyKey: `campaign.send:${c.id}:${c.sendChain}:after:${jobId}` });
}

async function finish(db: Db, c: CampaignRow, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(campaigns)
      .set({ state: "sent", finishedAt: now, waitingUntil: null, updatedAt: now })
      .where(and(eq(campaigns.id, c.id), eq(campaigns.state, "sending"), eq(campaigns.sendChain, c.sendChain)))
      .returning();
    if (!row) return;
    const counts = await refreshCounts(tx, c.id);
    await writeAudit(tx, { actor: { type: "system" }, action: "campaign.sent", targetType: "campaign", targetId: c.id, meta: { count: counts.handed } });
    if (!row.journeyId) {
      const [topic] = row.topicId ? await tx.select({ name: topics.name }).from(topics).where(eq(topics.id, row.topicId)).limit(1) : [];
      await emitGrowthEvent(tx, "growth.campaign.sent", {
        ref: `cmp:${c.id}`,
        subject: { campaign_id: c.id, topic_id: row.topicId ?? null },
        data: { campaign_name: row.name, topic_name: topic?.name ?? null, handed: counts.handed },
        now,
      });
    }
    await archiveOnFinish(tx, row, counts);
    await tellPerson(tx, row.releasedBy, row, "campaign.sent");
  });
}
