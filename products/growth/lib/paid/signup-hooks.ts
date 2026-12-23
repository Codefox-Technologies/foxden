import { eq, lt, sql } from "drizzle-orm";
import type { Db, Tx } from "@/lib/db/client";
import { adClicks, adPermissions, adSettings, adSignupWaits, type AdsEvidence, type AdsNamed, type WaitingClick } from "@/lib/db/schema";
import type { SignupHooks, SignupRecorded } from "@/lib/forms/hooks";
import { newId } from "@/lib/ids";
import { ADS_TICK, clicksPosted, PLATFORM_OF_CLICK } from "./clicks";
import { NAMED_OF, recordAdsPermission } from "./permission";
import { questionOfVersion } from "./question";

// A blog post is a page Growth serves; the loader's form and pop-up are on the company's own website.
const CLICK_SOURCE = { hosted: "hosted", embed: "embed", site: "site", page: "page", pampas: "pampas", post: "page", script: "site", popup: "site" } as const;

async function clickSettings(tx: Tx): Promise<{ yesOnly: boolean; namedOnly: boolean }> {
  const [row] = await tx.select({ yesOnly: adSettings.clickIdsYesOnly, namedOnly: adSettings.yesNamesOnly }).from(adSettings).where(eq(adSettings.id, "default")).limit(1);
  return { yesOnly: row?.yesOnly ?? false, namedOnly: row?.namedOnly ?? false };
}

/**
 * The click ids a sign-up may keep while it waits: all of them beside a tick (the confirmation decides); otherwise
 * none beside a privacy signal or a recorded no, and, with "only for people who said yes" on, only for a person whose
 * yes is already on record.
 */
async function clicksKept(tx: Tx, contactId: string, ticked: boolean, gpc: boolean, clicks: WaitingClick[]): Promise<WaitingClick[]> {
  if (ticked || !clicks.length) return clicks;
  if (gpc || !(await reachable(tx, contactId))) return [];
  const [now] = await tx.select({ answer: adPermissions.answer }).from(adPermissions).where(eq(adPermissions.contactId, contactId)).limit(1);
  if (now?.answer === "no") return [];
  return (await clickSettings(tx)).yesOnly && now?.answer !== "yes" ? [] : clicks;
}

/**
 * A contact no conversion could ever be sent for: archived, or with a live entry on the do-not-mail list. Their click
 * ids are never kept, under every setting.
 */
async function reachable(tx: Tx, contactId: string): Promise<boolean> {
  const rows = await tx.execute<{ ok: boolean }>(sql`
    SELECT c.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.normalized_email = c.normalized_email AND s.removed_at IS NULL) AS ok
    FROM contacts c WHERE c.id = ${contactId}`);
  return [...rows][0]?.ok === true;
}

/** A wait outlives its sign-up's confirmation link (a week) by a day, then the housekeeping deletes it. */
export const WAIT_KEEP_DAYS = 8;

export const paidSignupHooks: SignupHooks = {
  async before(tx, s) {
    const ticked = s.form.asksAds && s.values.get(ADS_TICK.name) === ADS_TICK.value;
    // A privacy signal with no tick is a no, recorded at once: a no never waits on a confirmation.
    if (!ticked && s.gpc) await recordAdsPermission(tx, [{ contactId: s.contactId, answer: "no", source: "gpc", evidence: { form_id: s.form.id } }]);
    // A tick, or click ids of a person already allowed, are the area's to record, from a person on every topic already too.
    const record = ticked || (await clicksKept(tx, s.contactId, false, s.gpc, clicksPosted(s.values, s.now))).length > 0;
    if (!ticked) return { record };
    const [now] = await tx.select({ answer: adPermissions.answer }).from(adPermissions).where(eq(adPermissions.contactId, s.contactId)).limit(1);
    return { record, confirmBecause: now?.answer === "no" ? "ads_no" : null };
  },

  async mailLines(dbx, signupId) {
    const [wait] = await dbx.select({ contactId: adSignupWaits.contactId, answer: adSignupWaits.answer, evidence: adSignupWaits.evidence, clicks: adSignupWaits.clicks }).from(adSignupWaits).where(eq(adSignupWaits.signupId, signupId)).limit(1);
    const words = typeof wait?.evidence.words === "string" ? wait.evidence.words : null;
    if (wait?.answer === "yes" && words) return [`It also says yes to ads, in these words: “${words}”`];
    if (!wait?.answer && wait?.clicks.length) {
      const [now] = await dbx.select({ answer: adPermissions.answer }).from(adPermissions).where(eq(adPermissions.contactId, wait.contactId)).limit(1);
      if (now?.answer === "yes") return ["It also keeps which ad brought you here, as you said yes to ads before."];
      // Kept for everyone who has not said no, unless the workspace keeps them only beside a yes.
      const [row] = await dbx.select({ yesOnly: adSettings.clickIdsYesOnly }).from(adSettings).where(eq(adSettings.id, "default")).limit(1);
      if (!row?.yesOnly && now?.answer !== "no") return ["It also keeps which ad brought you here."];
    }
    return [];
  },

  async recorded(tx, s) {
    await recordWait(tx, s, false);
  },

  // A later post while the open sign-up's proof waits: its ads yes waits beside the open sign-up, for the same link.
  async recordedAgain(tx, s) {
    await recordWait(tx, s, true);
  },


  async confirmed(tx, s) {
    // A single opt-in sign-up proves nothing: a yes, and click ids on a contact that was already here, wait for the
    // owner's press on the link that names the sign-up (`proven`). A contact this sign-up made, with no answer, keeps
    // its click ids at once: nothing of anyone else's is on it.
    if (s.proven) return releaseWait(tx, s.signupId);
    if (!s.made) return;
    const [wait] = await tx.select({ answer: adSignupWaits.answer }).from(adSignupWaits).where(eq(adSignupWaits.signupId, s.signupId)).limit(1);
    if (wait && !wait.answer) await releaseWait(tx, s.signupId);
  },

  async waiting(dbx, signupId) {
    const [wait] = await dbx.select({ id: adSignupWaits.signupId }).from(adSignupWaits).where(eq(adSignupWaits.signupId, signupId)).limit(1);
    return Boolean(wait);
  },

  async proven(tx, p) {
    await releaseWait(tx, p.signupId);
  },

  async lapsed(tx, p) {
    await tx.delete(adSignupWaits).where(eq(adSignupWaits.signupId, p.signupId));
  },
};

/** A later post on a sign-up whose proof still waits (`again`) adds only a yes, never click ids or anything else. */
async function recordWait(tx: Tx, s: SignupRecorded, again: boolean): Promise<void> {
  const ticked = s.form.asksAds && s.values.get(ADS_TICK.name) === ADS_TICK.value;
  const clicks = again ? [] : await clicksKept(tx, s.contactId, ticked, s.gpc, clicksPosted(s.values, s.now));
  if (!ticked && !clicks.length) return;
  let answer: "yes" | "no" | null = null;
  let evidence: AdsEvidence = { form_id: s.form.id, signup_id: s.signupId, page: s.page };
  let named: AdsNamed[] = [];
  // The words the form showed: the version it was drawn with, kept as it was drawn. A version never shown records no
  // yes: never now's words in its place.
  const shown = Number(s.values.get(ADS_TICK.version));
  const q = ticked && Number.isInteger(shown) ? await questionOfVersion(tx, shown) : null;
  if (q) {
    answer = "yes";
    named = q.named;
    evidence = { ...evidence, words: q.words, words_version: shown, ...(s.gpc ? { gpc: true } : {}) };
  }
  if (!answer && !clicks.length) return;
  if (again) {
    if (!answer) return;
    await tx
      .insert(adSignupWaits)
      .values({ signupId: s.signupId, contactId: s.contactId, answer, evidence, named, clicks: [], clickSource: CLICK_SOURCE[s.page] })
      .onConflictDoUpdate({ target: adSignupWaits.signupId, set: { answer, evidence, named }, setWhere: sql`${adSignupWaits.answer} IS NULL` });
    return;
  }
  await tx
    .insert(adSignupWaits)
    .values({ signupId: s.signupId, contactId: s.contactId, answer, evidence, named, clicks, clickSource: CLICK_SOURCE[s.page] })
    .onConflictDoNothing();
}

async function releaseWait(tx: Tx, signupId: string): Promise<void> {
  const [wait] = await tx.delete(adSignupWaits).where(eq(adSignupWaits.signupId, signupId)).returning();
  if (!wait) return;
  if (wait.answer) {
    await recordAdsPermission(tx, [
      { contactId: wait.contactId, answer: wait.answer, source: wait.answer === "yes" ? "form" : "gpc", named: wait.named, evidence: wait.evidence },
    ]);
  }
  if (!wait.clicks.length || !(await reachable(tx, wait.contactId))) return;
  // Kept for a person who has not said no; with "only for people who said yes" on, beside a yes that covers the
  // click's platform (one its words named, while a yes covers only those). The rest are dropped.
  const [now] = await tx.select({ answer: adPermissions.answer, named: adPermissions.named }).from(adPermissions).where(eq(adPermissions.contactId, wait.contactId)).limit(1);
  if (now?.answer === "no") return;
  const { yesOnly, namedOnly } = await clickSettings(tx);
  const keep = wait.clicks.filter((c) => !yesOnly || (now?.answer === "yes" && (!namedOnly || now.named.includes(NAMED_OF[PLATFORM_OF_CLICK[c.kind]]))));
  if (!keep.length) return;
  await tx
    .insert(adClicks)
    .values(keep.map((c) => ({ id: newId("acl"), contactId: wait.contactId, kind: c.kind, value: c.value, seenAt: new Date(c.seen_at), source: wait.clickSource, sourceRef: signupId })))
    .onConflictDoNothing();
}

export async function sweepWaits(db: Db, now: Date): Promise<number> {
  const gone = await db.delete(adSignupWaits).where(lt(adSignupWaits.createdAt, new Date(now.getTime() - WAIT_KEEP_DAYS * 86_400_000))).returning({ id: adSignupWaits.signupId });
  return gone.length;
}

