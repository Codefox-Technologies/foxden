import { isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { companies, contacts } from "@/db/schema";
import { enqueueJob } from "@/modules/jobs/service";
import { getSettings } from "@/modules/settings/registry";
import { companyLogo } from "./logo";

/**
 * The logo and photo backfill: every company without a checked logo is read
 * again (its website filled in from email addresses first where allowed), and
 * every person without a photo is looked for. Shared by the Settings button,
 * backfill_logos_and_photos and scripts/backfill-logos-and-photos.ts.
 */

interface Coverage {
  companies: number;
  companiesWithLogo: number;
  companiesWithoutWebsite: number;
  people: number;
  peopleWithPhoto: number;
}

interface BackfillPlan {
  /** Companies to read for a logo (and then for their people's photos). */
  logos: string[];
  /** Companies whose logo is settled but some of whose people have no photo. */
  photos: string[];
  /** People with no company and no photo, for Gravatar (only while it is on). */
  people: string[];
}

/** A kit read since marks shipped, with a logo: nothing more to do for it. */
const settled = (kit: unknown) =>
  !!kit && typeof kit === "object" && "logo" in kit && !!kit.logo && typeof kit.logo === "object" && "mark" in kit.logo && companyLogo(kit) !== null;

/** Counted in the database, so the Settings page never loads every stored image. Mirrors companyLogo(). */
export async function logoAndPhotoCoverage(db: DbOrTx): Promise<Coverage> {
  const logo = sql`${companies.brandKit}->'logo'`;
  const [[c], [p]] = await Promise.all([
    db
      .select({
        companies: sql<number>`count(*)::int`,
        companiesWithLogo: sql<number>`count(*) filter (where case when ${logo} ? 'mark'
          then ${logo}->>'mark' like 'data:image/%' or ${logo}->>'hotlink' like 'http%'
          else ${logo}->>'data' like 'data:image/%' or coalesce(${logo}->>'url', ${logo}->>'faviconUrl') like 'http%' end)::int`,
        companiesWithoutWebsite: sql<number>`count(*) filter (where nullif(trim(${companies.website}), '') is null)::int`,
      })
      .from(companies),
    db
      .select({
        people: sql<number>`count(*)::int`,
        peopleWithPhoto: sql<number>`count(*) filter (where nullif(trim(${contacts.avatarUrl}), '') is not null)::int`,
      })
      .from(contacts)
      .where(isNull(contacts.archivedAt)),
  ]);
  return { ...c!, ...p! };
}

export async function backfillPlan(db: DbOrTx): Promise<BackfillPlan> {
  const [cs, ps, settings] = await Promise.all([
    db.select({ id: companies.id, kit: companies.brandKit }).from(companies),
    db
      .select({ id: contacts.id, companyId: contacts.companyId, email: contacts.email, photo: contacts.avatarUrl })
      .from(contacts)
      .where(isNull(contacts.archivedAt)),
    getSettings(db),
  ]);
  const logos = cs.filter((c) => !settled(c.kit)).map((c) => c.id);
  const queued = new Set(logos);
  const missing = ps.filter((p) => !p.photo?.trim());
  const photos = [...new Set(missing.flatMap((p) => (p.companyId && !queued.has(p.companyId) ? [p.companyId] : [])))];
  const people = settings.gravatarPhotos ? missing.filter((p) => !p.companyId && p.email).map((p) => p.id) : [];
  return { logos, photos, people };
}

/**
 * Queue the whole backfill for the worker, as somebody's explicit request.
 * Once a day per record: pressing it twice does not read every site twice.
 */
export async function queueLogoAndPhotoBackfill(db: DbOrTx, actorUserId: string, now = new Date()) {
  const plan = await backfillPlan(db);
  const day = now.toISOString().slice(0, 10);
  const queue = async (kind: "company.brand_kit" | "company.contact_photos", payload: Record<string, unknown>, key: string) =>
    (await enqueueJob(db, kind, { ...payload, actorUserId, manual: true }, { idempotencyKey: `logo-photo-backfill:${key}:${day}` })) ? 1 : 0;
  let companies = 0, photoCompanies = 0, people = 0;
  for (const companyId of plan.logos) companies += await queue("company.brand_kit", { companyId, photos: true }, companyId);
  for (const companyId of plan.photos) photoCompanies += await queue("company.contact_photos", { companyId }, `photos:${companyId}`);
  for (const contactId of plan.people) people += await queue("company.contact_photos", { contactId }, contactId);
  return { companies, photoCompanies, people };
}
