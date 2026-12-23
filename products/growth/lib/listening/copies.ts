import { and, eq, inArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { campaignTranslations, campaigns, campaignVersions, journeys, journeyStepTranslations, journeyVersions, studioDrafts, templates } from "@/lib/db/schema";
import type { EmailDocument } from "@/lib/design/document";
import { BACK_TO_DRAFT } from "@/lib/campaigns/campaigns";
import { pauseCampaign } from "@/lib/campaigns/pausing";
import { slackEscape } from "@/lib/destinations/messages";
import { newId } from "@/lib/ids";
import { emailSteps, type JourneyDefinition } from "@/lib/journeys/definition";
import { pauseJourneyForCarrier } from "@/lib/journeys/selfpause";
import { carryStepTranslations } from "@/lib/journeys/step-translations";
import { JOURNEY_QUOTE_PAUSED } from "@/lib/journeys/words";
import { tellPerson } from "@/lib/notifications/tell";
import type { Db, DbOrTx } from "@/lib/db/client";

export interface SaidSource {
  id: string;
  title: string | null;
  words: string | null;
  authorName: string | null;
  authorHandle: string | null;
}

/** The one writer of this text, so it can be found again and taken out. */
export function saidOf(m: Omit<SaidSource, "id">, named = true): string | null {
  const who = named ? (m.authorName ?? (m.authorHandle ? (m.authorHandle.startsWith("@") ? m.authorHandle : `@${m.authorHandle}`) : null)) : null;
  const w = [m.title, m.words].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  if (!who && !w) return null;
  const cut = w.length > 200 ? `${w.slice(0, 199).trimEnd()}…` : w;
  return cut ? `${who ?? "Someone"} wrote "${cut}"` : `${who} wrote it`;
}

/**
 * Called before the rows go (or their words): forgetting an author, the keeping sweep and the recheck on deletion. A
 * post to Slack, Teams or a webhook that has not left Growth yet loses the same part. A copy that left Growth is not
 * here.
 */
export async function stripSaid(tx: DbOrTx, rows: readonly SaidSource[]): Promise<void> {
  // Named or not: a name past its own time was already left out when the copy was made, so either part goes.
  const said = rows.flatMap((m) => [...new Set([saidOf(m), saidOf(m, false)])].map((part) => ({ id: m.id, part }))).filter((x): x is { id: string; part: string } => !!x.part);
  if (!said.length) return;
  const ids = said.map((x) => x.id);
  const fired = new Set(
    (await tx.execute(sql`SELECT DISTINCT unnest(mention_ids) AS id FROM alert_firings WHERE mention_ids && ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::text[]`)).map((r) => String((r as { id: string }).id)),
  );
  const told = new Set(
    (await tx.execute(sql`SELECT DISTINCT href FROM inbox_notices WHERE href IN (${sql.join(ids.map((i) => sql`${`/inbox/${i}`}`), sql`, `)})`)).map((r) => String((r as { href: string }).href)),
  );
  for (const { id, part } of said) {
    const cut = `: ${part}`;
    if (fired.has(id)) await tx.execute(sql`UPDATE alert_firings SET sentence = replace(sentence, ${cut}, '') WHERE ${id} = ANY(mention_ids) AND strpos(sentence, ${cut}) > 0`);
    if (told.has(`/inbox/${id}`)) await tx.execute(sql`UPDATE inbox_notices SET title = replace(title, ${cut}, '') WHERE href = ${`/inbox/${id}`} AND strpos(title, ${cut}) > 0`);
    await stripPostBodies(tx, cut);
  }
}

/** A post's body holds the line as JSON text, and for Slack escaped as Slack reads it, so each form goes. */
export async function stripPostBodies(tx: DbOrTx, cut: string): Promise<void> {
  for (const form of new Set([cut, slackEscape(cut)].map((c) => JSON.stringify(c).slice(1, -1))))
    await tx.execute(sql`UPDATE destination_posts SET body = replace(body, ${form}, '') WHERE source = 'alert' AND body IS NOT NULL AND state <> 'posted' AND strpos(body, ${form}) > 0`);
}

/**
 * Every document Growth still holds unsent: journeys, the studio's drafts, campaigns not yet sent and templates. A
 * quote block goes whole. A scheduled or waiting campaign that loses one goes back to draft, since what a person
 * approved changed, and they are told; one sending is paused. Each is decided under a lock on its row.
 */
export async function stripQuotes(tx: DbOrTx, mentionIds: readonly string[]): Promise<number> {
  if (!mentionIds.length) return 0;
  const gone = new Set(mentionIds);
  const without = (doc: EmailDocument) => {
    const blocks = doc.blocks.filter((b) => !(b.type === "quote" && "mentionId" in b && typeof b.mentionId === "string" && gone.has(b.mentionId)));
    return blocks.length === doc.blocks.length ? null : { ...doc, blocks };
  };
  // Only the rows that name these mentions, so nothing quoting anyone else is locked or waited on. The id appears in a
  // document only as a quote block's mentionId.
  const named = (col: SQL | AnyColumn) => sql`(${col})::text LIKE ANY (ARRAY[${sql.join([...gone].map((id) => sql`${`%"${id}"%`}`), sql`, `)}]::text[])`;
  let n = 0;
  for (const d of await tx.select({ id: studioDrafts.id, document: studioDrafts.document }).from(studioDrafts).where(named(studioDrafts.document))) {
    // Only an email draft holds a document; the other kinds' guards keep no mention's quote.
    const doc = d.document ? without(d.document) : null;
    if (!doc) continue;
    await tx.update(studioDrafts).set({ document: doc }).where(eq(studioDrafts.id, d.id));
    n++;
  }
  for (const t of await tx.select({ id: templates.id, document: templates.document }).from(templates).where(named(templates.document))) {
    const doc = without(t.document);
    if (!doc) continue;
    await tx.update(templates).set({ document: doc, updatedAt: new Date() }).where(eq(templates.id, t.id));
    n++;
  }
  const live = inArray(campaigns.state, ["draft", "waiting", "scheduled", "sending", "paused"]);
  // A test of the email itself keeps versions B and C beside the campaign until its send freezes them into `frozen`.
  const keptVersion = sql`EXISTS (SELECT 1 FROM campaign_versions v WHERE v.campaign_id = ${campaigns.id} AND ${named(sql`v.document`)})`;
  // A translation quoting it, as a row or as frozen at a release or a start, is found the same way.
  const translated = sql`EXISTS (SELECT 1 FROM campaign_translations t WHERE t.campaign_id = ${campaigns.id} AND ${named(sql`t.document`)})`;
  const quotingRows = await tx.select({ id: campaigns.id, journeyId: campaigns.journeyId }).from(campaigns).where(and(live, sql`(${named(campaigns.document)} OR ${named(campaigns.frozen)} OR ${keptVersion} OR ${named(campaigns.releasedTranslations)} OR ${translated})`));
  const quoting = quotingRows.map((r) => r.id);
  // In its definition, in the translations its publish froze, or in a step translation.
  const versionQuotes = sql`(${named(journeyVersions.definition)} OR ${named(journeyVersions.frozenTranslations)} OR EXISTS (SELECT 1 FROM journey_step_translations s WHERE s.journey_version_id = ${journeyVersions.id} AND ${named(sql`s.document`)}))`;
  const journeyIds = [...new Set((await tx.select({ id: journeyVersions.journeyId }).from(journeyVersions).where(versionQuotes)).map((r) => r.id))].sort();
  // One order everywhere: the journey, then its carriers, as a person's Pause and Resume and a carrier's pause take
  // them; each in id order.
  const lockJourneys = [...new Set([...journeyIds, ...quotingRows.flatMap((r) => (r.journeyId ? [r.journeyId] : []))])].sort();
  if (lockJourneys.length) await tx.select({ id: journeys.id }).from(journeys).where(inArray(journeys.id, lockJourneys)).orderBy(journeys.id).for("update");
  const carriers = journeyIds.length ? (await tx.select({ id: campaigns.id }).from(campaigns).where(and(inArray(campaigns.journeyId, journeyIds), eq(campaigns.state, "sending")))).map((r) => r.id) : [];
  const toLock = [...new Set([...quoting, ...carriers])].sort();
  if (toLock.length) await tx.select({ id: campaigns.id }).from(campaigns).where(inArray(campaigns.id, toLock)).orderBy(campaigns.id).for("update");
  n += await stripJourneys(tx, journeyIds, versionQuotes, without, named);
  if (!quoting.length) return n;
  // Decided by its state now, under the lock taken above: a start that took the row first is seen as sending, never
  // sent back to draft under it.
  const unsent = await tx
    .select({ id: campaigns.id, name: campaigns.name, state: campaigns.state, document: campaigns.document, frozen: campaigns.frozen, releasedTranslations: campaigns.releasedTranslations, releasedBy: campaigns.releasedBy, askedBy: campaigns.askedBy })
    .from(campaigns)
    .where(and(inArray(campaigns.id, quoting), live))
    .orderBy(campaigns.id);
  for (const c of unsent) {
    const doc = without(c.document);
    // A started send sends what is left from what it froze: that copy loses it too.
    const frozenDoc = c.frozen?.document ? without(c.frozen.document) : null;
    const frozenVersions = c.frozen?.versions?.map((v) => ({ ...v, document: without(v.document) ?? v.document }));
    const versionsChanged = !!c.frozen?.versions?.some((v, i) => frozenVersions![i]!.document !== v.document);
    const kept = await tx.select().from(campaignVersions).where(eq(campaignVersions.campaignId, c.id)).for("update");
    const keptStripped = kept.flatMap((v) => {
      const d = without(v.document);
      return d ? [{ version: v.version, document: d }] : [];
    });
    const rows = await tx.select({ id: campaignTranslations.id, document: campaignTranslations.document }).from(campaignTranslations).where(eq(campaignTranslations.campaignId, c.id)).for("update");
    const rowsStripped = rows.flatMap((r) => {
      const d = without(r.document);
      return d ? [{ id: r.id, document: d }] : [];
    });
    const released = strippedByLanguage(c.releasedTranslations, without);
    const frozenTranslations = strippedByLanguage(c.frozen?.translations, without);
    if (!doc && !frozenDoc && !versionsChanged && !keptStripped.length && !rowsStripped.length && !released && !frozenTranslations) continue;
    // Only translation rows changed, none of what rides: the campaign is neither unscheduled nor paused.
    const ridesChanged = !!(doc || frozenDoc || versionsChanged || keptStripped.length || released || frozenTranslations);
    const back = c.state === "scheduled" && ridesChanged;
    // What a person was asked to let go changed, so the ask is forgotten.
    const asked = c.state === "waiting";
    // A batch under way holds the copy it read when it began, so the send is paused (it stops at the next hand-over) and
    // goes on from the stripped copy when a person resumes it.
    const sending = c.state === "sending" && ridesChanged;
    const [done] = await tx
      .update(campaigns)
      .set({
        ...(doc ? { document: doc } : {}),
        ...(frozenDoc || versionsChanged || frozenTranslations
          ? { frozen: { ...c.frozen!, document: frozenDoc ?? c.frozen!.document, ...(versionsChanged ? { versions: frozenVersions } : {}), ...(frozenTranslations ? { translations: frozenTranslations } : {}) } }
          : {}),
        ...(released ? { releasedTranslations: released } : {}),
        updatedAt: new Date(),
        // What its release froze goes with it: the next release freezes the stripped rows again.
        ...(back ? { state: "draft" as const, stage: "check" as const, scheduledAt: null, releasedBy: null, releasedTranslations: null } : {}),
        ...(asked ? BACK_TO_DRAFT : {}),
      })
      .where(and(eq(campaigns.id, c.id), eq(campaigns.state, c.state)))
      .returning({ id: campaigns.id });
    if (!done) continue;
    for (const v of keptStripped) await tx.update(campaignVersions).set({ document: v.document, updatedAt: new Date() }).where(and(eq(campaignVersions.campaignId, c.id), eq(campaignVersions.version, v.version)));
    for (const r of rowsStripped) await tx.update(campaignTranslations).set({ document: r.document, updatedAt: new Date() }).where(eq(campaignTranslations.id, r.id));
    if (sending) await pauseCampaign(tx as unknown as Db, c.id, { reason: "blocked", detail: QUOTE_PAUSED }, new Date());
    const told = back || sending ? c.releasedBy : asked ? c.askedBy : null;
    if (told) await tellPerson(tx, told, { topic: "trouble", tone: "warning", title: sending ? QUOTE_PAUSED_TITLE(c.name) : QUOTE_GONE(c.name), href: `/campaigns/${c.id}`, groupKey: null });
    n++;
  }
  return n;
}

/**
 * Every version that can still send, in place, so no carrier, round or stayer freezes the quote again. A waiting
 * version goes back to draft with its ask forgotten. A started journey whose live version held the quote pauses, and
 * goes on only once a person publishes.
 */
async function stripJourneys(tx: DbOrTx, ids: readonly string[], quoting: SQL, without: (doc: EmailDocument) => EmailDocument | null, named: (col: SQL | AnyColumn) => SQL): Promise<number> {
  if (!ids.length) return 0;
  const now = new Date();
  let n = 0;
  for (const journeyId of ids) {
    const [j] = await tx.select().from(journeys).where(eq(journeys.id, journeyId)).for("update").limit(1);
    if (!j || j.state === "archived") continue;
    const versions = await tx.select().from(journeyVersions).where(and(eq(journeyVersions.journeyId, journeyId), quoting)).orderBy(journeyVersions.number).for("update");
    let liveStripped: JourneyDefinition | null = null;
    let livePublisher: string | null = null;
    for (const v of versions) {
      const definition = structuredClone(v.definition);
      let changed = false;
      for (const step of emailSteps(definition)) {
        const doc = without(step.document);
        if (doc) {
          step.document = doc;
          changed = true;
        }
      }
      let frozenTranslations: typeof v.frozenTranslations = null;
      for (const [stepId, byLanguage] of Object.entries(v.frozenTranslations ?? {})) {
        const stripped = strippedByLanguage(byLanguage, without);
        if (stripped) (frozenTranslations ??= { ...v.frozenTranslations })[stepId] = stripped;
      }
      if (frozenTranslations) changed = true;
      const sends = changed;
      if (v.state === "draft" || v.state === "waiting" || v.state === "live") {
        const rows = await tx.select({ id: journeyStepTranslations.id, document: journeyStepTranslations.document }).from(journeyStepTranslations).where(and(eq(journeyStepTranslations.journeyVersionId, v.id), named(journeyStepTranslations.document))).for("update");
        for (const r of rows) {
          const d = without(r.document);
          if (!d) continue;
          await tx.update(journeyStepTranslations).set({ document: d, updatedAt: now }).where(eq(journeyStepTranslations.id, r.id));
          changed = true;
        }
      }
      if (!changed) continue;
      const asked = v.state === "waiting";
      await tx
        .update(journeyVersions)
        .set({ definition, ...(frozenTranslations ? { frozenTranslations } : {}), revision: v.revision + 1, updatedAt: now, ...(asked ? { state: "draft" as const, askKind: null, askedBy: null, askedAt: null, askNote: null, askMove: null } : {}) })
        .where(and(eq(journeyVersions.id, v.id), eq(journeyVersions.state, v.state)));
      if (asked && v.askedBy) await tellPerson(tx, v.askedBy, { topic: "trouble", tone: "warning", title: JOURNEY_ASK_GONE(j.name), href: `/journeys/${j.id}`, groupKey: null });
      // A translation row on a live version never sends; its frozen ones do.
      if (v.state === "live" && sends) {
        liveStripped = definition;
        livePublisher = v.publishedBy;
      }
      n++;
    }
    if (!liveStripped) continue;
    // A pause it already had (a person's, with who and why) is kept as it was. The live version stripped is recorded, and
    // `resumeJourney` waits for a person to publish another: a version compared, never two clocks.
    await pauseJourneyForCarrier(tx, journeyId, "blocked", JOURNEY_QUOTE_PAUSED, now);
    await tx.update(journeys).set({ quoteHeldVersion: j.liveVersionId, updatedAt: now }).where(eq(journeys.id, journeyId));
    if (!j.draftVersionId) {
      const [last] = await tx.select({ number: journeyVersions.number }).from(journeyVersions).where(eq(journeyVersions.journeyId, journeyId)).orderBy(sql`${journeyVersions.number} DESC`).limit(1);
      const [made] = await tx
        .insert(journeyVersions)
        .values({ id: newId("jvr"), journeyId, number: (last?.number ?? 0) + 1, state: "draft", definition: liveStripped, topicId: liveStripped.topic_id, createdAt: now, updatedAt: now })
        .returning({ id: journeyVersions.id });
      await tx.update(journeys).set({ draftVersionId: made!.id, updatedAt: now }).where(eq(journeys.id, journeyId));
      // Its email translations (already without the quote, above) come with it.
      if (j.liveVersionId) await carryStepTranslations(tx, j.liveVersionId, made!.id, now);
    }
    if (livePublisher) await tellPerson(tx, livePublisher, { topic: "trouble", tone: "warning", title: JOURNEY_LIVE_GONE(j.name), href: `/journeys/${j.id}`, groupKey: null });
  }
  return n;
}

/** Null when none held it. */
function strippedByLanguage<T extends { document: EmailDocument }>(by: Record<string, T> | null | undefined, without: (doc: EmailDocument) => EmailDocument | null): Record<string, T> | null {
  if (!by) return null;
  let changed = false;
  const out: Record<string, T> = {};
  for (const [language, t] of Object.entries(by)) {
    const d = without(t.document);
    if (d) changed = true;
    out[language] = d ? { ...t, document: d } : t;
  }
  return changed ? out : null;
}

const JOURNEY_LIVE_GONE =(name: string) => `${name} paused: a quote of someone who is no longer kept was taken out of its emails. Check the draft without it and publish it to go on.`;
const JOURNEY_ASK_GONE = (name: string) => `${name} went back to draft: a quote of someone who is no longer kept was taken out of the change you asked for. Check it and ask again.`;

const QUOTE_PAUSED = "A quote of someone who is no longer kept was taken out of what it still has to send. Check it, then resume it.";
const QUOTE_PAUSED_TITLE = (name: string) => `${name} paused: a quote of someone who is no longer kept was taken out of what it still has to send. Check it and resume it.`;

const QUOTE_GONE = (name: string) => `${name} went back to draft: a quote of someone who is no longer kept was taken out. Check it and release it again.`;

/**
 * In the caller's transaction, with the rows it deletes or clears. Blog post drafts need nothing here: their guard
 * drops any text holding a mention's words or its author's name.
 */
export async function stripCopies(tx: DbOrTx, rows: readonly SaidSource[]): Promise<void> {
  if (!rows.length) return;
  await stripSaid(tx, rows);
  await stripQuotes(tx, rows.map((r) => r.id));
}
