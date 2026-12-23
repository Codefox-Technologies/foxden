import { libraryClientSpaceUrl } from "@codefox/shared/contracts/library-fennec.ts";

/**
 * Plan 06 P3: what a screen may show of Fennec's contacts on a number — names, companies and a link on Fennec's origin
 * (checked when the answer came in, `lookup.ts`). Never the owner's email or anything else Fennec sent. Client-safe.
 */
export interface ContactPerson {
  name: string; company: string | null; url: string;
  /** Fennec's word for the record the link opens ("Lead", "Opportunity", "Contact"), its stage and its owner's name;
   * null where Fennec did not say (an older Fennec, or a row cached before). */
  kind: string | null; stage: string | null; owner: string | null;
  /** The company's client space in Vulpes Library, built here (`libraryClientSpaceUrl`); null: no link. */
  libraryUrl: string | null;
}
/** One to five people; two or more is a picker, never a guess (R2). None: Fennec answered that nobody has the number. */
export interface ContactView { people: ContactPerson[] }

type Match = { name: string; company: string | null; companyId?: string | null; url: string;
  record?: { label: string; stage: string | null; ownerName: string | null } | null };

export function contactView(matches: Match[] | null | undefined, env: Record<string, string | undefined> = process.env): ContactView | null {
  if (!matches?.length) return null;
  return { people: matches.slice(0, 5).map(m => ({ name: m.name, company: m.company, url: m.url, kind: m.record?.label ?? null,
    stage: m.record?.stage ?? null, owner: m.record?.ownerName ?? null, libraryUrl: libraryClientSpaceUrl(m.companyId, env) })) };
}

/**
 * Bastian: the ringing card and the call say who is calling. Fennec's last answer (null: not asked yet, not
 * answering, or not paired, and the card shows the number alone as before); an answer of nobody is "Not in Fennec".
 */
export function offerContact(matches: Match[] | null | undefined, env: Record<string, string | undefined> = process.env): ContactView | null {
  return matches ? contactView(matches, env) ?? { people: [] } : null;
}

/**
 * The one name a screen gives a caller: the one person Fennec has on the number, else the contact saved in Cape, which
 * is Cape's own copy. Two or more people in Fennec name nobody.
 */
export function callerNameFrom(contact: ContactView | null | undefined, saved: { name: string } | null | undefined): string | null {
  return contact?.people.length === 1 ? contact.people[0].name : saved?.name ?? null;
}

const RECORD_PATHS = { deal: "deals", lead: "leads", contact: "contacts" } as const;

/** The record's page on Cape's own Fennec origin: the opportunity, the lead, else the contact. Never a URL Fennec sent. */
export function fennecRecordUrl(origin: string, m: { contactId: string; record?: { kind: keyof typeof RECORD_PATHS; id: string } | null }): string {
  const r = m.record ?? { kind: "contact" as const, id: m.contactId };
  return `${origin.replace(/\/+$/, "")}/${RECORD_PATHS[r.kind]}/${encodeURIComponent(r.id)}`;
}

/** Fennec opens in one named window, so a second pop reuses the first tab rather than stacking them. */
export const FENNEC_CONTACT_WINDOW = "fennec-contact";
