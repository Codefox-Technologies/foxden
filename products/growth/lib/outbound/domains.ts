import { and, asc, eq, isNull, lte, or, sql } from "drizzle-orm";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { pinnedGet, resolveOutboundAddresses } from "@codefox/shared/net/outbound.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { outreachDomains, outreachMailboxes, sendingDomains, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { practiceGuardOn } from "@/lib/practice-guard/guard";
import { checkDomain, checkMx, domainKey, organisationOf, type CheckDeps, type DmarcCheck, type RecordCheck } from "@/lib/mail/dns";
import { domainCheckDeps } from "@/lib/mail/domains";
import { tellManagers } from "@/lib/notifications/tell";
import { workspaceProfile } from "@/lib/settings/workspace";
import { DOMAIN_REFUSE } from "./mail-words";
import { pauseMailboxesFor } from "./mailboxes";

/**
 * A domain bought for cold mail: never the company's own, never one its newsletters or Admin's notices send from, and
 * never Microsoft's starter domain. Two checks in a row that answered and failed pause its mailboxes; a check that
 * could not be made changes nothing.
 */

/** Advice only, never part of passing. */
export interface WebAdvice {
  state: "pass" | "fail" | "unknown";
  sentence: string;
}

export interface OutreachDomainCheck {
  mx: RecordCheck;
  spf: RecordCheck;
  dkim: RecordCheck;
  dmarc: DmarcCheck;
  web: WebAdvice;
  selector: string | null;
  note: string | null;
}

/** Where the domain's web address leads (the first redirect's target), null when it does not redirect, or throws when it could not be asked. */
export type WebPort = (domain: string) => Promise<string | null>;

/** Google's, then Microsoft's two. */
export const KNOWN_SELECTORS = ["google", "selector1", "selector2"] as const;

export interface OutreachCheckDeps {
  dns: CheckDeps["dns"];
  web: WebPort;
}

/** The suite's outbound guard: public hosts only, https, a short read. */
const guardedWeb: WebPort = async (domain) => {
  const url = new URL(`https://${domain}/`);
  const [first] = await resolveOutboundAddresses(url.toString(), { subject: "outreach domain", refuseNonPublicHostnames: true, requireHttps: true });
  if (!first) return null;
  const res = await pinnedGet({ url, address: first.address, headers: { "user-agent": `${HEAD.name} domain check` }, timeoutMs: 4_000, timeoutLabel: "outreach domain web address", maxBytes: 2048 });
  return res.status >= 300 && res.status < 400 ? (res.headers.location ?? null) : null;
};

let depsForTests: OutreachCheckDeps | null = null;
/** Never a real lookup in a test. */
export function setOutreachCheckDepsForTests(deps: OutreachCheckDeps | null): void {
  depsForTests = deps;
}
// A practice install's process asks no web address.
const checkDeps = (): OutreachCheckDeps => depsForTests ?? { dns: domainCheckDeps().dns, web: practiceGuardOn() ? async () => null : guardedWeb };

export interface OutreachDomainView {
  id: string;
  domain: string;
  status: "unchecked" | "passing" | "failing";
  checks: OutreachDomainCheck | null;
  checkedAt: Date | null;
  failedRuns: number;
  dkimSelector: string | null;
  mailboxes: number;
}

const DOMAIN_FORM = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function cleanDomain(raw: unknown): string | Refused {
  const text = typeof raw === "string" ? raw : "";
  const domain = domainKey(text.replace(/^https?:\/\//i, "").replace(/\/.*$/, ""));
  if (!domain) return { error: DOMAIN_REFUSE.empty };
  if (domain.includes("@")) return { error: DOMAIN_REFUSE.address };
  if (!DOMAIN_FORM.test(domain)) return { error: DOMAIN_REFUSE.notADomain(domain) };
  return domain;
}

function cleanSelector(raw: unknown): string | null | Refused {
  const text = typeof raw === "string" ? raw.trim().toLowerCase().replace(/\._domainkey.*$/, "") : "";
  if (!text) return null;
  if (text.length > 63 || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(text)) return { error: DOMAIN_REFUSE.selector };
  return text;
}

const domainOfAddress = (address: string | null | undefined): string | null => {
  const at = address?.lastIndexOf("@") ?? -1;
  return address && at > 0 ? domainKey(address.slice(at + 1).replace(/>.*$/, "")) : null;
};

/**
 * Admin's company domain while connected; alone, the domain of every member's address. Cold mail from any of them, or
 * a subdomain, puts the company's own mail at risk.
 */
export async function companyOrganisations(dbx: DbOrTx): Promise<Set<string>> {
  const out = new Set<string>();
  const profile = await workspaceProfile().catch(() => null);
  if (profile?.domain) out.add(organisationOf(profile.domain));
  else {
    const members = await dbx.select({ email: users.email }).from(users).where(eq(users.kind, "person"));
    for (const m of members) {
      const d = domainOfAddress(m.email);
      if (d) out.add(organisationOf(d));
    }
  }
  return out;
}

async function sendingOrganisations(dbx: DbOrTx): Promise<Set<string>> {
  const out = new Set<string>();
  for (const d of await dbx.select({ domain: sendingDomains.domain }).from(sendingDomains).where(isNull(sendingDomains.removedAt))) out.add(organisationOf(d.domain));
  const suite = domainOfAddress(env().EMAIL_FROM);
  if (suite) out.add(organisationOf(suite));
  return out;
}

/** Why a domain may not be an outreach domain, or null. */
export async function outreachDomainRefusal(dbx: DbOrTx, domain: string): Promise<string | null> {
  if (domain === "onmicrosoft.com" || domain.endsWith(".onmicrosoft.com")) return DOMAIN_REFUSE.starter;
  const org = organisationOf(domain);
  if ((await companyOrganisations(dbx)).has(org) || (await sendingOrganisations(dbx)).has(org)) return DOMAIN_REFUSE.companyOwn;
  return null;
}

async function rowsWithCounts(dbx: DbOrTx, where = isNull(outreachDomains.removedAt)): Promise<OutreachDomainView[]> {
  const rows = await dbx
    .select({
      id: outreachDomains.id,
      domain: outreachDomains.domain,
      status: outreachDomains.status,
      checks: outreachDomains.checks,
      checkedAt: outreachDomains.checkedAt,
      failedRuns: outreachDomains.failedRuns,
      dkimSelector: outreachDomains.dkimSelector,
      mailboxes: sql<number>`(SELECT count(*)::int FROM outreach_mailboxes m WHERE m.domain_id = ${outreachDomains.id} AND m.removed_at IS NULL)`,
    })
    .from(outreachDomains)
    .where(where)
    .orderBy(asc(outreachDomains.domain));
  return rows.map((r) => ({ ...r, checks: (r.checks as OutreachDomainCheck | null) ?? null }));
}

export const listOutreachDomains = (dbx: DbOrTx): Promise<OutreachDomainView[]> => rowsWithCounts(dbx);

export async function outreachDomainOf(dbx: DbOrTx, id: string): Promise<OutreachDomainView | null> {
  const [row] = await rowsWithCounts(dbx, and(eq(outreachDomains.id, id), isNull(outreachDomains.removedAt))!);
  return row ?? null;
}

/** A manager's (a tool too: it sends nothing). Checked at once. */
export async function addOutreachDomain(db: Db, by: User, input: { domain: unknown; dkimSelector?: unknown }, deps: OutreachCheckDeps = checkDeps()): Promise<Refused | OutreachDomainView> {
  if (!canManage(by)) return { error: `Only a person who can manage ${HEAD.name} adds an outreach domain.` };
  const domain = cleanDomain(input.domain);
  if (typeof domain !== "string") return domain;
  const selector = cleanSelector(input.dkimSelector);
  if (selector && typeof selector !== "string") return selector;
  const refusal = await outreachDomainRefusal(db, domain);
  if (refusal) return { error: refusal };
  const id = newId("odm");
  try {
    await db.transaction(async (tx) => {
      await tx.insert(outreachDomains).values({ id, domain, organisation: organisationOf(domain), dkimSelector: selector as string | null, createdBy: by.id });
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.domain_added", targetType: "outreach_domain", targetId: id });
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: DOMAIN_REFUSE.taken(domain) };
    throw err;
  }
  return runOutreachDomainCheck(db, id, { type: "system" }, deps);
}

async function webAdvice(domain: string, web: WebPort, company: Set<string>): Promise<WebAdvice> {
  let to: string | null;
  try {
    to = await web(domain);
  } catch {
    return { state: "unknown", sentence: `${HEAD.name} could not open https://${domain} just now.` };
  }
  let host: string | null = null;
  try {
    host = to ? domainKey(new URL(to, `https://${domain}/`).hostname) : null;
  } catch {
    host = null;
  }
  if (host && company.has(organisationOf(host))) return { state: "pass", sentence: `https://${domain} forwards to ${host}, so a curious reader lands on your site.` };
  return {
    state: "fail",
    sentence: host
      ? `https://${domain} forwards to ${host}, which is not your company's site. Point it at your site, so a curious reader lands somewhere real.`
      : `https://${domain} does not forward anywhere. Point it at your company's site, so a curious reader lands somewhere real. This is advice: the domain passes without it.`,
  };
}

/** `p=none` at least, aligned. DKIM under its selector, or Google's and Microsoft's. */
export async function checkOutreachRecords(
  domain: string,
  selector: string | null,
  deps: OutreachCheckDeps,
  company: Set<string>,
): Promise<{ status: "passing" | "failing" | "could_not_check"; check: OutreachDomainCheck }> {
  const mailDeps: CheckDeps = { dns: deps.dns, provider: { kind: "smtp" } };
  const mx = await checkMx(domain, { dns: deps.dns });
  let found: Awaited<ReturnType<typeof checkDomain>> | null = null;
  let usedSelector: string | null = null;
  for (const s of selector ? [selector] : KNOWN_SELECTORS) {
    const r = await checkDomain(domain, mailDeps, { dkimSelector: s });
    if (!found || r.check.dkim.state === "pass") {
      found = r;
      usedSelector = s;
    }
    if (r.check.dkim.state === "pass" || r.check.dkim.unread) break;
  }
  // No known selector had a key: say to name the one its mail is signed with.
  if (!selector && found && found.check.dkim.state !== "pass" && !found.check.dkim.unread) {
    found = await checkDomain(domain, mailDeps, { dkimSelector: null });
    usedSelector = null;
  }
  const { check } = found!;
  const web = await webAdvice(domain, deps.web, company);
  const records = [mx, check.spf, check.dkim, check.dmarc];
  const passing = records.every((r) => r.state === "pass");
  const unread = records.some((r) => r.unread);
  const wrong = records.some((r) => !r.unread && r.state !== "pass");
  const status = passing ? "passing" : wrong ? "failing" : unread ? "could_not_check" : "failing";
  return { status, check: { mx, spf: check.spf, dkim: check.dkim, dmarc: check.dmarc, web, selector: check.dkim.state === "pass" ? usedSelector : null, note: null } };
}

export const AGAIN_AFTER_FAILURE_MS = 15 * 60_000;
export const FAILURES_TO_PAUSE = 2;

/**
 * Two answered failures in a row pause its live mailboxes; one that passed clears the count; one that could not be
 * made changes nothing.
 */
export async function runOutreachDomainCheck(db: Db, id: string, by: Actor, deps: OutreachCheckDeps = checkDeps(), now: Date = new Date(), batch = false): Promise<Refused | OutreachDomainView> {
  const [row] = await db.select().from(outreachDomains).where(and(eq(outreachDomains.id, id), isNull(outreachDomains.removedAt))).limit(1);
  if (!row) return { error: DOMAIN_REFUSE.notFound };
  const { status, check } = await checkOutreachRecords(row.domain, row.dkimSelector, deps, await companyOrganisations(db));
  if (status === "could_not_check") return by.type === "user" ? { error: DOMAIN_REFUSE.couldNotCheck(row.domain) } : (await outreachDomainOf(db, id))!;
  await db.transaction(async (tx) => {
    const [was] = await tx.select({ status: outreachDomains.status, failedRuns: outreachDomains.failedRuns }).from(outreachDomains).where(eq(outreachDomains.id, id)).for("update").limit(1);
    const failedRuns = status === "passing" ? 0 : (was?.failedRuns ?? 0) + 1;
    await tx.update(outreachDomains).set({ status, checks: check as unknown as Record<string, unknown>, checkedAt: now, failedRuns }).where(eq(outreachDomains.id, id));
    if (by.type === "user" && !batch) await writeAudit(tx, { actor: by, action: "outreach.domain_checked", targetType: "outreach_domain", targetId: id, meta: { status } });
    if (status === "failing" && was?.status !== "failing") {
      await writeAudit(tx, { actor: { type: "system" }, action: "outreach.domain_failed", targetType: "outreach_domain", targetId: id });
    }
    if (status === "failing" && failedRuns === FAILURES_TO_PAUSE) {
      const paused = await pauseMailboxesFor(tx, { domainId: id }, "domain", now);
      await tellManagers(tx, {
        topic: "trouble",
        tone: "warning",
        title: `${row.domain} failed its checks twice`,
        body: paused > 0 ? `Its ${paused === 1 ? "mailbox is" : `${paused} mailboxes are`} paused until it passes and a person resumes ${paused === 1 ? "it" : "them"}.` : "No mailbox was on it.",
        href: "/settings/outreach#domains",
        groupKey: `outreach.domain:${id}`,
      });
    }
  });
  return (await outreachDomainOf(db, id))!;
}

export async function checkOutreachDomain(db: Db, by: User, id: string, input: { dkimSelector?: unknown } = {}, deps: OutreachCheckDeps = checkDeps(), batch = false): Promise<Refused | OutreachDomainView> {
  if (input.dkimSelector !== undefined) {
    if (!canManage(by)) return { error: `Only a person who can manage ${HEAD.name} names a domain's DKIM selector.` };
    const selector = cleanSelector(input.dkimSelector);
    if (selector && typeof selector !== "string") return selector;
    const done = await db.update(outreachDomains).set({ dkimSelector: selector as string | null }).where(and(eq(outreachDomains.id, id), isNull(outreachDomains.removedAt))).returning({ id: outreachDomains.id });
    if (done.length === 0) return { error: DOMAIN_REFUSE.notFound };
  }
  return runOutreachDomainCheck(db, id, { type: "user", id: by.id }, deps, new Date(), batch);
}

/** A manager's. Refused while a mailbox is on it. */
export async function removeOutreachDomain(db: Db, by: User, id: string): Promise<Refused | { id: string; domain: string; removed: boolean }> {
  if (!canManage(by)) return { error: `Only a person who can manage ${HEAD.name} removes an outreach domain.` };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(outreachDomains).where(eq(outreachDomains.id, id)).for("update").limit(1);
    if (!row) return { error: DOMAIN_REFUSE.notFound };
    if (row.removedAt) return { id, domain: row.domain, removed: false };
    const [{ live }] = await tx
      .select({ live: sql<number>`count(*)::int` })
      .from(outreachMailboxes)
      .where(and(eq(outreachMailboxes.domainId, id), isNull(outreachMailboxes.removedAt)));
    if (live > 0) return { error: DOMAIN_REFUSE.hasMailboxes(row.domain, live) };
    await tx.update(outreachDomains).set({ removedAt: new Date() }).where(eq(outreachDomains.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.domain_removed", targetType: "outreach_domain", targetId: id });
    return { id, domain: row.domain, removed: true };
  });
}

/** Daily, and 15 minutes after a failure. */
export async function checkDueOutreachDomains(db: Db, now: Date, deps: OutreachCheckDeps = checkDeps()): Promise<number> {
  const day = new Date(now.getTime() - 24 * 60 * 60_000);
  const again = new Date(now.getTime() - AGAIN_AFTER_FAILURE_MS);
  const due = await db
    .select({ id: outreachDomains.id, domain: outreachDomains.domain })
    .from(outreachDomains)
    .where(
      and(
        isNull(outreachDomains.removedAt),
        or(
          isNull(outreachDomains.checkedAt),
          lte(outreachDomains.checkedAt, day),
          and(eq(outreachDomains.status, "failing"), lte(outreachDomains.checkedAt, again)),
        ),
      ),
    );
  for (const d of due) {
    try {
      await runOutreachDomainCheck(db, d.id, { type: "system" }, deps, now);
    } catch (err) {
      console.warn(`[outreach] could not check ${d.domain}:`, err instanceof Error ? err.message : err);
    }
  }
  return due.length;
}
