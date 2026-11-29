import { and, eq, isNull, sql as query } from "drizzle-orm";
import { db } from "@/db/client";
import { companies, contacts } from "@/db/schema";
import { recordActivity } from "@/modules/activities/service";
import { enqueueJob } from "@/modules/jobs/service";
import { getSettings } from "@/modules/settings/registry";
import { gravatarPhoto } from "./gravatar";
import { personName } from "./parse";
import { scrapeContactPhotos } from "./scrape";

/**
 * The automatic photo sources, in order: the company's own team pages, then
 * Gravatar. Photos a person captured or imported (the LinkedIn extension,
 * Apollo or Lusha through it, Google People) arrive by themselves and are
 * never replaced: every source only fills a contact with no photo.
 *
 * One company's people, or one contact (who may have no company). Network
 * work happens outside transactions.
 */
export async function refreshContactPhotos(input: {
  companyId?: string | null;
  contactId?: string;
  actorUserId?: string | null;
  force?: boolean;
  /** Read the company's team pages. Default yes. */
  site?: boolean;
  /** Ask Gravatar, by a hash of each email address. Default no. */
  gravatar?: boolean;
}) {
  const scope = input.contactId ? eq(contacts.id, input.contactId) : eq(contacts.companyId, input.companyId ?? "");
  const rows = await db.select().from(contacts).where(and(scope, isNull(contacts.archivedAt)));
  const companyId = input.contactId ? (rows[0]?.companyId ?? null) : (input.companyId ?? null);
  const [company] = companyId ? await db.select({ website: companies.website }).from(companies).where(eq(companies.id, companyId)) : [];
  const site = input.site !== false && !!company?.website;
  if (!site && !input.gravatar) return { saved: 0, checked: 0, pages: 0, reason: company?.website ? "off" : "no_website" };
  const cutoff = Date.now() - 7 * 86_400_000;
  const pending = rows.filter((row) => !row.avatarUrl?.trim() && (input.force || !row.avatarCheckedAt || row.avatarCheckedAt.getTime() < cutoff));
  if (!pending.length) return { saved: 0, checked: 0, pages: 0, reason: "up_to_date" };

  type Found = { data: string; pageUrl: string; imageUrl: string; matchedName: string; method: string; site: boolean };
  const found = new Map<string, Found>();
  let pages = 0;
  let reason = "checked";
  const named = pending.filter((row) => personName(`${row.firstName} ${row.lastName}`));
  if (site && named.length) {
    // Everybody at the company, so a namesake makes a portrait ambiguous.
    const everyone = input.contactId
      ? await db.select().from(contacts).where(and(eq(contacts.companyId, companyId!), isNull(contacts.archivedAt)))
      : rows;
    const people = everyone.map((row) => ({ id: row.id, name: `${row.firstName} ${row.lastName}`.trim(), email: row.email }));
    const result = await scrapeContactPhotos(company!.website!, people, named.map((row) => row.id));
    pages = result.pages;
    reason = result.reason;
    for (const photo of result.photos) found.set(photo.contactId, { ...photo, site: true });
  }
  if (input.gravatar) {
    for (const row of pending) {
      if (found.has(row.id) || !row.email) continue;
      const photo = await gravatarPhoto(row.email);
      if (photo) found.set(row.id, { ...photo, matchedName: `${row.firstName} ${row.lastName}`.trim(), method: "gravatar", site: false });
    }
  }

  let saved = 0;
  await db.transaction(async (tx) => {
    // Do not attach a former employer's image if identity changes during the fetch.
    const [current] = companyId ? await tx.select({ website: companies.website }).from(companies).where(eq(companies.id, companyId)).for("share") : [];
    const siteStill = current?.website === company?.website;
    for (const row of pending) {
      const hit = found.get(row.id);
      const photo = hit && (!hit.site || siteStill) ? hit : undefined;
      const updated = await tx.update(contacts).set({
        avatarCheckedAt: new Date(),
        ...(photo ? { avatarUrl: photo.data, avatarSource: { pageUrl: photo.pageUrl, imageUrl: photo.imageUrl, matchedName: photo.matchedName, method: photo.method }, updatedAt: new Date() } : {}),
      }).where(and(eq(contacts.id, row.id), query`${contacts.companyId} IS NOT DISTINCT FROM ${row.companyId}`, eq(contacts.firstName, row.firstName), eq(contacts.lastName, row.lastName), query`${contacts.email} IS NOT DISTINCT FROM ${row.email}`, isNull(contacts.archivedAt), query`nullif(trim(${contacts.avatarUrl}), '') IS NULL`)).returning({ id: contacts.id });
      if (photo && updated.length) {
        saved++;
        await recordActivity(tx, photo.site
          ? { kind: "system", subjectType: "contact", subjectId: row.id, actorUserId: input.actorUserId ?? null, title: "Profile photo found on company website", body: `Source: ${photo.pageUrl}\nImage: ${photo.imageUrl}\nMatched: ${photo.matchedName} (${photo.method})` }
          : { kind: "system", subjectType: "contact", subjectId: row.id, actorUserId: input.actorUserId ?? null, title: "Profile photo found on Gravatar", body: `Matched by email address, sent to Gravatar as a SHA-256 hash.\nImage: ${photo.imageUrl}` });
      }
    }
  });
  return { saved, checked: pending.length, pages, reason };
}

/** Queue one contact's photo lookup as somebody's request (refresh_contact_photo). Null: no such contact. */
export async function queueContactPhoto(contactId: string, actorUserId: string | null) {
  const [found] = await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, contactId)).limit(1);
  if (!found) return null;
  const queued = !!(await enqueueJob(db, "company.contact_photos", { contactId, actorUserId, manual: true }));
  return { queued, sources: ["company team pages", ...((await getSettings(db)).gravatarPhotos ? ["Gravatar"] : [])] };
}
