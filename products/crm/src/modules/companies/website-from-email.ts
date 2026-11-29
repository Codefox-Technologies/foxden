import { and, eq, ilike, isNull, ne, sql } from "drizzle-orm";
import { NON_PROVISIONABLE_DOMAINS } from "@codefox/shared/tenancy";
import { allowedEmailDomains } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { companies, contacts } from "@/db/schema";

/**
 * A company with no website usually still has people with work email
 * addresses, and their shared domain is its website. Most companies in a CRM
 * are added from a lead, so they arrive without one, and without a website
 * there is nothing to read a logo from.
 *
 * Only a domain that clearly belongs to this company's people counts: public
 * and internet-provider mailboxes never do, nor this instance's own domains,
 * nor a domain somebody at another company also uses, nor a company whose
 * people use two different ones.
 */

/** Internet-provider and country-variant consumer mailboxes the shared list does not carry. */
const PROVIDER_MAIL = new Set([
  "comcast.net", "verizon.net", "att.net", "sbcglobal.net", "bellsouth.net", "charter.net", "cox.net",
  "earthlink.net", "optonline.net", "frontier.com", "btinternet.com", "sky.com", "virginmedia.com",
  "talktalk.net", "ntlworld.com", "blueyonder.co.uk", "orange.fr", "wanadoo.fr", "free.fr", "sfr.fr",
  "laposte.net", "bbox.fr", "t-online.de", "freenet.de", "arcor.de", "libero.it", "virgilio.it",
  "alice.it", "tin.it", "telefonica.net", "ziggo.nl", "kpnmail.nl", "planet.nl", "skynet.be",
  "telenet.be", "rogers.com", "shaw.ca", "sympatico.ca", "bell.net", "videotron.ca", "bigpond.com",
  "bigpond.net.au", "optusnet.com.au", "telkomsa.net", "mweb.co.za", "vodamail.co.za", "webmail.co.za",
  "iafrica.com", "absamail.co.za", "lantic.net", "afrihost.co.za", "rediffmail.com", "mail.ru",
  "inbox.ru", "list.ru", "bk.ru", "rambler.ru", "ukr.net", "seznam.cz", "wp.pl", "o2.pl", "interia.pl",
  "onet.pl", "juno.com", "netzero.net", "rocketmail.com", "aim.com",
]);
// yahoo.co.uk, hotmail.fr, outlook.co.za, live.co.za, gmx.de, web.de and friends.
const CONSUMER_BRAND = /^(yahoo|ymail|hotmail|outlook|live|msn|gmail|googlemail|aol|gmx|web|yandex|proton|protonmail|icloud)\.[a-z.]+$/;
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** The domain of an address that could be a company's own, or null for a public or provider mailbox. */
export function workDomain(email: string | null | undefined, ourDomains: readonly string[] = allowedEmailDomains()): string | null {
  const domain = email?.trim().toLowerCase().split("@")[1]?.replace(/\.$/, "");
  if (!domain || domain.length > 253 || !DOMAIN.test(domain)) return null;
  if (NON_PROVISIONABLE_DOMAINS.includes(domain) || PROVIDER_MAIL.has(domain) || CONSUMER_BRAND.test(domain)) return null;
  if (ourDomains.includes(domain)) return null;
  return domain;
}

/** The one work domain among these addresses, or null when there is none or more than one. */
export function soleWorkDomain(emails: Array<string | null>, ourDomains?: readonly string[]): string | null {
  const domains = new Set(emails.map((e) => workDomain(e, ourDomains)).filter((d): d is string => !!d));
  return domains.size === 1 ? [...domains][0]! : null;
}

/**
 * The website a company with none can be given from its people, or null.
 * Read-only: the caller saves it, once the domain has answered over HTTP.
 */
export async function websiteFromPeople(db: DbOrTx, companyId: string): Promise<string | null> {
  const people = await db
    .select({ email: contacts.email })
    .from(contacts)
    .where(and(eq(contacts.companyId, companyId), isNull(contacts.archivedAt)));
  const domain = soleWorkDomain(people.map((p) => p.email));
  if (!domain) return null;
  // Somebody at another company writes from it too (a group domain, an agency,
  // a misfiled person): it is not clearly this company's.
  const [elsewhere] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(ne(contacts.companyId, companyId), isNull(contacts.archivedAt), sql`lower(split_part(${contacts.email}, '@', 2)) = ${domain}`))
    .limit(1);
  if (elsewhere) return null;
  // Another company already has it as its website (a duplicate record, or a parent).
  const sites = await db
    .select({ website: companies.website })
    .from(companies)
    .where(and(ne(companies.id, companyId), ilike(companies.website, `%${domain}%`)));
  const host = (w: string) => {
    try { return new URL(w.includes("://") ? w : `https://${w}`).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; }
  };
  if (sites.some((s) => s.website && host(s.website) === domain)) return null;
  return domain;
}
