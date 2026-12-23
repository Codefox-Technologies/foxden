import { type SQL, sql } from "drizzle-orm";
import { refreshCounts } from "@/lib/campaigns/counts";
import { applyReport } from "@/lib/mail/reports";
import type { SeedCtx } from "./ctx";
import { writeWelcomeJoiners } from "./journeys";
import { FRENCH_CONTACTS } from "./languages";

/**
 * A contact a sign-up made is dated with its first. A copy of a campaign that went before they joined is
 * taken out (only one nothing was recorded on); one that went after they confirmed the topic is written,
 * and the campaign's counts taken again from its rows. Run once every part has added its people and
 * before the story's dates. A second run changes nothing.
 */
/**
 * A contact (alias `c`) the story may date after a send began, so that send's copy to them is taken out
 * below. A send whose figures are fixed when it is seeded leaves them out.
 */
export const mayJoinLate = (): SQL => sql`(c.source IN ('form', 'guide') OR c.normalized_email IN ${FRENCH_CONTACTS.map((p) => p.email)})`;

export async function dateTheJoiners(ctx: SeedCtx): Promise<void> {
  const { db, topics } = ctx;
  await db.execute(sql`
    UPDATE contacts c SET created_at = f.at
    FROM (SELECT contact_id, min(created_at) AS at FROM form_signups GROUP BY contact_id) f
    WHERE c.id = f.contact_id AND c.source = 'form' AND c.created_at > f.at`);
  const french = sql`c.normalized_email IN ${FRENCH_CONTACTS.map((p) => p.email)}`;
  const joiner = sql`(c.source = 'form' OR ${french})`;
  // Who asked for a guide joined as they asked: a copy from a campaign that went before goes too. The
  // copies they would have had since are not written: with no opens on them, they would only thin the
  // sends' figures.
  const leaver = mayJoinLate();
  // A form joiner when they confirmed it, the French two as they were added.
  const joinedTopic = (topicId: SQL) => sql`coalesce(
    (SELECT min(f.confirmed_at) FROM form_signups f WHERE f.contact_id = c.id AND f.state = 'confirmed' AND ${topicId} = ANY(f.topic_ids)),
    CASE WHEN c.source <> 'form' THEN c.created_at END)`;
  // An open the readers' part recorded on such a copy goes with it; a copy with a click (a link's count)
  // stays.
  const beforeJoin = sql`m.id = r.campaign_id AND c.id = r.contact_id AND m.journey_version_id IS NULL AND m.started_at < c.created_at AND ${leaver}`;
  await db.execute(sql`
    DELETE FROM email_events e USING campaign_recipients r, campaigns m, contacts c
    WHERE e.campaign_id = r.campaign_id AND e.contact_id = r.contact_id AND ${beforeJoin} AND r.clicks = 0 AND e.type = 'open'`);
  const gone = (await db.execute(sql`
    DELETE FROM campaign_recipients r USING campaigns m, contacts c
    WHERE ${beforeJoin}
      AND NOT EXISTS (SELECT 1 FROM email_events e WHERE e.campaign_id = r.campaign_id AND e.contact_id = r.contact_id)
      AND NOT EXISTS (SELECT 1 FROM email_join_handles h WHERE h.campaign_id = r.campaign_id AND h.contact_id = r.contact_id)
      AND NOT EXISTS (SELECT 1 FROM known_handles h WHERE h.campaign_id = r.campaign_id AND h.contact_id = r.contact_id)
    RETURNING r.campaign_id`)) as unknown as Array<{ campaign_id: string }>;
  // Paced and varied by address, never a run's random id, so every database reads the same.
  const pace = sql`m.started_at + (abs(hashtext(c.normalized_email)) % 600) * interval '1 second'`;
  const added = (await db.execute(sql`
    INSERT INTO campaign_recipients (campaign_id, contact_id, email, state, attempts, allowance_taken, provider_message_id, queued_at, first_attempt_at, sent_at, updated_at, variant, first_provider)
    SELECT m.id, c.id, c.email, 'sent', 1, true, 'seed-' || m.id || '-' || c.id, m.started_at, ${pace}, ${pace}, ${pace},
      (SELECT r.variant FROM campaign_recipients r WHERE r.campaign_id = m.id AND NOT r.in_test AND r.variant IS NOT NULL ORDER BY md5(lower(r.email)) LIMIT 1),
      (SELECT r.first_provider FROM campaign_recipients r WHERE r.campaign_id = m.id AND r.first_provider IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT 1)
    FROM campaigns m
    JOIN subscriptions s ON s.topic_id = m.topic_id AND s.state = 'subscribed'
    JOIN contacts c ON c.id = s.contact_id AND c.archived_at IS NULL AND ${joiner}
    WHERE m.state = 'sent' AND m.audience = 'topic' AND m.journey_version_id IS NULL AND m.started_at < ${ctx.now.toISOString()}
      AND ${joinedTopic(sql`m.topic_id`)} < m.started_at
      AND NOT EXISTS (SELECT 1 FROM suppressions sup WHERE sup.normalized_email = c.normalized_email AND sup.removed_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM campaign_recipients r WHERE r.campaign_id = m.id AND r.contact_id = c.id)
    RETURNING campaign_id, contact_id, email, provider_message_id, sent_at`)) as unknown as Array<{ campaign_id: string; contact_id: string; email: string; provider_message_id: string; sent_at: string }>;
  for (const r of added) {
    await applyReport(db, { provider: "resend", type: "delivered", deliveryId: `seed_join_${r.campaign_id}_${r.contact_id}`, messageId: r.provider_message_id, tags: { app: "growth", email_type: "campaign", campaign_id: r.campaign_id, contact_id: r.contact_id }, to: [r.email], at: new Date(new Date(r.sent_at).getTime() + 20_000) });
  }
  for (const id of new Set([...gone, ...added].map((r) => r.campaign_id))) await refreshCounts(db, id);
  const welcome = (await db.execute(sql`
    SELECT c.id, c.email, ${joinedTopic(sql`${topics.newsletter}`)} AS at
    FROM contacts c JOIN subscriptions s ON s.contact_id = c.id AND s.topic_id = ${topics.newsletter} AND s.state = 'subscribed'
    WHERE ${joiner} AND c.archived_at IS NULL`)) as unknown as Array<{ id: string; email: string; at: string | null }>;
  await writeWelcomeJoiners(ctx, welcome.filter((r) => r.at).map((r) => ({ contactId: r.id, email: r.email, at: new Date(r.at!) })));
}
