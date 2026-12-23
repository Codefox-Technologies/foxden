import { randomInt } from "node:crypto";
import { and, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { contacts, knownHandles, segments, siteVisitors, visitObjections } from "@/lib/db/schema";
import { scopeOf } from "@/lib/audience/rules/scope";
import { rulesNow } from "@/lib/revenue/module";
import { progressiveTargets } from "@/lib/forms/profile-read";
import { surveysFor } from "./site-config";

/**
 * Two ways only: a remembered browser joined to a contact (while `known_needs_yes` is on, only one whose yes named
 * this use, `yes_covers_forms`), and a handle a click on Growth's own email added to the address, good for a day.
 * Never a typed address, a parameter or a call from the page.
 * A person who stopped their visits being connected, or an archived contact, is nobody. Every "no" is the same no.
 */

export const KNOWN_LIMITS = { handleMs: 24 * 3_600_000, body: 200, usedEveryMs: 60_000 } as const;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const HANDLE = /^[A-Za-z0-9]{22}$/;
const VISITOR = /^[A-Za-z0-9]{22}$/;

export const newKnownHandle = (): string => Array.from({ length: 22 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

/** In the click's deferred task, so the redirect never waits on it. */
export async function keepKnownHandle(dbx: DbOrTx, h: { handle: string; contactId: string; linkId: string; campaignId: string | null; journeyId: string | null; at: Date }): Promise<void> {
  await dbx.insert(knownHandles).values({ handle: h.handle, contactId: h.contactId, linkId: h.linkId, campaignId: h.campaignId, journeyId: h.journeyId, madeAt: h.at }).onConflictDoNothing();
}

export type KnownHow = "remembered" | "email_link";

/** Each is shape-checked before any read. */
export interface KnownAsk {
  visitor?: unknown;
  handle?: unknown;
}

/** A handle's use is noted at most once a minute. */
export async function knownPerson(dbx: DbOrTx, ask: KnownAsk, now: Date = new Date()): Promise<{ contactId: string; how: KnownHow } | null> {
  let found: { contactId: string; how: KnownHow } | null = null;
  if (typeof ask.handle === "string" && HANDLE.test(ask.handle)) {
    const [row] = await dbx
      .select({ contactId: knownHandles.contactId, used: knownHandles.lastUsedAt, linkId: knownHandles.linkId })
      .from(knownHandles)
      .where(and(eq(knownHandles.handle, ask.handle), gt(knownHandles.madeAt, new Date(now.getTime() - KNOWN_LIMITS.handleMs))))
      .limit(1);
    if (row) {
      // A handle minted for a framed survey has no link behind it: it speaks for a remembered browser and no more.
      found = { contactId: row.contactId, how: row.linkId ? "email_link" : "remembered" };
      if (!row.used || now.getTime() - row.used.getTime() >= KNOWN_LIMITS.usedEveryMs) {
        await dbx
          .update(knownHandles)
          .set({ lastUsedAt: now })
          .where(and(eq(knownHandles.handle, ask.handle), or(isNull(knownHandles.lastUsedAt), lt(knownHandles.lastUsedAt, new Date(now.getTime() - KNOWN_LIMITS.usedEveryMs)))));
      }
    }
  } else if (typeof ask.visitor === "string" && VISITOR.test(ask.visitor)) {
    const needsYes = (await rulesNow(dbx)).knownNeedsYes;
    const [row] = await dbx
      .select({ contactId: siteVisitors.contactId })
      .from(siteVisitors)
      .where(and(eq(siteVisitors.id, ask.visitor), sql`${siteVisitors.contactId} IS NOT NULL`, needsYes ? eq(siteVisitors.yesCoversForms, true) : undefined))
      .limit(1);
    if (row?.contactId) found = { contactId: row.contactId, how: "remembered" };
  }
  if (!found) return null;
  const [person] = await dbx
    .select({ id: contacts.id, objected: visitObjections.contactId })
    .from(contacts)
    .leftJoin(visitObjections, eq(visitObjections.contactId, contacts.id))
    .where(and(eq(contacts.id, found.contactId), isNull(contacts.archivedAt)))
    .limit(1);
  return person && !person.objected ? found : null;
}

/**
 * Held 30 seconds. Every live survey, not only those for known people: each keeps a known person's answer with their
 * details.
 */
let surveyHostsHeld: { at: number; hosts: Promise<Set<string>> } | null = null;
/** Each paired Pampas survey's form address too, as `pampas:<origin><path>`. */
export function surveyHosts(dbx: DbOrTx): Promise<Set<string>> {
  if (!surveyHostsHeld || Date.now() - surveyHostsHeld.at >= 30_000) {
    const hosts = (async () => {
      const rows = (await dbx.execute(sql`
        SELECT DISTINCT unnest(s.origins) AS origin FROM sites s JOIN site_surveys v ON v.site_id = s.id
        WHERE v.on_at IS NOT NULL AND v.archived_at IS NULL AND s.archived_at IS NULL AND s.switched_off_at IS NULL`)) as unknown as Array<{ origin: string }>;
      const out = new Set<string>();
      for (const r of rows) {
        try {
          out.add(new URL(r.origin).hostname.toLowerCase());
        } catch {
        }
      }
      const forms = (await dbx.execute(sql`SELECT pampas_address FROM surveys WHERE kind = 'pampas' AND archived_at IS NULL AND pampas_address IS NOT NULL`)) as unknown as Array<{ pampas_address: string }>;
      for (const f of forms) {
        const at = pampasAddressKey(f.pampas_address);
        if (at) out.add(at);
      }
      const asking = await progressiveTargets(dbx);
      for (const h of asking.hosts) out.add(h);
      for (const a of asking.addresses) out.add(a);
      return out;
    })();
    surveyHostsHeld = { at: Date.now(), hosts };
    hosts.catch(() => {
      surveyHostsHeld = null;
    });
  }
  return surveyHostsHeld.hosts;
}

/** A Pampas survey's form address as `surveyHosts` holds it: `pampas:<origin><path>`, or null. */
export function pampasAddressKey(address: string): string | null {
  try {
    const u = new URL(address);
    return `pampas:${u.origin}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/** Names and keys only, never a value. */
export interface KnownAnswer {
  known: boolean;
  /** For "until they answer". */
  skip?: string[];
  show?: string[];
  frames?: Record<string, string>;
}

/** The one shape of every "no": a reader learns nothing from which no it was. */
export const NOT_KNOWN: KnownAnswer = Object.freeze({ known: false });

/** Answered any way: email, website or link. */
export async function knownForSite(dbx: DbOrTx, siteId: string, contactId: string, now: Date = new Date()): Promise<KnownAnswer> {
  const live = await surveysFor(dbx, siteId, now);
  if (!live.length) return { known: true, skip: [], show: [] };
  const rows = (await dbx.execute(sql`
    SELECT v.public_key AS key, v.survey_id, v.who, v.segment_id,
      EXISTS (SELECT 1 FROM survey_web_answers a WHERE a.survey_id = v.survey_id AND a.contact_id = ${contactId})
        OR EXISTS (SELECT 1 FROM survey_answers a WHERE a.survey_id = v.survey_id AND a.contact_id = ${contactId})
        OR EXISTS (SELECT 1 FROM pampas_survey_answers a WHERE a.survey_id = v.survey_id AND a.contact_id = ${contactId}) AS answered
    FROM site_surveys v WHERE v.public_key IN ${live.map((s) => s.key)}`)) as unknown as Array<{ key: string; survey_id: string; who: string; segment_id: string | null; answered: boolean }>;
  const skip = rows.filter((r) => r.answered).map((r) => r.key);
  const show: string[] = [];
  for (const r of rows) {
    if (r.who === "known") show.push(r.key);
    else if (r.who === "segment" && r.segment_id && (await inSegment(dbx, r.segment_id, contactId, now))) show.push(r.key);
  }
  // One handle a day per person, reused.
  const framed = live.filter((s) => s.pf).map((s) => s.key);
  if (!framed.length) return { known: true, skip, show };
  const [kept] = await dbx
    .select({ handle: knownHandles.handle })
    .from(knownHandles)
    .where(and(eq(knownHandles.contactId, contactId), isNull(knownHandles.linkId), gt(knownHandles.madeAt, new Date(now.getTime() - 864e5))))
    .limit(1);
  const handle = kept?.handle ?? newKnownHandle();
  if (!kept) await dbx.insert(knownHandles).values({ handle, contactId, madeAt: now }).onConflictDoNothing();
  return { known: true, skip, show, frames: Object.fromEntries(framed.map((k) => [k, handle])) };
}

async function inSegment(dbx: DbOrTx, segmentId: string, contactId: string, now: Date): Promise<boolean> {
  const [seg] = await dbx.select().from(segments).where(and(eq(segments.id, segmentId), isNull(segments.archivedAt))).limit(1);
  if (!seg) return false;
  const where = scopeOf(seg, { now });
  if ("error" in where) return false;
  const [hit] = await dbx.execute<{ one: number }>(sql`SELECT 1 AS one FROM contacts c WHERE c.id = ${contactId} AND ${where} LIMIT 1`);
  return Boolean(hit);
}
