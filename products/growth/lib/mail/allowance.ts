import { and, eq, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { figure } from "@/lib/audience/words";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { instanceSettings, mailDailyCounts, sendingDomainDays, sendingDomains } from "@/lib/db/schema";
import { sendingLimits } from "@/lib/campaigns/limits";
import { CONFIRMATION_LIMIT, DAILY_LIMIT, MAIL_REFUSE, messages, rampStateWords } from "./words";
import { domainCapFor, domainRampWeeks, futureDomainCaps, rampPlan, type RampDay } from "./ramp";
import { rampDaysOf } from "./ramp-days";
import { HEAD } from "@/lib/brand/head";

/**
 * The daily limits: how many messages may be handed to the mail service in one UTC day. Campaigns and test sends take
 * from the daily limit; sign-up confirmations take from an allowance of their own, so a flood of sign-ups can never
 * use up a campaign's day. The day's row is locked and the limit read under that lock, so no take passes it however
 * many senders take at once.
 * A campaign's message and a test send also take from their sending domain's own day: a new domain's slow start
 * (`./ramp.ts`) caps it, and the smaller of the two decides. A domain with the slow start off still gets its day row,
 * with no cap.
 * The lock order is always the workspace's day row, then the domain's, then the domain itself, so two senders never
 * deadlock.
 */

/** The UTC day of an instant, `YYYY-MM-DD`. */
export const utcDay = (at: Date): string => at.toISOString().slice(0, 10);

export function nextUtcDay(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1));
}

export interface Allowance {
  day: string;
  limit: number;
  used: number;
  /** Never below zero, even after a manager lowers the limit under today's count. */
  left: number;
  resetsAt: Date;
}

type Kind = "campaigns" | "confirmations";
const COLUMN = { campaigns: mailDailyCounts.sent, confirmations: mailDailyCounts.confirmations } as const;

async function limitOf(dbx: DbOrTx, kind: Kind = "campaigns"): Promise<number> {
  const [row] = await dbx
    .select({ limit: kind === "campaigns" ? instanceSettings.mailDailyLimit : instanceSettings.confirmationDailyLimit })
    .from(instanceSettings)
    .where(eq(instanceSettings.id, "default"))
    .limit(1);
  return row?.limit ?? (kind === "campaigns" ? DAILY_LIMIT.default : CONFIRMATION_LIMIT.default);
}

/** Read only. */
export async function dailyAllowance(dbx: DbOrTx, now: Date = new Date(), kind: Kind = "campaigns"): Promise<Allowance> {
  const day = utcDay(now);
  const [limit, [row]] = await Promise.all([limitOf(dbx, kind), dbx.select({ used: COLUMN[kind] }).from(mailDailyCounts).where(eq(mailDailyCounts.day, day)).limit(1)]);
  const used = row?.used ?? 0;
  return { day, limit, used, left: Math.max(0, limit - used), resetsAt: nextUtcDay(now) };
}

/** Null cap with the slow start off. */
export interface DomainTaken {
  id: string;
  cap: number | null;
  sent: number;
  /** Null with no cap of its own. */
  left: number | null;
}

export interface Taken extends Allowance {
  granted: number;
  /** When the rest may go (the next UTC day), or null when all were granted. */
  restAt: Date | null;
  /** Null when all were granted. */
  limitedBy: "workspace" | "domain" | null;
  domain: DomainTaken | null;
}

/**
 * Make the domain's row for `day` if it has none, with its cap fixed now (null when the slow start is off). A row
 * already made keeps its cap: a cap never rises during its day. False for a domain that does not exist.
 */
export async function makeDomainDay(tx: DbOrTx, domainId: string, day: string): Promise<boolean> {
  const [had] = await tx.select({ day: sendingDomainDays.day }).from(sendingDomainDays).where(and(eq(sendingDomainDays.domainId, domainId), eq(sendingDomainDays.day, day))).limit(1);
  if (had) return true;
  const [d] = await tx.select({ rampOff: sendingDomains.rampOff, startedOn: sendingDomains.rampStartedOn }).from(sendingDomains).where(eq(sendingDomains.id, domainId)).limit(1);
  if (!d) return false;
  const days = d.startedOn && !d.rampOff ? await rampDaysOf(tx, domainId, d.startedOn, day, await sendingLimits(tx)) : [];
  const cap = domainCapFor({ rampOff: d.rampOff, startedOn: d.startedOn }, day, days, await limitOf(tx));
  await tx.insert(sendingDomainDays).values({ domainId, day, cap, sent: 0 }).onConflictDoNothing();
  return true;
}

/**
 * Take `n` from today's allowance: as many as are left, at most `n`, counted at once. A caller sends exactly
 * `granted` messages. Inside a caller's own transaction it is a savepoint of it, so what is taken and what is claimed
 * commit together. With `domainId` (campaigns only), the domain's day is taken from too, and its slow start begins on
 * its first granted take.
 */
export async function takeFromDailyAllowance(db: DbOrTx, n: number, now: Date = new Date(), kind: Kind = "campaigns", domainId?: string | null): Promise<Taken> {
  const want = Math.max(0, Math.floor(n));
  const day = utcDay(now);
  const column = COLUMN[kind];
  return db.transaction(async (tx) => {
    await tx.insert(mailDailyCounts).values({ day, sent: 0 }).onConflictDoNothing();
    // The row lock orders every taker on this day; the limit is read after it, so it is the one in force now.
    const [row] = await tx.select({ used: column }).from(mailDailyCounts).where(eq(mailDailyCounts.day, day)).for("update");
    const limit = await limitOf(tx, kind);
    const workspaceLeft = Math.max(0, limit - row!.used);
    // Then the domain's row, always after the workspace's: the same order for every taker.
    let domain: DomainTaken | null = null;
    if (domainId && kind === "campaigns" && (await makeDomainDay(tx, domainId, day))) {
      const [d] = await tx.select({ cap: sendingDomainDays.cap, sent: sendingDomainDays.sent }).from(sendingDomainDays).where(and(eq(sendingDomainDays.domainId, domainId), eq(sendingDomainDays.day, day))).for("update");
      domain = { id: domainId, cap: d!.cap, sent: d!.sent, left: d!.cap === null ? null : Math.max(0, d!.cap - d!.sent) };
    }
    const domainLeft = domain?.left ?? null;
    const granted = Math.min(want, workspaceLeft, domainLeft ?? Number.POSITIVE_INFINITY);
    const used = row!.used + granted;
    if (granted > 0) await tx.update(mailDailyCounts).set(kind === "campaigns" ? { sent: sql`${column} + ${granted}` } : { confirmations: sql`${column} + ${granted}` }).where(eq(mailDailyCounts.day, day));
    if (domain) {
      if (granted > 0) {
        await tx.update(sendingDomainDays).set({ sent: sql`${sendingDomainDays.sent} + ${granted}` }).where(and(eq(sendingDomainDays.domainId, domain.id), eq(sendingDomainDays.day, day)));
        // The slow start counts its weeks from the first day the domain sent with it on.
        if (domain.cap !== null) await tx.update(sendingDomains).set({ rampStartedOn: day }).where(and(eq(sendingDomains.id, domain.id), isNull(sendingDomains.rampStartedOn), eq(sendingDomains.rampOff, false)));
      }
      domain = { ...domain, sent: domain.sent + granted, left: domain.left === null ? null : domain.left - granted };
    }
    const resetsAt = nextUtcDay(now);
    const short = granted < want;
    // The tighter of the two held the rest (the domain's when both ran out together). A cap that is the workspace's own
    // limit (the slow start at or above it) is the workspace's limit binding, never the slow start's.
    const limitedBy = !short ? null : domainLeft !== null && domainLeft <= workspaceLeft && domain!.cap! < limit ? "domain" : "workspace";
    return { day, limit, used, left: Math.max(0, limit - used), resetsAt, granted, restAt: short ? resetsAt : null, limitedBy, domain };
  });
}

/**
 * Give `n` back to the campaigns' allowance of the day `now` falls in (and to the domain's): messages taken and then
 * not handed over, so they are counted on the day they do go. Never below zero.
 */
export async function giveBackToDailyAllowance(db: DbOrTx, n: number, now: Date = new Date(), domainId?: string | null): Promise<void> {
  if (n <= 0) return;
  const day = utcDay(now);
  await db.update(mailDailyCounts).set({ sent: sql`greatest(${mailDailyCounts.sent} - ${Math.floor(n)}, 0)` }).where(eq(mailDailyCounts.day, day));
  if (domainId) {
    await db.update(sendingDomainDays).set({ sent: sql`greatest(${sendingDomainDays.sent} - ${Math.floor(n)}, 0)` }).where(and(eq(sendingDomainDays.domainId, domainId), eq(sendingDomainDays.day, day)));
  }
}

export interface DomainAllowance {
  domainId: string;
  domain: string;
  day: string;
  rampOn: boolean;
  /** The first day it sent with the slow start on, or null. */
  startedOn: string | null;
  /** 1 the first, counting only healthy weeks. */
  week: number;
  /** Null with the slow start off. */
  cap: number | null;
  sent: number;
  left: number | null;
  /** The cap a week from today if this week goes well, or null with the slow start off. */
  nextWeekCap: number | null;
  workspaceLimit: number;
  badDays: string[];
  words: string;
}

/** Today's figures for a domain, read only (no row is made): the Arrival page, the tools and the release note. Null for a domain that does not exist. */
export async function domainAllowance(dbx: DbOrTx, domainId: string, now: Date = new Date()): Promise<DomainAllowance | null> {
  return (await readDomainAllowance(dbx, domainId, now))?.allowance ?? null;
}

async function readDomainAllowance(dbx: DbOrTx, domainId: string, now: Date): Promise<{ allowance: DomainAllowance; days: RampDay[] } | null> {
  const day = utcDay(now);
  const [d] = await dbx.select({ domain: sendingDomains.domain, rampOff: sendingDomains.rampOff, startedOn: sendingDomains.rampStartedOn }).from(sendingDomains).where(eq(sendingDomains.id, domainId)).limit(1);
  if (!d) return null;
  const workspaceLimit = await limitOf(dbx);
  const days = d.startedOn && !d.rampOff ? await rampDaysOf(dbx, domainId, d.startedOn, day, await sendingLimits(dbx)) : [];
  const [row] = await dbx.select({ cap: sendingDomainDays.cap, sent: sendingDomainDays.sent }).from(sendingDomainDays).where(and(eq(sendingDomainDays.domainId, domainId), eq(sendingDomainDays.day, day))).limit(1);
  const rampOn = !d.rampOff;
  const cap = row ? row.cap : domainCapFor({ rampOff: d.rampOff, startedOn: d.startedOn }, day, days, workspaceLimit);
  const sent = row?.sent ?? 0;
  // A week from today, if this week goes well: this week counts as one it sent in (the cap is read for a send).
  const nextWeekCap = rampOn ? futureDomainCaps({ rampOff: false, startedOn: d.startedOn }, day, days, workspaceLimit, 7)[6]! : null;
  const week = domainRampWeeks(d.startedOn, day, days) + 1;
  const allowance: DomainAllowance = {
    domainId,
    domain: d.domain,
    day,
    rampOn,
    startedOn: d.startedOn,
    week,
    cap,
    sent,
    left: cap === null ? null : Math.max(0, cap - sent),
    nextWeekCap,
    workspaceLimit,
    badDays: days.filter((x) => x.bad).map((x) => x.day),
    words: rampStateWords({ rampOn, cap, workspaceLimit, week, nextWeekCap }),
  };
  return { allowance, days };
}

/**
 * How a send of `n` from this domain would spread over the days while its slow start holds it below the workspace's
 * limit, if every week goes well. Null when the slow start does not hold it or it all goes today.
 */
export async function domainSpread(dbx: DbOrTx, domainId: string, n: number, workspace: Pick<Allowance, "left" | "limit">, now: Date = new Date()): Promise<{ domain: string; days: number[] } | null> {
  const read = await readDomainAllowance(dbx, domainId, now);
  if (!read) return null;
  const a = read.allowance;
  if (a.cap === null || a.cap >= a.workspaceLimit || a.left === null) return null;
  const todayLeft = Math.min(workspace.left, a.left);
  if (n <= todayLeft) return null;
  // Today's week counts as one it sent in only when something goes today, or went from it earlier today.
  const sendsToday = todayLeft > 0 || a.sent > 0;
  const days = rampPlan(n, todayLeft, futureDomainCaps({ rampOff: false, startedOn: a.startedOn }, a.day, read.days, workspace.limit, 28, sendsToday));
  return days.length > 1 ? { domain: a.domain, days } : null;
}

/** Never from the campaigns'. */
export const takeFromConfirmationAllowance = (db: DbOrTx, n: number, now: Date = new Date()): Promise<Taken> => takeFromDailyAllowance(db, n, now, "confirmations");

export const limitReached = (a: Pick<Allowance, "limit">): string =>
  `Today's limit of ${messages(a.limit)} is used up. More can go from midnight UTC, or a person who can manage ${HEAD.name} can raise the limit on Settings, Sending.`;

const wholeNumber = (raw: unknown): unknown => (typeof raw === "string" && raw.trim() !== "" ? Number(raw.replace(/[\s,]/g, "")) : raw);

/** Both are checked before either is written. It applies to the next send. */
export async function setDailyLimit(
  db: Db,
  by: User,
  raw: unknown,
  rawConfirmations?: unknown,
): Promise<Refused | { limit: number; confirmations: number; changed: boolean }> {
  if (!canManage(by)) return { error: MAIL_REFUSE.limit };
  const limit = wholeNumber(raw);
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < DAILY_LIMIT.min || limit > DAILY_LIMIT.max) {
    return { error: `The daily limit is a whole number from ${DAILY_LIMIT.min} to ${figure(DAILY_LIMIT.max)}.` };
  }
  const confirmations = rawConfirmations === undefined || rawConfirmations === null || rawConfirmations === "" ? undefined : wholeNumber(rawConfirmations);
  if (confirmations !== undefined && (typeof confirmations !== "number" || !Number.isInteger(confirmations) || confirmations < CONFIRMATION_LIMIT.min || confirmations > CONFIRMATION_LIMIT.max)) {
    return { error: `The sign-up confirmations' limit is a whole number from ${CONFIRMATION_LIMIT.min} to ${figure(CONFIRMATION_LIMIT.max)}.` };
  }
  return db.transaction(async (tx) => {
    const [was, wasConfirmations] = [await limitOf(tx), await limitOf(tx, "confirmations")];
    const nextConfirmations = (confirmations as number | undefined) ?? wasConfirmations;
    if (was === limit && wasConfirmations === nextConfirmations) return { limit, confirmations: nextConfirmations, changed: false };
    await tx.update(instanceSettings).set({ mailDailyLimit: limit, confirmationDailyLimit: nextConfirmations, updatedAt: new Date() }).where(eq(instanceSettings.id, "default"));
    if (was !== limit) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "mail.daily_limit_changed", targetType: "settings", meta: { limit, was } });
    if (wasConfirmations !== nextConfirmations) {
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "mail.confirmation_limit_changed", targetType: "settings", meta: { limit: nextConfirmations, was: wasConfirmations } });
    }
    return { limit, confirmations: nextConfirmations, changed: true };
  });
}
