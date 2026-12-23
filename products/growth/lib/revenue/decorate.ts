import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { newKnownHandle, pampasAddressKey, surveyHosts } from "@/lib/feedback/known";
import { formAddressKey } from "@/lib/forms/profile-read";
import { newHandle } from "./join-handles";
import { rulesNow, sitesNow } from "./module";
import { AUTOMATIC_WITHIN_MS } from "@/lib/tracking/record";
import { campaignTag } from "./touches";

/**
 * Added at the `/c/` redirect, so the email a person released never changes. A campaign tag never replaces one the
 * address already has. A destination on any other host is the stored address exactly.
 */

export interface Decorated {
  url: string;
  handle: { handle: string; contactId: string; linkId: string; campaignId: string } | null;
  known?: { handle: string; contactId: string; linkId: string; campaignId: string; journeyId: string | null } | null;
}

/** The campaign a link is in, by link id, kept in memory (a link's campaign never changes). */
const campaignOf = new Map<string, { id: string; name: string; journeyId: string | null } | null>();

/** A click never waits on the database long: past this, the person goes on to the address as it was stored. */
export const DECORATE_MS = 200;

export async function decorate(db: Db, destination: string, parts: { linkId: string; contactId: string }): Promise<Decorated> {
  const plain = { url: destination, handle: null };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Decorated>((resolve) => {
    timer = setTimeout(() => resolve(plain), DECORATE_MS);
  });
  try {
    return await Promise.race([decorated(db, destination, parts), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function decorated(db: Db, destination: string, parts: { linkId: string; contactId: string }): Promise<Decorated> {
  const plain = { url: destination, handle: null };
  let url: URL;
  try {
    url = new URL(destination);
  } catch {
    return plain;
  }
  const site = (await sitesNow(db)).byHost.get(url.hostname.toLowerCase());
  const held = await surveyHosts(db);
  const asks = held.has(url.hostname.toLowerCase()) || held.has(pampasAddressKey(url.toString()) ?? "") || held.has(formAddressKey(url.toString()) ?? "");
  if (!site && !asks) return plain;
  if (!campaignOf.has(parts.linkId)) {
    const [row] = await db.execute<{ id: string; name: string; journey_id: string | null }>(sql`SELECT c.id, c.name, c.journey_id FROM campaign_links l JOIN campaigns c ON c.id = l.campaign_id WHERE l.id = ${parts.linkId}`);
    if (campaignOf.size > 5_000) campaignOf.delete(campaignOf.keys().next().value!);
    campaignOf.set(parts.linkId, row ? { id: row.id, name: row.name, journeyId: row.journey_id } : null);
  }
  const campaign = campaignOf.get(parts.linkId) ?? null;
  if (!campaign) return plain;
  let known: Decorated["known"] = null;
  if (asks) {
    known = { handle: newKnownHandle(), contactId: parts.contactId, linkId: parts.linkId, campaignId: campaign.id, journeyId: campaign.journeyId };
    url.searchParams.set("gk", known.handle);
  }
  if (!site) return { url: url.toString(), handle: null, known };
  const rules = await rulesNow(db);
  if (rules.tagEmailLinks) {
    const add = (k: string, v: string) => {
      if (v && !url.searchParams.has(k)) url.searchParams.set(k, v);
    };
    add("utm_source", "email");
    add("utm_medium", "email");
    add("utm_campaign", campaignTag(campaign.name));
    add("utm_content", campaign.journeyId ?? campaign.id);
  }
  let handle: Decorated["handle"] = null;
  if (site.mode === "remember" && rules.joinFromEmail && (await firstRealClick(db, parts, campaign.id))) {
    handle = { handle: newHandle(), contactId: parts.contactId, linkId: parts.linkId, campaignId: campaign.id };
    url.searchParams.set("gr", handle.handle);
  }
  return { url: url.toString(), handle, known };
}

/**
 * A handle joins only the recipient's own browser: never after their first real click on this link, never a week
 * after the send, and never in the minute after it, when a click is taken for a mail scanner's.
 */
export const HANDLE_SEND_DAYS = 7;
async function firstRealClick(db: Db, parts: { linkId: string; contactId: string }, campaignId: string): Promise<boolean> {
  const [row] = await db.execute<{ fresh: boolean; clicked: boolean }>(sql`
    SELECT coalesce(r.sent_at, r.first_attempt_at) > now() - make_interval(days => ${HANDLE_SEND_DAYS})
             -- Not a click release 1 will take for a mail scanner's (in the first minute after the send): no touch would come of it.
             AND coalesce(r.sent_at, r.first_attempt_at) < now() - make_interval(secs => ${AUTOMATIC_WITHIN_MS / 1000}) AS fresh,
           EXISTS (SELECT 1 FROM email_events e WHERE e.campaign_id = r.campaign_id AND e.contact_id = r.contact_id AND e.link_id = ${parts.linkId} AND e.type = 'click' AND NOT e.automatic) AS clicked
    FROM campaign_recipients r WHERE r.campaign_id = ${campaignId} AND r.contact_id = ${parts.contactId}`);
  return Boolean(row?.fresh) && !row!.clicked;
}

export const forgetDecoration = (): void => campaignOf.clear();
