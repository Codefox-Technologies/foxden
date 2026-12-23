import { resolveMx } from "node:dns/promises";

/**
 * A domain receives mail in one place: pointed at the mail service, `company.com` itself would take
 * everybody's mail away. So a domain whose mail goes elsewhere is refused; one with no mail records yet is
 * saved and said so. Lookups only.
 */
type MxLookup = (domain: string) => Promise<{ exchange: string }[]>;

const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** US (`mxa.mailgun.org`) and EU (`mxa.eu.mailgun.org`). */
const MAILGUN = /(^|\.)mailgun\.org\.?$/i;

export async function checkMailboxDomain(typed: string, lookup: MxLookup = resolveMx): Promise<{ domain: string; refused?: string; note?: string }> {
  const domain = typed.trim().toLowerCase().replace(/^.*@/, "").replace(/\.$/, "");
  if (!DOMAIN.test(domain)) return { domain, refused: "That does not look like a domain. Use one such as in.company.com." };
  const records = await Promise.race([
    lookup(domain).then((rows) => rows.map((row) => row.exchange).filter(Boolean), () => []),
    new Promise<string[]>((done) => setTimeout(() => done([]), 5_000)),
  ]);
  if (records.length === 0) return { domain, note: ` No mail records were found for ${domain} yet: email arrives once they point at Mailgun.` };
  if (!records.some((host) => MAILGUN.test(host))) {
    return { domain, refused: `Mail for ${domain} already goes to ${records[0]!.replace(/\.$/, "")}. Use a name under it that is used for nothing else, such as in.${domain}, or point its mail records at Mailgun first.` };
  }
  return { domain };
}
