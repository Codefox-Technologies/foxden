import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { findResendDomain, isSendOnlyKey } from "@codefox/shared/email/resend.ts";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import { env } from "@/lib/config/env";
import { getDb, type Db, type DbOrTx, type Tx } from "@/lib/db/client";
import { senders, sendingDomains, users, type DomainStatus } from "@/lib/db/schema";
import { mailService } from "@/lib/email/transport";
import { tell } from "@/lib/notifications/service";
import { newId } from "@/lib/ids";
import { practiceGuardOn } from "@/lib/practice-guard/guard";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { checkDomain, domainKey, nodeDns, type CheckDeps, type CheckProvider, type DomainCheck } from "./dns";
import { LIMITS, MAIL_REFUSE } from "./words";

/**
 * Sending domains, each with its last check. Adding and removing one is a manager's; anyone who can use Growth reads
 * them and checks one again. The worker checks every domain once a day, and one that stops passing tells everyone who
 * can manage Growth.
 */

export interface DomainRow {
  id: string;
  domain: string;
  dkimSelector: string | null;
  status: DomainStatus;
  checks: DomainCheck | null;
  checkedAt: Date | null;
  senders: number;
}

/** Tests stand in for both. */
let depsForTests: CheckDeps | null = null;
export function setDomainCheckDepsForTests(deps: CheckDeps | null): void {
  depsForTests = deps;
}

export const domainCheckDeps = (): CheckDeps => checkDeps();

function checkDeps(): CheckDeps {
  if (depsForTests) return depsForTests;
  // A practice install's process asks no provider: the records alone, read from the practice DNS, as the demo seed's
  // own stand-in reads them (so the worker's check and the seed's agree).
  if (practiceGuardOn()) return { dns: nodeDns(), provider: { kind: "smtp" } };
  const service = mailService();
  const apiKey = env().RESEND_API_KEY;
  const provider: CheckProvider =
    service.provider === "resend" && apiKey
      ? {
          kind: "resend",
          lookup: async (domain) => {
            try {
              return await findResendDomain(domain, { apiKey });
            } catch (err) {
              if (isSendOnlyKey(err)) return "send_only";
              throw err;
            }
          },
        }
      : service.provider === "smtp"
        ? { kind: "smtp" }
        : { kind: "none" };
  return { dns: nodeDns(), provider };
}

function cleanDomain(raw: unknown): string | Refused {
  const text = typeof raw === "string" ? raw : "";
  const domain = domainKey(text.replace(/^https?:\/\//i, "").replace(/\/.*$/, ""));
  if (!domain) return { error: "Name the domain your marketing mail comes from, such as news.example.com." };
  if (domain.includes("@")) return { error: "Name the domain only, such as news.example.com, not an address." };
  if (domain.length > LIMITS.domain || !/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) {
    return { error: `${domain} is not a domain name. Use one such as news.example.com.` };
  }
  return domain;
}

function cleanSelector(raw: unknown): string | null | Refused {
  const text = typeof raw === "string" ? raw.trim().toLowerCase().replace(/\._domainkey.*$/, "") : "";
  if (!text) return null;
  if (text.length > LIMITS.selector || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(text)) {
    return { error: "A DKIM selector is a short name such as s1 or mail2026: letters, digits and dashes." };
  }
  return text;
}

const NOT_FOUND = "No sending domain has that id: list_sending_domains, or Settings, Sending, names them.";

export async function listDomains(dbx: DbOrTx): Promise<DomainRow[]> {
  const rows = await dbx
    .select({
      id: sendingDomains.id,
      domain: sendingDomains.domain,
      dkimSelector: sendingDomains.dkimSelector,
      status: sendingDomains.status,
      checks: sendingDomains.checks,
      checkedAt: sendingDomains.checkedAt,
      // Written out with its own alias: inside a subquery, drizzle's unqualified column names would read the inner table.
      senders: sql<number>`(SELECT count(*)::int FROM senders s WHERE s.domain_id = sending_domains.id AND s.archived_at IS NULL)`,
    })
    .from(sendingDomains)
    .where(isNull(sendingDomains.removedAt))
    .orderBy(asc(sendingDomains.domain));
  return rows;
}

/** One live domain, or null. */
export async function domainOf(dbx: DbOrTx, id: string): Promise<DomainRow | null> {
  return (await listDomains(dbx)).find((d) => d.id === id) ?? null;
}

const LAST_RESULT: Record<DomainStatus, string> = { passing: "passing", failing: "failing", unchecked: "not checked yet" };
const couldNotCheck = (domain: string, last: DomainStatus) =>
  `${HEAD.name} could not read DNS for ${domain} just now, so it keeps its last result (${LAST_RESULT[last]}). Check again in a minute.`;

async function tellManagers(tx: Tx, domain: { id: string; domain: string }): Promise<void> {
  const managers = await tx.select({ id: users.id }).from(users).where(and(eq(users.role, "admin"), eq(users.kind, "person")));
  await tell(tx, managers.map((m) => m.id), "domain.failing", { id: domain.id, name: domain.domain, href: "/settings/sending" });
}

/**
 * `only`: one service's check alone, which writes `sending_domains` only when it is the main. A domain that stops
 * passing on the main tells the managers.
 */
async function runCheck(db: Db, id: string, by: Actor, deps: CheckDeps, now: Date = new Date(), opts: { spaced?: boolean; only?: string; batch?: boolean } = {}): Promise<Refused | DomainRow> {
  const [row] = await db.select().from(sendingDomains).where(and(eq(sendingDomains.id, id), isNull(sendingDomains.removedAt))).limit(1);
  if (!row) return { error: NOT_FOUND };
  const { checkOnServices } = await import("@/lib/delivery/domains");
  const main = await checkOnServices(db, row, deps, now, opts.only ?? null);
  if (!main) return (await domainOf(db, id))!;
  const { status, check } = main;
  // A lookup that could not be made is no answer: the domain keeps its last result, and every send that reads it
  // (a campaign's, a journey's) reads that. A person's own check says so.
  if (status === "could_not_check") return by.type === "user" ? { error: couldNotCheck(row.domain, row.status) } : (await domainOf(db, id))!;
  await db.transaction(async (tx) => {
    const [was] = await tx
      .select({ status: sendingDomains.status, passesInRow: sendingDomains.passesInRow, failsInRow: sendingDomains.failsInRow, checkedAt: sendingDomains.checkedAt })
      .from(sendingDomains)
      .where(eq(sendingDomains.id, id))
      .for("update")
      .limit(1);
    // Two journeys asking at once count once.
    if (opts.spaced && was?.checkedAt && now.getTime() - was.checkedAt.getTime() < AGAIN_MS) return;
    const passed = status === "passing";
    const counts = { passesInRow: passed ? (was?.passesInRow ?? 0) + 1 : 0, failsInRow: passed ? 0 : (was?.failsInRow ?? 0) + 1 };
    await tx
      .update(sendingDomains)
      .set({ status, checks: check, checkedAt: now, updatedAt: now, ...counts })
      .where(eq(sendingDomains.id, id));
    // In the same transaction.
    const { keepServiceCheck } = await import("@/lib/delivery/domains");
    await keepServiceCheck(tx, id, main.serviceId, { status, checks: check, checkedAt: now, ...counts });
    if (by.type === "user" && !opts.batch) await writeAudit(tx, { actor: by, action: "domain.checked", targetType: "sending_domain", targetId: id, meta: { status } });
    if (was?.status === "passing" && status === "failing") {
      await tellManagers(tx, row);
      await writeAudit(tx, { actor: { type: "system" }, action: "domain.failing", targetType: "sending_domain", targetId: id });
    }
  });
  return (await domainOf(db, id))!;
}

/** `dkim_selector` is for a mail server of the box's own; Resend's is known. */
export async function addDomain(
  db: Db,
  by: User,
  input: { domain: unknown; dkimSelector?: unknown },
  deps: CheckDeps = checkDeps(),
): Promise<Refused | DomainRow> {
  if (!canManage(by)) return { error: MAIL_REFUSE.domains };
  const domain = cleanDomain(input.domain);
  if (typeof domain !== "string") return domain;
  const selector = cleanSelector(input.dkimSelector);
  if (selector && typeof selector !== "string") return selector;
  const id = newId("dom");
  try {
    await db.transaction(async (tx) => {
      await tx.insert(sendingDomains).values({ id, domain, dkimSelector: selector as string | null, createdBy: by.id });
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "domain.added", targetType: "sending_domain", targetId: id });
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: `${domain} is one of your sending domains already.` };
    throw err;
  }
  return runCheck(db, id, { type: "system" }, deps);
}

/**
 * Check a domain again now: anyone who can use Growth may, since it only reads the world. A manager may name the DKIM
 * selector at the same time (an empty string clears it).
 */
export async function checkSendingDomain(
  db: Db,
  by: User,
  id: string,
  input: { dkimSelector?: unknown } = {},
  deps: CheckDeps = checkDeps(),
  batch = false,
): Promise<Refused | DomainRow> {
  if (input.dkimSelector !== undefined) {
    if (!canManage(by)) return { error: MAIL_REFUSE.domains };
    const selector = cleanSelector(input.dkimSelector);
    if (selector && typeof selector !== "string") return selector;
    const done = await db
      .update(sendingDomains)
      .set({ dkimSelector: selector as string | null, updatedAt: new Date() })
      .where(and(eq(sendingDomains.id, id), isNull(sendingDomains.removedAt)))
      .returning({ id: sendingDomains.id });
    if (done.length === 0) return { error: NOT_FOUND };
  }
  return runCheck(db, id, { type: "user", id: by.id }, deps, new Date(), { batch });
}

/**
 * Take a domain off the list, for a person who can manage Growth. Refused while a sender on it is live, so nothing
 * sends from it unseen. Taking off one already gone changes nothing.
 */
export async function removeDomain(db: Db, by: User, id: string): Promise<Refused | { id: string; domain: string; removed: boolean }> {
  if (!canManage(by)) return { error: MAIL_REFUSE.domains };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(sendingDomains).where(eq(sendingDomains.id, id)).for("update").limit(1);
    if (!row) return { error: NOT_FOUND };
    if (row.removedAt) return { id, domain: row.domain, removed: false };
    const [{ live }] = await tx
      .select({ live: sql<number>`count(*)::int` })
      .from(senders)
      .where(and(eq(senders.domainId, id), isNull(senders.archivedAt)));
    if (live > 0) return { error: `${row.domain} still has ${live === 1 ? "a sender" : `${live} senders`}. Archive ${live === 1 ? "it" : "them"} first, then remove the domain.` };
    await tx.update(sendingDomains).set({ removedAt: new Date(), updatedAt: new Date() }).where(eq(sendingDomains.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "domain.removed", targetType: "sending_domain", targetId: id });
    return { id, domain: row.domain, removed: true };
  });
}

export async function checkDomainOnService(db: Db, by: User, domainId: string, serviceId: string, input: { dkimSelector?: unknown } = {}, deps: CheckDeps = checkDeps()): Promise<Refused | DomainRow> {
  if (input.dkimSelector !== undefined) {
    if (!canManage(by)) return { error: MAIL_REFUSE.domains };
    const selector = cleanSelector(input.dkimSelector);
    if (selector && typeof selector !== "string") return selector;
    const { setServiceSelector } = await import("@/lib/delivery/domains");
    await setServiceSelector(db, domainId, serviceId, selector as string | null);
  }
  return runCheck(db, domainId, { type: "user", id: by.id }, deps, new Date(), { only: serviceId });
}

/** A domain a journey waits on is checked again at most this often (`checkDomainAgain`). */
export const AGAIN_MS = 15 * 60 * 1000;

/**
 * Check a domain again for a journey that waits on its next answer, when its last answer is at least a quarter of an
 * hour old. A lookup that could not be made leaves it as it was, for the journey's next check.
 */
export async function checkDomainAgain(db: Db, id: string, now: Date, deps: CheckDeps = checkDeps()): Promise<void> {
  const [row] = await db.select({ checkedAt: sendingDomains.checkedAt }).from(sendingDomains).where(and(eq(sendingDomains.id, id), isNull(sendingDomains.removedAt))).limit(1);
  if (!row || (row.checkedAt && now.getTime() - row.checkedAt.getTime() < AGAIN_MS)) return;
  await runCheck(db, id, { type: "system" }, deps, now, { spaced: true });
}

export const DAILY_MS = 24 * 60 * 60 * 1000;

/** The worker's daily check: every live domain, the next run queued first so the chain survives a fault. */
export async function runDailyDomainChecks(jobId: string, deps: CheckDeps = checkDeps(), db: Db = getDb()): Promise<void> {
  await enqueueNextRun(db, "domains.check_daily", jobId, new Date(Date.now() + DAILY_MS));
  for (const domain of await listDomains(db)) {
    try {
      await runCheck(db, domain.id, { type: "system" }, deps);
    } catch (err) {
      console.warn(`[domains] could not check ${domain.domain}:`, err instanceof Error ? err.message : err);
    }
  }
}

/** Once, however many workers start. */
export async function enqueueDomainChecksOnBoot(db: Db = getDb()): Promise<void> {
  await enqueueChainOnBoot(db, "domains.check_daily", `domains.check_daily:boot:${new Date().toISOString().slice(0, 16)}`);
}
