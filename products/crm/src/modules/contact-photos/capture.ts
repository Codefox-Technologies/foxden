import { and, eq, isNull, sql as query } from "drizzle-orm";
import { db } from "@/db/client";
import { contacts } from "@/db/schema";
import { recordActivity } from "@/modules/activities/service";
import { safeGet } from "@/modules/brand-kit/scrape";
import { canonicalLinkedin, isLinkedinProfileUrl } from "@/modules/integrations/lusha/linkedin-url";
import { httpUrl } from "./parse";
import { portraitData } from "./scrape";

/** Cache a photo from an explicitly captured or provider-matched profile. */
export async function cacheProfilePhoto(input: {
  contactId: string;
  photoUrl: string;
  profileUrl: string;
  source: "linkedin" | "apollo";
  expectedEmail?: string;
  actorUserId?: string | null;
}) {
  if (input.photoUrl.length > 4096 || !isLinkedinProfileUrl(input.profileUrl)) return false;
  const imageUrl = httpUrl(input.photoUrl, "https://invalid.example");
  if (!imageUrl || !/^https:\/\//.test(input.photoUrl)) return false;
  const [contact] = await db.select().from(contacts).where(eq(contacts.id, input.contactId));
  if (!contact || contact.archivedAt || contact.avatarUrl?.trim()) return false;
  const linkedMatch = contact.linkedinUrl && isLinkedinProfileUrl(contact.linkedinUrl) && canonicalLinkedin(contact.linkedinUrl).toLowerCase() === canonicalLinkedin(input.profileUrl).toLowerCase();
  const emailMatch = !contact.linkedinUrl && input.source === "apollo" && input.expectedEmail && contact.email?.trim().toLowerCase() === input.expectedEmail.trim().toLowerCase();
  if (!linkedMatch && !emailMatch) return false;
  const result = await safeGet(imageUrl, "image/*", 4_000_000, { signal: AbortSignal.timeout(10_000) });
  if (!result.ok || !/^image\//i.test(result.contentType)) return false;
  const data = await portraitData(result.body);
  if (!data) return false;
  return db.transaction(async (tx) => {
    const source = { pageUrl: canonicalLinkedin(input.profileUrl), imageUrl, matchedName: `${contact.firstName} ${contact.lastName}`.trim(), method: `${input.source}-capture` };
    const updated = await tx.update(contacts).set({ avatarUrl: data, avatarSource: source, avatarCheckedAt: new Date(), updatedAt: new Date() }).where(and(
      eq(contacts.id, contact.id), query`${contacts.linkedinUrl} IS NOT DISTINCT FROM ${contact.linkedinUrl}`,
      query`${contacts.email} IS NOT DISTINCT FROM ${contact.email}`,
      eq(contacts.firstName, contact.firstName), eq(contacts.lastName, contact.lastName),
      isNull(contacts.archivedAt), query`nullif(trim(${contacts.avatarUrl}), '') IS NULL`,
    )).returning({ id: contacts.id });
    if (!updated.length) return false;
    await recordActivity(tx, { kind: "system", subjectType: "contact", subjectId: contact.id, actorUserId: input.actorUserId ?? null, title: `Profile photo saved from ${input.source === "apollo" ? "Apollo" : "LinkedIn"}`, body: `Profile: ${source.pageUrl}\nImage: ${imageUrl}` });
    return true;
  });
}
