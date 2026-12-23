import { and, eq, isNull, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { contacts, formSignups, pages, pageSignups, pageTests, pageTestVariants } from "@/lib/db/schema";
import { languagesNow } from "@/lib/languages/now";
import type { SignupHooks } from "@/lib/forms/hooks";
import { PAMPAS_FORM_FIELD } from "@/lib/forms/pampas";
import { VARIANT_FIELD } from "./assignment";
import { pageShowingForm } from "./showing";
import { utcDay } from "./visits";

async function runningVariant(tx: Tx, raw: FormDataEntryValue | null, pageId: string): Promise<string | null> {
  if (typeof raw !== "string" || !/^ptv_[0-9A-Za-z]{16}$/.test(raw)) return null;
  const [row] = await tx
    .select({ id: pageTestVariants.id })
    .from(pageTestVariants)
    .innerJoin(pageTests, eq(pageTests.id, pageTestVariants.testId))
    .where(and(eq(pageTestVariants.id, raw), eq(pageTests.pageId, pageId), eq(pageTests.state, "running")))
    .limit(1);
  return row?.id ?? null;
}

/** The page is checked again here: a post that names a page not showing this form is noted nowhere. */
export const pagesSignupHooks: SignupHooks = {
  async recorded(tx, s) {
    const raw = s.values.get(PAMPAS_FORM_FIELD);
    if (typeof raw === "string") {
      let from: unknown = null;
      try {
        from = JSON.parse(raw);
      } catch {
        from = null;
      }
      if (from && typeof from === "object") {
        const { pampas_form, response_id } = from as { pampas_form?: unknown; response_id?: unknown };
        await tx
          .update(formSignups)
          .set({ evidence: sql`${formSignups.evidence} || ${JSON.stringify({ via: "pampas", pampas_form, response_id })}::jsonb` })
          .where(eq(formSignups.id, s.signupId));
      }
    }
    if (s.page !== "page") return;
    const shown = await pageShowingForm(tx, s.values.get("page"), s.form.id);
    if (!shown) return;
    // One that is not this page's, or whose test is no longer running, counts the sign-up for the page alone.
    const variantId = await runningVariant(tx, s.values.get(VARIANT_FIELD), shown.pageId);
    await tx.insert(pageSignups).values({ signupId: s.signupId, pageId: shown.pageId, createdAt: s.now, variantId }).onConflictDoNothing();
    if (variantId) {
      await tx.execute(sql`
        INSERT INTO page_test_days (test_id, variant_id, day, signups)
        SELECT test_id, id, ${utcDay(s.now)}, 1 FROM page_test_variants WHERE id = ${variantId}
        ON CONFLICT (variant_id, day) DO UPDATE SET signups = page_test_days.signups + 1`);
    }
    await tx
      .update(formSignups)
      .set({ evidence: sql`${formSignups.evidence} || ${JSON.stringify({ page_id: shown.pageId })}::jsonb` })
      .where(eq(formSignups.id, s.signupId));
    if (s.made) await languageFromPage(tx, s.contactId, shown.pageId);
  },
  async confirmed(tx, s) {
    // An address already here takes the page's language only once its owner proved it, and only when they never said one.
    if (!s.proven || s.made) return;
    const [row] = await tx.select({ pageId: pageSignups.pageId, contactId: formSignups.contactId }).from(pageSignups).innerJoin(formSignups, eq(formSignups.id, pageSignups.signupId)).where(eq(pageSignups.signupId, s.signupId)).limit(1);
    if (row?.contactId) await languageFromPage(tx, row.contactId, row.pageId);
  },
};

/** A page in the default language alone says nothing more than the default, so nothing is written: never a guess. */
async function languageFromPage(tx: Tx, contactId: string, pageId: string): Promise<void> {
  const [page] = await tx.select({ language: pages.language, translationOf: pages.translationOf }).from(pages).where(eq(pages.id, pageId)).limit(1);
  if (!page) return;
  const grouped = page.translationOf !== null || (await tx.select({ id: pages.id }).from(pages).where(eq(pages.translationOf, pageId)).limit(1)).length > 0;
  if (!grouped && page.language === (await languagesNow(tx)).default) return;
  await tx.update(contacts).set({ language: page.language }).where(and(eq(contacts.id, contactId), isNull(contacts.language)));
}
