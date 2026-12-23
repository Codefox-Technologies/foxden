import { and, eq, isNull, sql } from "drizzle-orm";
import { createContact } from "@/lib/audience/contacts";
import { createPostTranslation } from "@/lib/blog/translations";
import { setCampaignTranslation, setCampaignTranslationReady, translationVersion } from "@/lib/campaigns/translations";
import { blogPosts, blogPostVersions, campaignTranslations, campaigns, contacts, pages } from "@/lib/db/schema";
import { setFooterWords } from "@/lib/languages/footer";
import { setLanguages } from "@/lib/languages/languages";
import { readLanguages } from "@/lib/languages/now";
import { pageFingerprint } from "@/lib/pages/fingerprint";
import { getPage, updatePage } from "@/lib/pages/pages";
import { publishPage } from "@/lib/pages/publish";
import { createPageTranslation } from "@/lib/pages/translations";
import type { EmailDocument } from "@/lib/design/document";
import type { SeedCtx } from "./ctx";

/** Run after the areas before it, idempotent. */
export const FRENCH_CONTACTS = [
  { email: "yann.le-goff@port-de-brest.example", firstName: "Yann", lastName: "Le Goff", company: "Port de Brest", daysAgo: 8 },
  { email: "maelle.kerjean@ports-bretagne.example", firstName: "Maëlle", lastName: "Kerjean", company: "Ports de Bretagne", daysAgo: 4 },
];

const refusedIn = (what: string, v: unknown): void => {
  if (v && typeof v === "object" && "error" in v) throw new Error(`seed: languages: ${what}: ${(v as { error: string }).error}`);
};

/** Per source over its twelve days live: 76 in all. */
export const FRENCH_VIEWS: ReadonlyArray<[string, readonly number[]]> = [
  ["newsletter", [0, 9, 6, 4, 3, 2, 2, 1, 1, 1, 0, 1]],
  ["linkedin.com", [0, 0, 0, 0, 5, 4, 3, 2, 1, 1, 1, 0]],
  ["direct", [2, 3, 2, 3, 2, 3, 2, 3, 2, 2, 3, 2]],
];

/** Live an hour after it was made. Once: it runs as the page is made. */
async function frenchViews({ db, now }: SeedCtx, pageId: string): Promise<void> {
  const DAY = 86_400_000;
  const made = new Date(now.getTime() - 12 * DAY);
  const live = new Date(made.getTime() + 3_600_000);
  await db.execute(sql`UPDATE page_versions SET made_at = ${made.toISOString()}::timestamptz, published_at = CASE WHEN published_at IS NULL THEN NULL ELSE ${live.toISOString()}::timestamptz END WHERE page_id = ${pageId}`);
  await db.update(pages).set({ createdAt: made, updatedAt: live, publishedAt: live }).where(eq(pages.id, pageId));
  for (const [source, perDay] of FRENCH_VIEWS) {
    for (const [i, views] of perDay.entries()) {
      if (!views) continue;
      const day = new Date(now.getTime() - (11 - i) * DAY).toISOString().slice(0, 10);
      await db.execute(sql`INSERT INTO page_visits (page_id, day, source, views) VALUES (${pageId}, ${day}, ${source}, ${views}) ON CONFLICT (page_id, day, source) DO NOTHING`);
    }
  }
}

export async function seedLanguages(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, topics } = ctx;
  if (!(await readLanguages(db)).on.includes("fr")) refusedIn("French on", await setLanguages(db, tamsin, { add: "fr" }));
  for (const { daysAgo, ...person } of FRENCH_CONTACTS) {
    const [found] = await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.normalizedEmail, person.email)).limit(1);
    if (found) continue;
    refusedIn(person.email, await createContact(db, tamsin, { ...person, language: "fr", subscribe: { topicId: topics.newsletter, basis: "consent", note: "Signed up on the French spring open day page" } }, "screen"));
    // After the French page went live. Their consent is dated only where the preview dates every added
    // contact's (its owner-only fixes): the history is not the app's to rewrite.
    const joined = new Date(ctx.now.getTime() - daysAgo * 86_400_000 - 2 * 3_600_000).toISOString();
    await db.execute(sql`UPDATE contacts SET created_at = ${joined}, updated_at = ${joined} WHERE normalized_email = ${person.email}`);
  }
  refusedIn("French footer words", await setFooterWords(db, tamsin, { language: "fr", why: "Vous recevez cet e-mail car vous vous êtes inscrit aux nouvelles de Larkmoor.", unsubscribe: "Se désabonner" }));

  const [base] = await db.select().from(pages).where(and(eq(pages.slug, "spring-open-day"), isNull(pages.domainId), isNull(pages.translationOf))).limit(1);
  const [haveFr] = base ? await db.select({ id: pages.id }).from(pages).where(and(eq(pages.translationOf, base.id), eq(pages.language, "fr"))).limit(1) : [];
  if (base && !haveFr) {
    const fr = await createPageTranslation(db, tamsin, { pageId: base.id, language: "fr" });
    refusedIn("the French page", fr);
    if (!("error" in fr)) {
      const blocks = fr.draft.blocks.map((b) => (b.type === "hero" ? { ...b, heading: "Journée portes ouvertes de printemps", text: "Jeudi 19 mars, de 10 h à 16 h, à la salle d'exposition." } : b));
      refusedIn("the French page's words", await updatePage(db, tamsin, fr.id, { document: { ...fr.draft, blocks, settings: { ...fr.draft.settings, title: "Journée portes ouvertes de printemps" } } }));
      if (base.liveVersionId) {
        refusedIn("the French page live", await publishPage(db, tamsin, fr.id, { via: "screen", fingerprint: pageFingerprint((await getPage(db, fr.id))!) }));
        await frenchViews(ctx, fr.id);
      }
    }
  }

  // A French draft made before its base last went live: it reads stale.
  const [post] = await db.select().from(blogPosts).where(and(eq(blogPosts.slug, "narrow-aisle-layout"), isNull(blogPosts.translationOf))).limit(1);
  const [havePostFr] = post ? await db.select({ id: blogPosts.id }).from(blogPosts).where(and(eq(blogPosts.translationOf, post.id), eq(blogPosts.language, "fr"))).limit(1) : [];
  if (post && !havePostFr) {
    const fr = await createPostTranslation(db, tamsin, { postId: post.id, language: "fr" });
    refusedIn("the French post", fr);
    if (!("error" in fr) && post.liveVersionId) {
      const [live] = await db.select({ madeAt: blogPostVersions.madeAt }).from(blogPostVersions).where(eq(blogPostVersions.id, post.liveVersionId)).limit(1);
      if (live) await db.update(blogPosts).set({ createdAt: new Date(live.madeAt.getTime() - 3 * 86_400_000) }).where(eq(blogPosts.id, fr.id));
    }
  }

  const [december] = await db.select({ id: campaigns.id, state: campaigns.state, document: campaigns.document }).from(campaigns).where(eq(campaigns.name, "December newsletter")).limit(1);
  const [haveMail] = december ? await db.select({ id: campaignTranslations.id }).from(campaignTranslations).where(and(eq(campaignTranslations.campaignId, december.id), eq(campaignTranslations.language, "fr"))).limit(1) : [];
  if (december && december.state === "draft" && !haveMail) {
    const french: EmailDocument = {
      ...december.document,
      settings: { ...december.document.settings, preheader: "Rayonnages pour chambres froides, ce mois-ci seulement." },
      blocks: december.document.blocks.map((b) =>
        b.type === "image"
          ? { ...b, alt: "Rayonnages dans une chambre froide" }
          : b.type === "text" && b.id === "dectxt01"
            ? { ...b, content: { type: "doc" as const, content: [{ type: "paragraph" as const, content: [{ type: "text" as const, text: "Nos offres de rayonnages pour décembre." }] }] } }
            : b,
      ),
    };
    const made = await setCampaignTranslation(db, tamsin, { campaignId: december.id, language: "fr", from: "copy", subject: "Les offres de rayonnages de décembre", document: french }, "screen");
    refusedIn("the French email", made);
    if (!("error" in made)) refusedIn("the French email ready", await setCampaignTranslationReady(db, tamsin, { campaignId: december.id, language: "fr", ready: true, version: translationVersion(made) }, "screen"));
  }
}
