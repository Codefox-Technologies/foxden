import { desc, eq, sql } from "drizzle-orm";
import { formSignups, forms, pageSignups, postSignups, referrals, signupJoins, siteVisits } from "@/lib/db/schema";
import type { SignupHooks } from "@/lib/forms/hooks";
import { joinVisitor } from "./join-handles";
import { recordTouch } from "./touches";

export const VISITOR_FIELD = "_gv";
const VISITOR = /^[A-Za-z0-9]{22}$/;

/**
 * A sign-up from a remembered browser (`_gv`) joins that browser to the contact only once the sign-up is proven, so
 * an address typed by someone else never joins their browser to its owner: it waits in `signup_joins`. On a single
 * opt-in form it joins at once only the contact the sign-up itself made; for a contact that was already here it waits
 * for the owner's press on the link of the email that names this sign-up (`proven`), and goes if the week runs out
 * first (`lapsed`). A click in any other email proves nothing.
 */
export const revenueSignupHooks: SignupHooks = {
  async recorded(tx, s) {
    const raw = s.values.get(VISITOR_FIELD);
    const visitor = typeof raw === "string" && VISITOR.test(raw) ? raw : null;
    const [row] = await tx.select({ state: formSignups.state }).from(formSignups).where(eq(formSignups.id, s.signupId)).limit(1);
    await tx.insert(signupJoins).values({ signupId: s.signupId, visitorId: visitor, made: s.made, pending: row?.state !== "confirmed" }).onConflictDoNothing();
  },
  async confirmed(tx, c) {
    const [waiting] = await tx.select().from(signupJoins).where(eq(signupJoins.signupId, c.signupId)).limit(1);
    if (!waiting) return;
    // A browser for a contact that was already here, on a sign-up nobody proved yet: it waits for the proof.
    const waits = waiting.visitorId !== null && !c.proven && !waiting.made;
    if (!waits) await tx.delete(signupJoins).where(eq(signupJoins.signupId, c.signupId));
    const [s] = await tx
      .select({ contactId: formSignups.contactId, formId: formSignups.formId, formName: forms.name, at: formSignups.createdAt })
      .from(formSignups)
      .innerJoin(forms, eq(forms.id, formSignups.formId))
      .where(eq(formSignups.id, c.signupId))
      .limit(1);
    if (!s?.contactId) return;
    const visitor = waiting.visitorId;
    // Proven by the address's owner, or a contact this very sign-up made: the browser is theirs.
    if (visitor && (c.proven || waiting.made)) await joinVisitor(tx, visitor, s.contactId, "signup", c.now);
    const [referral] = await tx.select({ programId: referrals.programId }).from(referrals).where(eq(referrals.signupId, c.signupId)).limit(1);
    const [page] = await tx.select({ pageId: pageSignups.pageId }).from(pageSignups).where(eq(pageSignups.signupId, c.signupId)).limit(1);
    // Or the blog post whose form it was made on (the blog's own note, read only).
    const [post] = page ? [] : await tx.select({ postId: postSignups.postId }).from(postSignups).where(eq(postSignups.signupId, c.signupId)).limit(1);
    // The visit the sign-up was made in: this browser's latest around the sign-up, when it is the contact's now.
    const [visit] = visitor
      ? await tx
          .select({ id: siteVisits.id, source: siteVisits.source, medium: siteVisits.medium, campaign: siteVisits.campaign, content: siteVisits.content, term: siteVisits.term, referrerHost: siteVisits.referrerHost, clickKind: siteVisits.clickKind })
          .from(siteVisits)
          .where(sql`${siteVisits.visitorId} = ${visitor} AND ${siteVisits.contactId} = ${s.contactId} AND ${siteVisits.lastAt} > ${new Date(s.at.getTime() - 30 * 60_000).toISOString()}::timestamptz`)
          .orderBy(desc(siteVisits.lastAt))
          .limit(1)
      : [];
    await recordTouch(tx, {
      contactId: s.contactId,
      at: s.at,
      kind: referral ? "referral" : "signup",
      ...(visit ? { source: visit.source, medium: visit.medium, campaign: visit.campaign, content: visit.content, term: visit.term, referrerHost: visit.referrerHost, clickKind: visit.clickKind } : {}),
      objectKind: referral ? "referral_program" : "form",
      objectId: referral ? referral.programId : s.formId,
      visitId: visit?.id ?? null,
      detail: { form: s.formName, ...(page ? { page: page.pageId } : {}), ...(post ? { post: post.postId } : {}) },
      origin: `signup:${c.signupId}`,
    });
  },
  async waiting(dbx, signupId) {
    const [row] = await dbx.select({ visitorId: signupJoins.visitorId }).from(signupJoins).where(eq(signupJoins.signupId, signupId)).limit(1);
    return Boolean(row?.visitorId);
  },
  async mailLines(dbx, signupId) {
    // Only for a single opt-in sign-up's proof email: a confirming form joins the browser on its own confirmation.
    const [row] = await dbx
      .select({ visitorId: signupJoins.visitorId, made: signupJoins.made, state: formSignups.state })
      .from(signupJoins)
      .innerJoin(formSignups, eq(formSignups.id, signupJoins.signupId))
      .where(eq(signupJoins.signupId, signupId))
      .limit(1);
    return row?.visitorId && !row.made && row.state === "confirmed" ? ["It also connects your visits to our website, from the browser the sign-up was made on, to you."] : [];
  },
  async proven(tx, p) {
    const [waiting] = await tx.delete(signupJoins).where(eq(signupJoins.signupId, p.signupId)).returning();
    if (!waiting?.visitorId) return;
    const [s] = await tx.select({ contactId: formSignups.contactId }).from(formSignups).where(eq(formSignups.id, p.signupId)).limit(1);
    if (s) await joinVisitor(tx, waiting.visitorId, s.contactId, "signup", p.now);
  },
  async lapsed(tx, p) {
    await tx.delete(signupJoins).where(eq(signupJoins.signupId, p.signupId));
  },
};
