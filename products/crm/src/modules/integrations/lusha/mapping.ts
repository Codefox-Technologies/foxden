import type { ContactInput } from "@/modules/contacts/validation";
import type { LushaContact } from "./types";

/** Enrichment only ever writes into a blank. */
export interface ExistingContactFields {
  email: string | null;
  phone: string | null;
  hqPhone: string | null;
  directPhone: string | null;
  jobTitle: string | null;
  linkedinUrl: string | null;
  location: string | null;
  lastName: string;
  hasCompany: boolean;
  doNotCall: boolean;
}

interface EnrichmentMapping {
  patch: Partial<ContactInput>;
  filled: string[];
  /** Lusha's mobile carries a Do-Not-Call flag. */
  doNotCall: boolean;
  /** That mobile, which may not be the one on the contact. */
  flagged: string | null;
}

const blank = (v: string | null | undefined) => !v || v.trim() === "";

/** A "work" address wins, else the first one returned. */
function pickEmail(c: LushaContact): string | undefined {
  const emails = c.emails ?? [];
  const work = emails.find((e) => e.type === "work" && e.email);
  return (work ?? emails.find((e) => e.email))?.email;
}

interface PhoneBuckets {
  mobile?: string;
  direct?: string;
  hq?: string;
  dncMobile: boolean;
}

/**
 * Onto the CRM's three lines (Mobile / Direct / HQ). The contact's Do-Not-Call flag speaks for the mobile, so a
 * direct or HQ number Lusha flags is left out: saved, it would look free to call.
 */
function bucketPhones(c: LushaContact): PhoneBuckets {
  const out: PhoneBuckets = { dncMobile: false };
  for (const p of c.phones ?? []) {
    if (!p.number) continue;
    const t = (p.type ?? "").toLowerCase();
    if (t === "mobile" || t === "cell") {
      if (!out.mobile) {
        out.mobile = p.number;
        out.dncMobile = Boolean(p.doNotCall);
      }
    } else if (p.doNotCall) {
      continue;
    } else if (t === "direct" || t === "did") {
      out.direct ??= p.number;
    } else {
      out.hq ??= p.number; // work / hq / landline / unknown
    }
  }
  return out;
}

/** Pure. Fills only what is empty; never overwrites a value a person entered. */
export function mapLushaToContactPatch(
  c: LushaContact,
  existing: ExistingContactFields,
): EnrichmentMapping {
  const patch: Partial<ContactInput> = {};
  const filled: string[] = [];

  const email = pickEmail(c);
  if (blank(existing.email) && email) {
    patch.email = email;
    filled.push("email");
  }

  const phones = bucketPhones(c);
  if (blank(existing.phone) && phones.mobile) {
    patch.phone = phones.mobile;
    filled.push("mobile phone");
  }
  if (blank(existing.directPhone) && phones.direct) {
    patch.directPhone = phones.direct;
    filled.push("direct phone");
  }
  if (blank(existing.hqPhone) && phones.hq) {
    patch.hqPhone = phones.hq;
    filled.push("HQ phone");
  }

  const title = c.jobTitle?.title;
  if (blank(existing.jobTitle) && title) {
    patch.jobTitle = title;
    filled.push("job title");
  }

  const linkedin = c.socialLinks?.linkedin;
  if (blank(existing.linkedinUrl) && linkedin) {
    patch.linkedinUrl = linkedin;
    filled.push("LinkedIn");
  }

  const country = c.location?.country;
  if (blank(existing.location) && country) {
    patch.location = country;
    filled.push("location");
  }

  const companyName = c.company?.name;
  if (!existing.hasCompany && companyName) {
    patch.companyName = companyName;
    filled.push("company");
  }

  if (existing.lastName === "" && c.lastName) {
    patch.lastName = c.lastName;
    filled.push("last name");
  }

  // Set-only: never clears a flag a rep set. Not counted as a filled field; the timeline note says it.
  const doNotCall = phones.mobile ? phones.dncMobile : false;
  if (doNotCall && !existing.doNotCall) patch.doNotCall = true;

  return { patch, filled, doNotCall, flagged: doNotCall ? phones.mobile! : null };
}
