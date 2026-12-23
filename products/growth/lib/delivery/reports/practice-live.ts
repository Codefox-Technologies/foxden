import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { campaignLinks, contacts, mailServices } from "@/lib/db/schema";
import { recordClick, recordOpen } from "@/lib/tracking/record";
import { practiceAllowed, practiceDir, practiceSent } from "../drivers/practice";
import { deliverPracticeReports, scriptedOutcome, type Outcome } from "./practice";

/**
 * By a stable key of the address, posted through the same door a real provider posts to. A service's own script wins
 * over the share.
 */

export const PRACTICE_REPORTS_EVERY_MS = 2 * 60_000;
const ENGAGED_WITHIN_MS = 2 * 86_400_000;

/** A bounce or a complaint would break a demo story. */
export const NEVER_PICK = {
  names: ["nina hale", "theo marsh", "dana whitfield", "hana sato", "kofi mensah", "sean doyle", "elena voss", "grace oduya", "lucas brandt", "tom becker", "priya nand", "tamsin reed", "owen hart", "rowan hale"],
  addresses: ["dana.whitfield@harbour-supplies.example", "hana.sato@quayside-stores.example", "kofi.mensah@ridgeway-storage.example", "sean.doyle@fenwick-supply.example", "accounts@pellbrook-removals.example", "info@redmarsh-brewing.example"],
} as const;

/** Out of 1,000 addresses. */
export const SHARE = { hard: 15, complaint: 3 } as const;

const keyOf = (what: string, s: string): number => createHash("sha256").update(`${what}:${s.trim().toLowerCase()}`).digest().readUInt32BE(0);

export function liveOutcome(address: string): Outcome {
  const k = keyOf("practice-report", address) % 1000;
  return k < SHARE.hard ? "hard" : k < SHARE.hard + SHARE.complaint ? "complaint" : "delivered";
}

export function engagement(address: string, campaignId: string, sentAt: Date): { openAt: Date | null; clickAt: Date | null } {
  const k = keyOf(`practice-open:${campaignId}`, address);
  if (k % 100 >= 40) return { openAt: null, clickAt: null };
  const hours = 1 / 12 + (((k >>> 8) % 1000) ** 2 / 1000 ** 2) * (30 - 1 / 12);
  const openAt = new Date(sentAt.getTime() + hours * 3_600_000);
  const clickAt = (k >>> 4) % 4 === 0 ? new Date(openAt.getTime() + (2 + ((k >>> 12) % 20)) * 60_000) : null;
  return { openAt, clickAt };
}

interface Taken {
  to: string;
  messageId: string;
  at: string;
  tags?: Array<{ name: string; value: string }>;
}

const engagedFile = (serviceId: string) => path.join(practiceDir()!, `${serviceId}.engaged.json`);
const reportedOf = (serviceId: string): Set<string> => {
  const file = path.join(practiceDir()!, `${serviceId}.reported.json`);
  return new Set(existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as string[]) : []);
};

async function practiceServices(db: Db): Promise<string[]> {
  return (await db.select({ id: mailServices.id }).from(mailServices).where(and(eq(mailServices.practice, true), isNull(mailServices.archivedAt)))).map((r) => r.id);
}

export async function practiceMailInUse(db: Db): Promise<boolean> {
  return practiceAllowed() && (await practiceServices(db)).length > 0;
}

async function storyAddresses(db: Db, addresses: readonly string[]): Promise<Set<string>> {
  const lower = [...new Set(addresses.map((a) => a.toLowerCase()))];
  const out = new Set(lower.filter((a) => (NEVER_PICK.addresses as readonly string[]).includes(a)));
  if (!lower.length) return out;
  const rows = await db
    .select({ email: contacts.email, name: sql<string>`lower(coalesce(${contacts.firstName}, '') || ' ' || coalesce(${contacts.lastName}, ''))` })
    .from(contacts)
    .where(inArray(sql`lower(${contacts.email})`, lower));
  for (const r of rows) if ((NEVER_PICK.names as readonly string[]).includes(r.name)) out.add(r.email.toLowerCase());
  return out;
}

export async function runPracticeReports(db: Db, now: Date = new Date()): Promise<{ reported: number; opens: number; clicks: number }> {
  let reported = 0;
  let opens = 0;
  let clicks = 0;
  if (!practiceAllowed()) return { reported, opens, clicks };
  for (const serviceId of await practiceServices(db)) {
    const taken = practiceSent(serviceId) as unknown as Taken[];
    const done = reportedOf(serviceId);
    const recentOf = (m: Taken) => now.getTime() - Date.parse(m.at) < ENGAGED_WITHIN_MS;
    const story = await storyAddresses(db, taken.filter((m) => !done.has(m.messageId) || recentOf(m)).map((m) => m.to));
    const decided = (to: string): Outcome => scriptedOutcome(serviceId, to) ?? (story.has(to.toLowerCase()) ? "delivered" : liveOutcome(to));
    reported += (await deliverPracticeReports(db, serviceId, { outcome: decided })).posted;

    const engaged = new Set<string>(existsSync(engagedFile(serviceId)) ? (JSON.parse(readFileSync(engagedFile(serviceId), "utf8")) as string[]) : []);
    const reportedNow = reportedOf(serviceId);
    const recent = taken.filter((m) => reportedNow.has(m.messageId) && recentOf(m));
    const before = engaged.size;
    for (const m of recent) {
      const tags = Object.fromEntries((m.tags ?? []).map((t) => [t.name, t.value]));
      if (!tags.campaign_id || !tags.contact_id || tags.test_send_id) continue;
      if (decided(m.to) !== "delivered") continue;
      const { openAt, clickAt } = engagement(m.to, tags.campaign_id, new Date(m.at));
      if (openAt && openAt <= now && !engaged.has(`${m.messageId}:open`)) {
        if ((await recordOpen(db, { campaignId: tags.campaign_id, contactId: tags.contact_id, at: openAt, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1" })) === "recorded") opens++;
        engaged.add(`${m.messageId}:open`);
      }
      if (clickAt && clickAt <= now && !engaged.has(`${m.messageId}:click`)) {
        const links = await db.select({ id: campaignLinks.id }).from(campaignLinks).where(and(eq(campaignLinks.campaignId, tags.campaign_id), isNull(campaignLinks.untracked))).orderBy(asc(campaignLinks.id));
        const link = links.length ? links[keyOf("practice-click", m.to) % links.length] : null;
        if (link && (await recordClick(db, { linkId: link.id, contactId: tags.contact_id, at: clickAt, userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Safari/605.1" })) === "recorded") clicks++;
        engaged.add(`${m.messageId}:click`);
      }
    }
    const live = new Set(recent.map((m) => m.messageId));
    const kept = [...engaged].filter((k) => live.has(k.slice(0, k.lastIndexOf(":"))));
    if (engaged.size !== before || kept.length !== engaged.size) writeFileSync(engagedFile(serviceId), JSON.stringify(kept));
  }
  return { reported, opens, clicks };
}
