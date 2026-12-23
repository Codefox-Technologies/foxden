import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import type { SendResult } from "@codefox/shared/email/transport.ts";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { mailServices, sendingDomains, SUITE_SERVICE_ID, type MailServiceKind } from "@/lib/db/schema";
import { MAIL_OFF, mailIdentity, mailService, suiteConfigured, suiteSend, type GrowthMail } from "@/lib/email/transport";
import { suiteTagged } from "./tagging";
import { openServiceSecrets, type ServiceSecrets } from "./box";
import { postmarkDriver } from "./drivers/postmark";
import { practiceAllowed, practiceDriver } from "./drivers/practice";
import { sesDriver } from "./drivers/ses";
import { smtpDriver } from "./drivers/smtp";
import type { Driver, DriverService } from "./drivers/types";
import { namedIdentity } from "./identity";
import { statusOn } from "./domains";

/**
 * No caller chooses a service itself. `mailConfigured` asks whether a service in use can carry mail at all, so a box
 * whose suite has no mail service but whose Growth sends through its own still sends.
 */

export type ServiceRow = typeof mailServices.$inferSelect;

const DRIVERS: Readonly<Record<Exclude<MailServiceKind, "suite">, Driver>> = { ses: sesDriver, postmark: postmarkDriver, smtp: smtpDriver };

export const driverFor = (row: Pick<ServiceRow, "kind" | "practice">): Driver => (row.practice ? practiceDriver : DRIVERS[row.kind as Exclude<MailServiceKind, "suite">]);

export const driverService = (row: ServiceRow): DriverService => ({
  id: row.id,
  kind: row.kind,
  practice: row.practice,
  settings: row.settings,
  reports: row.reports,
  reportsSettings: row.reportsSettings,
});

export async function servicesInUse(dbx: DbOrTx = getDb()): Promise<{ main: ServiceRow | null; fallback: ServiceRow | null }> {
  const rows = await dbx
    .select()
    .from(mailServices)
    .where(and(isNotNull(mailServices.use), isNull(mailServices.archivedAt)))
    .orderBy(asc(mailServices.use));
  return { main: rows.find((r) => r.use === "main") ?? null, fallback: rows.find((r) => r.use === "fallback") ?? null };
}

/** Whatever its state: set up, its key readable, a practice one allowed. */
export function canCarry(row: ServiceRow): boolean {
  if (row.archivedAt) return false;
  if (row.kind === "suite") return suiteConfigured();
  if (row.state === "unreadable" || !row.secretBox) return row.practice && practiceAllowed();
  return !row.practice || practiceAllowed();
}

/** Checks local credentials before starting new work. Delivery retries have their own rules. */
export function configuredRoutes(mail: { main: ServiceRow | null; fallback: ServiceRow | null }): ServiceRow[] {
  if (mail.main?.state === "refused" && canCarry(mail.main)) return [];
  return [mail.main, mail.fallback].filter((r) => r !== null).filter((r) => canCarry(r) && r.state !== "refused" &&
    (r.kind === "suite" || r.practice || (r.secretBox && openServiceSecrets(r.id, r.secretBox))));
}

export async function deliveryAvailable(db: DbOrTx, from?: string): Promise<boolean> {
  const mail = await servicesInUse(db);
  const routes = configuredRoutes(mail);
  if (mail.main && routes.includes(mail.main) && open(mail.main)) return true;
  return !!mail.fallback && routes.includes(mail.fallback) && open(mail.fallback) &&
    (!from || await domainPassesOnFor(db, from, mail.fallback.id));
}

export const carries = (inUse: { main: ServiceRow | null; fallback: ServiceRow | null }): boolean =>
  Boolean((inUse.main && canCarry(inUse.main)) || (inUse.fallback && canCarry(inUse.fallback)));

export async function mailConfigured(dbx: DbOrTx = getDb()): Promise<boolean> {
  return carries(await servicesInUse(dbx));
}

export async function getServiceRow(dbx: DbOrTx, id: string): Promise<ServiceRow | null> {
  const [row] = await dbx.select().from(mailServices).where(eq(mailServices.id, id)).limit(1);
  return row ?? null;
}

/** Opened for one call; a box that no longer opens marks the service unreadable. */
export async function openKey(dbx: DbOrTx, row: ServiceRow): Promise<ServiceSecrets | null> {
  if (row.practice && !row.secretBox) return {};
  if (!row.secretBox) return null;
  const secrets = openServiceSecrets(row.id, row.secretBox);
  if (!secrets && row.state !== "unreadable") {
    await dbx.update(mailServices).set({ state: "unreadable", stateWords: "Its key no longer opens on this server. Enter its key again.", updatedAt: new Date() }).where(eq(mailServices.id, row.id));
  }
  return secrets;
}

export class UnreadableKeyError extends Error {
  constructor(name: string) {
    super(`${name}'s key no longer opens on this server, so nothing was sent through it.`);
    this.name = "UnreadableKeyError";
  }
}

/** Throws the provider's refusal, as its driver does. */
export async function sendThrough(dbx: DbOrTx, row: ServiceRow, msg: GrowthMail): Promise<SendResult & { identity: string; serviceId: string }> {
  if (row.kind === "suite") return { ...(await suiteSend(suiteTagged(msg, row, mailService().provider))), identity: mailIdentity(), serviceId: SUITE_SERVICE_ID };
  const secrets = await openKey(dbx, row);
  if (!secrets) throw new UnreadableKeyError(row.name);
  const result = await driverFor(row).send(driverService(row), secrets, msg);
  return { ...result, identity: namedIdentity(row, secrets), serviceId: row.id };
}

/** Its own check there; an unknown domain does not pass. */
async function domainPassesOnFor(dbx: DbOrTx, from: string, serviceId: string): Promise<boolean> {
  const domain = /@([^>\s]+)>?\s*$/.exec(from)?.[1]?.toLowerCase();
  if (!domain) return false;
  const [d] = await dbx.select({ id: sendingDomains.id }).from(sendingDomains).where(and(eq(sendingDomains.domain, domain), isNull(sendingDomains.removedAt))).limit(1);
  return d ? (await statusOn(dbx, d.id, serviceId)) === "passing" : false;
}

const open = (row: ServiceRow | null): boolean => Boolean(row && row.state !== "resting" && row.state !== "refused" && row.state !== "unreadable" && canCarry(row));

/**
 * A service named (a test of one) has no failover. A refusal that proves nothing was taken (the key, the quota, the
 * setup) rests the service and the same message goes once through the fallback; a message in doubt throws, and the
 * caller decides.
 */
export async function routeMail(msg: GrowthMail, dbx: DbOrTx = getDb()): Promise<SendResult & { identity: string; serviceId: string }> {
  if (msg.serviceId) {
    const row = await getServiceRow(dbx, msg.serviceId);
    if (!row || row.archivedAt) throw new Error("That mail service is gone.");
    return sendThrough(dbx, row, msg);
  }
  const { main, fallback } = await servicesInUse(dbx);
  // The suite's transport answers a box with no mail service itself. A main its provider stopped is tried as it is, and
  // nothing moves from it.
  const stopped = main?.state === "refused" && canCarry(main);
  // Only where its sender's domain passes on it.
  const fallbackTakes = async () => open(fallback) && (await domainPassesOnFor(dbx, msg.from, fallback!.id));
  const first: ServiceRow | null = stopped ? main : open(main) ? main : (await fallbackTakes()) ? fallback : main?.kind === "suite" && main.state === "ready" ? main : null;
  if (!first) throw new Error(MAIL_OFF);
  try {
    return await sendThrough(dbx, first, msg);
  } catch (err) {
    const { classify } = await import("@/lib/campaigns/classify");
    const { noteFailure, restService } = await import("./failover");
    const said = classify(err);
    const other = first.id === main?.id && !stopped && (await fallbackTakes()) ? fallback : null;
    const now = new Date();
    if (said.verdict === "stop" && said.cause) {
      const moves = said.cause !== "reputation" && other !== null;
      // A service rests only when the mail can move on; one its provider stopped is marked so.
      if (moves || said.cause === "reputation") await restService(dbx, first, said.cause, said.detail, now, { fallback: moves ? other!.name : null, fallbackId: moves ? other!.id : null });
      // Proven not taken: once through the fallback.
      if (moves) return sendThrough(dbx, other!, msg);
    } else if ((said.verdict === "not_sent" || said.verdict === "unknown") && "transaction" in dbx) {
      await noteFailure(dbx as Db, first, said.verdict, said.detail, now, { fallback: other?.name ?? null, fallbackId: other?.id ?? null, rest: other !== null });
    }
    throw err;
  }
}
