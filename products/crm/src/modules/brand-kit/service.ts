import { enqueueJob } from "@/modules/jobs/service";
import { and, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { companies } from "@/db/schema";
import { recordActivity } from "@/modules/activities/service";
import { websiteFromPeople } from "@/modules/companies/website-from-email";
import { getSettings } from "@/modules/settings/registry";
import { domainOfUrl, scrapeBrandKit } from "./scrape";
import type { BrandKit } from "./types";

/**
 * Brand-kit persistence + lookup. The scrape itself is free (our own HTTP, no
 * vendor credits), so refresh can run automatically from the outbox whenever a
 * company gains a website — see the enqueue hooks in companies/contacts
 * services. Lookup-by-domain is the contract Arctic needs: Arctic knows
 * attendee email domains before it knows anything else.
 */

type RefreshBrandKitResult =
  | { ok: true; kit: BrandKit; websiteFromPeople?: string; contactPhotos?: { queued: boolean } }
  | {
      ok: false;
      reason: "no_company" | "no_website" | "unsafe_host" | "unreachable" | "error";
      detail?: string;
      /** Saved as the company's website even though its homepage could not be read. */
      websiteFromPeople?: string;
    };

/**
 * A logo service's image link for a domain, with the key this instance set, or
 * undefined while none is set. Brandfetch first: free and no attribution. Both
 * are display-only links (see BrandKit.logo.hotlink).
 */
function logoServiceLink(domain: string, keys: { brandfetchClientId: string; logoDevKey: string }): string | undefined {
  const d = encodeURIComponent(domain);
  if (keys.brandfetchClientId) {
    return `https://cdn.brandfetch.io/domain/${d}/w/128/h/128/fallback/404/type/icon?c=${encodeURIComponent(keys.brandfetchClientId)}`;
  }
  if (keys.logoDevKey) {
    return `https://img.logo.dev/${d}?token=${encodeURIComponent(keys.logoDevKey)}&size=128&format=png&fallback=404`;
  }
  return undefined;
}

export async function refreshBrandKit(input: {
  companyId: string;
  actorUserId?: string | null;
  includeContactPhotos?: boolean;
}): Promise<RefreshBrandKitResult> {
  const [company] = await db
    .select({ id: companies.id, website: companies.website })
    .from(companies)
    .where(eq(companies.id, input.companyId))
    .limit(1);
  if (!company) return { ok: false, reason: "no_company" };
  const settings = await getSettings(db);
  // No website: its people's work email domain, when that clearly is one.
  const derived = company.website || !settings.companyWebsiteFromEmail ? null : await websiteFromPeople(db, company.id);
  const website = company.website ?? derived;
  if (!website) return { ok: false, reason: "no_website" };

  const scraped = await scrapeBrandKit(website);
  // A derived domain is taken as the website only once something answers on it.
  if (derived && !scraped.ok && !scraped.status) return { ok: false, reason: "no_website", detail: `${derived} did not answer` };
  let kit: BrandKit | null = scraped.ok ? scraped.kit : null;
  const domain = kit?.domain ?? domainOfUrl(website)!;
  const shared = !!kit?.logo.mark && (await markElsewhere(kit.logo.mark, company.id, domain));
  if (shared) kit!.logo.mark = null;
  if (!kit?.logo.mark) {
    const hotlink = logoServiceLink(domain, settings);
    if (hotlink) {
      kit = kit
        ? { ...kit, logo: { ...kit.logo, hotlink } }
        : { sourceUrl: website.includes("://") ? website : `https://${website}`, domain, logo: { mark: null, hotlink }, colors: { palette: [] }, fonts: [], scrapedAt: new Date().toISOString() };
    }
  }
  if (!scraped.ok && !kit && !derived) return { ok: false, reason: scraped.reason, detail: scraped.detail };

  const saved = await db.transaction(async (tx) => {
    if (derived) {
      // Only while it is still blank: a person who typed one meanwhile wins.
      const filled = await tx
        .update(companies)
        .set({ website: derived, websiteSource: "email_domain", updatedAt: new Date() })
        .where(and(eq(companies.id, company.id), isNull(companies.website)))
        .returning({ id: companies.id });
      if (!filled.length) return false;
      await recordActivity(tx, {
        kind: "system",
        subjectType: "company",
        subjectId: company.id,
        actorUserId: input.actorUserId ?? null,
        title: `Website set to ${derived} from its people's email addresses`,
        body: "Every work email address at this company uses this domain. Edit the website if it is not theirs.",
      });
    }
    if (!kit) return true;
    await tx
      .update(companies)
      .set({ brandKit: kit, brandKitAt: new Date(), updatedAt: new Date() })
      .where(eq(companies.id, company.id));
    const bits = [
      kit.logo.mark || kit.logo.hotlink ? "logo" : shared ? "no logo (its icon is another company's too, so neither shows it)" : null,
      kit.colors.palette.length ? `${kit.colors.palette.length} colors` : null,
      kit.fonts.length ? `${kit.fonts.length} font${kit.fonts.length === 1 ? "" : "s"}` : null,
    ].filter(Boolean);
    await recordActivity(tx, {
      kind: "system",
      subjectType: "company",
      subjectId: company.id,
      actorUserId: input.actorUserId ?? null,
      title: `Brand kit scraped: ${bits.length ? bits.join(" · ") : "no visual identity found"}`,
    });
    return true;
  });
  if (!saved) return { ok: false, reason: "no_website", detail: "a website was added while this ran" };
  const contactPhotos = input.includeContactPhotos
    ? { queued: !!(await enqueueJob(db, "company.contact_photos", { companyId: input.companyId, actorUserId: input.actorUserId ?? null, manual: true })) }
    : undefined;
  const fromPeople = derived ? { websiteFromPeople: derived } : {};
  if (!kit) return { ok: false, reason: "unreachable", ...fromPeople };
  return { ok: true, kit, ...fromPeople, ...(contactPhotos ? { contactPhotos } : {}) };
}

/**
 * The same mark on a company at another domain is a host's or a template's
 * stand-in, not either company's logo (two firms on one site builder's default
 * icon). Both lose it: initials beat a wrong logo.
 */
async function markElsewhere(mark: string, companyId: string, domain: string): Promise<boolean> {
  const rows = await db
    .select({ id: companies.id, kit: companies.brandKit })
    .from(companies)
    .where(and(ne(companies.id, companyId), sql`${companies.brandKit}->'logo'->>'mark' = ${mark}`));
  const others = rows.filter((r) => (r.kit as BrandKit | null)?.domain !== domain).map((r) => r.id);
  if (!others.length) return false;
  await db
    .update(companies)
    .set({ brandKit: sql`jsonb_set(${companies.brandKit}, '{logo,mark}', 'null'::jsonb)` })
    .where(inArray(companies.id, others));
  return true;
}

interface BrandKitRow {
  companyId: string;
  companyName: string;
  website: string | null;
  brandKit: BrandKit | null;
  brandKitAt: Date | null;
}

/**
 * Fetch a company's brand kit by id OR by website domain ("acme.com"). The
 * domain path scans companies carrying a website and matches on hostname —
 * fine at CRM scale (hundreds of accounts), and it finds companies whose kit
 * hasn't been scraped yet so the caller can tell "unknown company" apart from
 * "known, not scraped".
 * ponytail: linear scan; add a stored normalized-domain column if the account
 * list ever gets big enough to notice.
 */
export async function getBrandKit(input: {
  companyId?: string;
  domain?: string;
}): Promise<BrandKitRow | null> {
  if (input.companyId) {
    const [row] = await db
      .select({
        companyId: companies.id,
        companyName: companies.name,
        website: companies.website,
        brandKit: companies.brandKit,
        brandKitAt: companies.brandKitAt,
      })
      .from(companies)
      .where(eq(companies.id, input.companyId))
      .limit(1);
    return row ? { ...row, brandKit: (row.brandKit as BrandKit | null) ?? null } : null;
  }
  const wanted = (input.domain ?? "").replace(/^www\./, "").toLowerCase().trim();
  if (!wanted) return null;
  const rows = await db
    .select({
      companyId: companies.id,
      companyName: companies.name,
      website: companies.website,
      brandKit: companies.brandKit,
      brandKitAt: companies.brandKitAt,
    })
    .from(companies)
    .where(isNotNull(companies.website));
  const hit = rows.find((r) => r.website && domainOfUrl(r.website) === wanted);
  return hit ? { ...hit, brandKit: (hit.brandKit as BrandKit | null) ?? null } : null;
}

/**
 * The square mark of the company whose website is on `domain` (a data: URI),
 * or null. `getBrandKit` without the weight: that reads every kit in full,
 * inline logo copies and all, and this runs on every page load of the partner
 * portal (its browser-tab icon). Websites first, which are short text; then
 * one mark, newest kit first when duplicates share the site.
 */
export async function markForDomain(domain: string): Promise<string | null> {
  return kitValueForDomain(domain, sql<string | null>`${companies.brandKit}->'logo'->>'mark'`);
}

/** The same company's primary colour (`colors.primary`), for the partner portal's accent (PART-15). */
export async function primaryForDomain(domain: string): Promise<string | null> {
  return kitValueForDomain(domain, sql<string | null>`${companies.brandKit}->'colors'->>'primary'`);
}

async function kitValueForDomain(domain: string, value: ReturnType<typeof sql<string | null>>): Promise<string | null> {
  const wanted = domain.trim().toLowerCase().replace(/^www\./, "");
  if (!wanted) return null;
  const sites = await db
    .select({ id: companies.id, website: companies.website })
    .from(companies)
    .where(isNotNull(companies.website));
  const ids = sites.filter((s) => s.website && domainOfUrl(s.website) === wanted).map((s) => s.id);
  if (ids.length === 0) return null;
  const [row] = await db
    .select({ value })
    .from(companies)
    .where(and(inArray(companies.id, ids), isNotNull(value)))
    .orderBy(sql`${companies.brandKitAt} desc nulls last`)
    .limit(1);
  return row?.value ?? null;
}
