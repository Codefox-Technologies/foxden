import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { sesIdentity } from "@codefox/shared/email/ses.ts";
import type { Db, DbOrTx } from "@/lib/db/client";
import { domainServiceChecks, sendingDomains, SUITE_SERVICE_ID, type DomainStatus } from "@/lib/db/schema";
import { checkDomain, type CheckDeps, type DomainCheck, type SesIdentityRead } from "@/lib/mail/dns";
import { readPracticeScript } from "./drivers/practice";
import { deliveryFetch } from "./drivers/seams";
import { getServiceRow, openKey, servicesInUse, type ServiceRow } from "./router";

/**
 * `sending_domains` keeps the main service's answer. A service becomes the main only when every live sender's domain
 * passes on it, and its answers become `sending_domains`' in the same transaction.
 */

type DomainRowIn = { id: string; domain: string; dkimSelector: string | null };

function practiceIdentity(serviceId: string, domain: string): SesIdentityRead {
  const own = readPracticeScript(serviceId).identity?.[domain];
  return {
    dkimStatus: "SUCCESS",
    dkimTokens: ["practice0123456789abcdef0000001", "practice0123456789abcdef0000002", "practice0123456789abcdef0000003"],
    signingHostedZone: "dkim.amazonses.com",
    mailFromDomain: `bounce.${domain}`,
    mailFromStatus: "SUCCESS",
    ...(own ?? {}),
  };
}

export async function depsFor(dbx: DbOrTx, service: ServiceRow, suite: CheckDeps, spfAt: string | null = null): Promise<CheckDeps> {
  if (service.kind === "suite") return suite;
  const dns = suite.dns;
  if (service.kind === "ses") {
    const region = service.settings.region ?? "";
    if (service.practice) return { dns, provider: { kind: "ses", region, identity: async (domain) => practiceIdentity(service.id, domain) } };
    const keys = await openKey(dbx, service);
    return {
      dns,
      provider: {
        kind: "ses",
        region,
        identity: async (domain) => {
          if (!keys) throw new Error("The service's key no longer opens.");
          return sesIdentity(domain, { region, keys: { accessKeyId: keys.access_key_id ?? "", secretAccessKey: keys.secret_access_key ?? "" }, fetcher: deliveryFetch() });
        },
      },
    };
  }
  if (service.kind === "postmark") return { dns, provider: { kind: "postmark", selector: null } };
  return { dns, provider: { kind: "smtp", spfAt } };
}

export async function keepServiceCheck(
  dbx: DbOrTx,
  domainId: string,
  serviceId: string,
  set: { status: DomainStatus; checks: DomainCheck | null; checkedAt: Date | null; passesInRow: number; failsInRow: number; dkimSelector?: string | null },
): Promise<void> {
  await dbx
    .insert(domainServiceChecks)
    .values({ domainId, serviceId, ...set })
    .onConflictDoUpdate({ target: [domainServiceChecks.domainId, domainServiceChecks.serviceId], set: { status: set.status, checks: set.checks, checkedAt: set.checkedAt, passesInRow: set.passesInRow, failsInRow: set.failsInRow, ...(set.dkimSelector !== undefined ? { dkimSelector: set.dkimSelector } : {}) } });
}

async function serviceCheckOf(dbx: DbOrTx, domainId: string, serviceId: string) {
  const [row] = await dbx.select().from(domainServiceChecks).where(and(eq(domainServiceChecks.domainId, domainId), eq(domainServiceChecks.serviceId, serviceId))).limit(1);
  return row ?? null;
}

/** SPF is read at the bounce address's domain. */
async function spfAtFor(dbx: DbOrTx, service: ServiceRow): Promise<string | null> {
  if (service.kind !== "smtp" || service.reports !== "mailbox") return null;
  const rows = (await dbx.execute(sql`SELECT address FROM bounce_mailboxes WHERE removed_at IS NULL LIMIT 1`).catch(() => [])) as unknown as Array<{ address: string }>;
  const address = rows[0]?.address;
  return address?.includes("@") ? address.split("@")[1]! : null;
}

export async function checkOn(db: Db, domain: DomainRowIn, service: ServiceRow, suite: CheckDeps, now: Date, keep = true) {
  const was = await serviceCheckOf(db, domain.id, service.id);
  const selector = was?.dkimSelector ?? (service.kind === "suite" ? domain.dkimSelector : null);
  const deps = await depsFor(db, service, suite, await spfAtFor(db, service));
  const provider = deps.provider.kind === "postmark" ? { ...deps, provider: { kind: "postmark" as const, selector } } : deps;
  const result = await checkDomain(domain.domain, provider, { dkimSelector: selector });
  if (keep && result.status !== "could_not_check") {
    const passed = result.status === "passing";
    await keepServiceCheck(db, domain.id, service.id, { status: result.status, checks: result.check, checkedAt: now, passesInRow: passed ? (was?.passesInRow ?? 0) + 1 : 0, failsInRow: passed ? 0 : (was?.failsInRow ?? 0) + 1 });
  }
  return { serviceId: service.id, ...result };
}

export async function checkOnServices(db: Db, domain: DomainRowIn, suite: CheckDeps, now: Date, only: string | null) {
  const inUse = await servicesInUse(db);
  const main = inUse.main ?? (await getServiceRow(db, SUITE_SERVICE_ID));
  const targets = only ? [await getServiceRow(db, only)].filter((s): s is ServiceRow => Boolean(s && !s.archivedAt)) : [main, inUse.fallback].filter((s): s is ServiceRow => Boolean(s));
  let mainResult: Awaited<ReturnType<typeof checkOn>> | null = null;
  for (const service of targets) {
    const isMain = service.id === main?.id;
    const result = await checkOn(db, domain, service, suite, now, !isMain);
    if (isMain) mainResult = result;
  }
  return mainResult;
}

export async function checkDomainsOn(db: Db, serviceId: string, suite: CheckDeps, now: Date = new Date()): Promise<void> {
  const service = await getServiceRow(db, serviceId);
  if (!service || service.archivedAt) return;
  const domains = await db.select({ id: sendingDomains.id, domain: sendingDomains.domain, dkimSelector: sendingDomains.dkimSelector }).from(sendingDomains).where(isNull(sendingDomains.removedAt));
  for (const d of domains) {
    try {
      await checkOn(db, d, service, suite, now);
    } catch (err) {
      console.warn(`[delivery] could not check ${d.domain} on ${service.id}:`, err instanceof Error ? err.message : err);
    }
  }
}

export async function domainsNotPassing(dbx: DbOrTx, serviceId: string): Promise<string[]> {
  const rows = (await dbx.execute(sql`
    SELECT DISTINCT d.domain FROM senders s
    JOIN sending_domains d ON d.id = s.domain_id AND d.removed_at IS NULL
    LEFT JOIN domain_service_checks c ON c.domain_id = d.id AND c.service_id = ${serviceId}
    WHERE s.archived_at IS NULL AND coalesce(c.status, 'unchecked') <> 'passing'
    ORDER BY d.domain`)) as unknown as Array<{ domain: string }>;
  return rows.map((r) => r.domain);
}

/** In the caller's transaction. */
export async function copyToMain(tx: DbOrTx, serviceId: string, now: Date): Promise<void> {
  await tx.execute(sql`
    UPDATE sending_domains d SET status = c.status, checks = c.checks, checked_at = c.checked_at,
      passes_in_row = c.passes_in_row, fails_in_row = c.fails_in_row, updated_at = ${now.toISOString()}
    FROM domain_service_checks c
    WHERE c.domain_id = d.id AND c.service_id = ${serviceId} AND d.removed_at IS NULL`);
  // A domain never checked on it is not checked yet as far as the main is concerned.
  await tx.execute(sql`
    UPDATE sending_domains d SET status = 'unchecked', checks = NULL, checked_at = NULL, passes_in_row = 0, fails_in_row = 0, updated_at = ${now.toISOString()}
    WHERE d.removed_at IS NULL AND NOT EXISTS (SELECT 1 FROM domain_service_checks c WHERE c.domain_id = d.id AND c.service_id = ${serviceId})`);
}

export async function statusOn(dbx: DbOrTx, domainId: string, serviceId: string): Promise<DomainStatus> {
  return (await serviceCheckOf(dbx, domainId, serviceId))?.status ?? "unchecked";
}

export interface ServiceDomain {
  id: string;
  domain: string;
  status: DomainStatus;
  checks: DomainCheck | null;
  checkedAt: Date | null;
  dkimSelector: string | null;
}

export async function serviceDomains(dbx: DbOrTx, serviceId: string): Promise<ServiceDomain[]> {
  const rows = await dbx
    .select({ id: sendingDomains.id, domain: sendingDomains.domain, status: domainServiceChecks.status, checks: domainServiceChecks.checks, checkedAt: domainServiceChecks.checkedAt, dkimSelector: domainServiceChecks.dkimSelector })
    .from(sendingDomains)
    .leftJoin(domainServiceChecks, and(eq(domainServiceChecks.domainId, sendingDomains.id), eq(domainServiceChecks.serviceId, serviceId)))
    .where(isNull(sendingDomains.removedAt))
    .orderBy(asc(sendingDomains.domain));
  return rows.map((r) => ({ ...r, status: (r.status ?? "unchecked") as DomainStatus }));
}

export async function setServiceSelector(dbx: DbOrTx, domainId: string, serviceId: string, selector: string | null): Promise<void> {
  const was = await serviceCheckOf(dbx, domainId, serviceId);
  await keepServiceCheck(dbx, domainId, serviceId, { status: was?.status ?? "unchecked", checks: was?.checks ?? null, checkedAt: was?.checkedAt ?? null, passesInRow: was?.passesInRow ?? 0, failsInRow: was?.failsInRow ?? 0, dkimSelector: selector });
}
