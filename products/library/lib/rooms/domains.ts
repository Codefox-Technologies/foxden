/**
 * Who may come into a room by their address (design §11.3): a room's allowed and blocked email domains,
 * each the room's own setting. A blocked domain always wins, over an invitation and over an allowed
 * domain, and is asked again at every view, so blocking a domain shuts its invitees out at once. An
 * allowed domain lets anyone there invite themselves, after verifying their address, when the room's
 * owner has switched that on. A domain covers its subdomains: `apex.co.za` covers `mail.apex.co.za`.
 */

const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** One domain as a person might write it (`@Apex.co.za`, `*.apex.co.za`), or null for something that is not one. */
export function normaliseDomain(input: string): string | null {
  const d = input.trim().toLowerCase().replace(/^\*\./, "").replace(/^@/, "").replace(/\.$/, "");
  return DOMAIN.test(d) ? d : null;
}

export const MAX_DOMAINS = 200;

/** A list typed into a field: commas, spaces or lines between them, duplicates dropped. */
export function parseDomains(text: string): { ok: true; domains: string[] } | { ok: false; message: string } {
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  const out = new Set<string>();
  for (const p of parts) {
    const d = normaliseDomain(p);
    if (!d) return { ok: false, message: `"${p.slice(0, 80)}" is not an email domain. Write domains like apex.co.za, one per line or with commas between.` };
    out.add(d);
  }
  if (out.size > MAX_DOMAINS) return { ok: false, message: `A list holds at most ${MAX_DOMAINS} domains.` };
  return { ok: true, domains: [...out].sort() };
}

/** The domain an address is at. */
export const domainOf = (address: string) => address.slice(address.lastIndexOf("@") + 1).toLowerCase();

const covers = (listed: string, domain: string) => domain === listed || domain.endsWith(`.${listed}`);

export interface DomainRules {
  allowedDomains: readonly string[];
  blockedDomains: readonly string[];
}

/** Whether a blocked domain covers this address: it is refused, whatever else says. */
export const isBlocked = (room: DomainRules, address: string) => room.blockedDomains.some((d) => covers(d, domainOf(address)));

/** Whether an allowed domain covers this address (and no blocked one does). */
export const isAllowed = (room: DomainRules, address: string) => !isBlocked(room, address) && room.allowedDomains.some((d) => covers(d, domainOf(address)));
