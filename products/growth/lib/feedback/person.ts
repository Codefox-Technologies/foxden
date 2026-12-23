import { sql } from "drizzle-orm";
import { byContacts, byMailbox, notLeft, personOf } from "@/lib/compliance/people/kit";
import { tellManagers } from "@/lib/notifications/tell";
import { forgetReleasesOf, voidErased } from "@/lib/studio/corsac/releases";
import { ERASED_BELL, reachWords, withdrawnReach, type WithdrawnReach } from "./withdrawn";

/** Quotes of their words count by their contact, or by the speaker's address where no contact was made. */
export const feedbackPerson = personOf("Survey answers, quotes of their words, referrals and invitations", [
  {
    kind: "survey_answer",
    from: (s) => sql`FROM survey_answers a JOIN surveys sv ON sv.id = a.survey_id WHERE ${byContacts(sql`a.contact_id`, s)}`,
    at: sql`a.answered_at`,
    select: sql`sv.name AS survey, a.score, a.comment, a.latest`,
    order: sql`a.id`,
  },
  {
    kind: "survey_web_answer",
    from: (s) => sql`FROM survey_web_answers a JOIN surveys sv ON sv.id = a.survey_id WHERE ${byContacts(sql`a.contact_id`, s)}`,
    at: sql`a.answered_at`,
    select: sql`sv.name AS survey, a.via, a.score, a.choices, a.other_words, a.comment, a.path, a.device, a.joined_how`,
    order: sql`a.id`,
  },
  {
    kind: "pampas_survey_answer",
    from: (s) => sql`FROM pampas_survey_answers a JOIN surveys sv ON sv.id = a.survey_id WHERE ${byContacts(sql`a.contact_id`, s)}`,
    at: sql`a.submitted_at`,
    select: sql`sv.name AS survey, a.answers, a.score, a.band, a.via, a.joined_how`,
    order: sql`a.id`,
  },
  {
    kind: "known_handle",
    from: (s) => sql`FROM known_handles h WHERE ${byContacts(sql`h.contact_id`, s)}`,
    at: sql`h.made_at`,
    select: sql`h.campaign_id, h.journey_id, h.last_used_at`,
    order: sql`h.handle`,
  },
  {
    kind: "testimonial",
    from: (s) => sql`FROM testimonials t WHERE (${byContacts(sql`t.contact_id`, s)} OR (t.speaker_email IS NOT NULL AND ${byMailbox(sql`t.speaker_email`, s)}))`,
    at: sql`t.created_at`,
    select: sql`t.text AS words, t.author_name, t.shown_as, t.state, t.agreed_at, t.withdrawn_at`,
    order: sql`t.id`,
  },
  {
    kind: "referral_made",
    from: (s) => sql`FROM referrals r JOIN referral_programs p ON p.id = r.program_id WHERE ${byContacts(sql`r.referrer_id`, s)}`,
    at: sql`r.created_at`,
    select: sql`p.name AS programme, r.state, r.reward_words, r.counted_at`,
    order: sql`r.id`,
  },
  {
    kind: "referred_by",
    from: (s) => sql`FROM referrals r JOIN referral_programs p ON p.id = r.program_id WHERE ${byContacts(sql`r.friend_id`, s)}`,
    at: sql`r.created_at`,
    select: sql`p.name AS programme, r.state, r.friend_reward_words`,
    order: sql`r.id`,
  },
  {
    kind: "referral_invite",
    from: (s) => sql`FROM referral_invites i JOIN referral_programs p ON p.id = i.program_id WHERE i.email IS NOT NULL AND ${byMailbox(sql`i.email`, s)}`,
    at: sql`i.created_at`,
    select: sql`p.name AS programme, i.state, i.sent_at`,
    order: sql`i.id`,
  },
], {
  // An erase takes what is tied to no contact: a speaker's quote (with a withdrawal's whole reach first), its releases,
  // and an invitation naming the address, whose key stays so no referrer invites them again.
  async erase(tx, s, left) {
    const quotes = (await tx.execute(sql`SELECT t.id, t.words_key AS "wordsKey" FROM testimonials t WHERE t.contact_id IS NULL AND t.speaker_email IS NOT NULL AND ${byMailbox(sql`t.speaker_email`, s)}`)) as unknown as Array<{ id: string; wordsKey: string }>;
    const now = new Date();
    const all: WithdrawnReach = { hidden: [], holding: [], unscheduled: [], waiting: [], drafted: [], archive: [] };
    for (const q of quotes) {
      const r = await withdrawnReach(tx, q, now, { erase: true });
      for (const k of Object.keys(all) as Array<keyof WithdrawnReach>) for (const name of r[k]) if (!all[k].includes(name)) all[k].push(name);
    }
    const body = reachWords(all);
    if (body) await tellManagers(tx, { topic: "feedback", tone: "warning", title: ERASED_BELL, body, href: "/reviews" });
    // A contact Fennec manages, which the erase leaves, keeps its quote's release.
    const leftOnes = notLeft(left, { contact: sql`(SELECT t.contact_id FROM testimonials t WHERE t.id = r.testimonial_id)`, address: sql`r.signer_email` });
    const releases = await forgetReleasesOf(tx, { quoteIds: quotes.map((q) => q.id), signer: sql`${byMailbox(sql`r.signer_email`, s)} AND ${leftOnes}` });
    if (quotes.length) await tx.execute(sql`DELETE FROM testimonials WHERE id IN (${sql.join(quotes.map((q) => sql`${q.id}`), sql`, `)})`);
    const invites = (await tx.execute(sql`DELETE FROM referral_invites i WHERE i.email IS NOT NULL AND ${byMailbox(sql`i.email`, s)} RETURNING i.id`)) as unknown as Array<{ id: string }>;
    return { erased: quotes.length + invites.length + releases.length, after: releases.length ? (db) => voidErased(db, releases) : undefined };
  },
});
