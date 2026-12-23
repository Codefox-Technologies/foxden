import { sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import type { DomainStatus } from "@/lib/db/schema";
import type { DomainCheck } from "@/lib/mail/dns";
import { checkDomainAgain } from "@/lib/mail/domains";
import type { JourneyDefinition } from "./definition";

/**
 * A journey pauses for a domain only when its check has positively failed twice in a row (a lookup that could not be
 * made is neither). Nobody chose that pause, so it lifts by itself once every one of its domains has passed two
 * checks in a row.
 */

export interface JourneyDomain {
  id: string;
  domain: string;
  status: DomainStatus;
  removed: boolean;
  passesInRow: number;
  failsInRow: number;
  checks: DomainCheck | null;
}

export const stopsJourney = (d: Pick<JourneyDomain, "removed" | "status" | "failsInRow">): boolean =>
  d.removed || d.status === "unchecked" || (d.status === "failing" && d.failsInRow >= 2);

export const passesTwice = (d: Pick<JourneyDomain, "removed" | "status" | "passesInRow">): boolean => !d.removed && d.status === "passing" && d.passesInRow >= 2;

export function whyStopped(d: Pick<JourneyDomain, "domain" | "removed" | "status" | "checks">): string {
  if (d.removed) return `${d.domain} is no longer one of your sending domains`;
  if (d.status === "unchecked") return `${d.domain} has not passed its checks yet`;
  const wrong = d.checks ? [d.checks.spf, d.checks.dkim, d.checks.dmarc].find((r) => r.state !== "pass" && !r.unread) : undefined;
  return `${d.domain} failed two checks in a row${wrong ? `: ${wrong.sentence}` : ""}`;
}

const sendersOf = (def: JourneyDefinition): string[] => [def.sender_id, ...def.steps.map((s) => (s.kind === "email" ? s.sender_id : null))].filter((id): id is string => Boolean(id));

/**
 * The senders of the live version and of each version someone is still on, and the sender each of its emails was
 * frozen with.
 */
export async function journeyDomains(dbx: DbOrTx, journeyId: string): Promise<JourneyDomain[]> {
  const versions = (await dbx.execute(sql`
    SELECT v.definition FROM journey_versions v JOIN journeys j ON j.id = v.journey_id
    WHERE v.journey_id = ${journeyId}
      AND (v.id = j.live_version_id OR EXISTS (SELECT 1 FROM journey_enrolments e WHERE e.version_id = v.id AND e.state = 'active'))`)) as unknown as Array<{ definition: JourneyDefinition }>;
  const senderIds = [...new Set(versions.flatMap((v) => sendersOf(v.definition)))];
  const rows = (await dbx.execute(sql`
    SELECT d.id, d.domain, d.status, d.removed_at IS NOT NULL AS removed, d.passes_in_row, d.fails_in_row, d.checks
    FROM sending_domains d
    WHERE d.id IN (SELECT s.domain_id FROM senders s WHERE s.id IN ${senderIds.length ? senderIds : [""]})
       OR d.id IN (SELECT c.frozen -> 'sender' ->> 'domainId' FROM campaigns c WHERE c.journey_id = ${journeyId} AND c.state IN ('sending', 'paused'))
    ORDER BY d.domain`)) as unknown as Array<{ id: string; domain: string; status: DomainStatus; removed: boolean; passes_in_row: number; fails_in_row: number; checks: DomainCheck | null }>;
  return rows.map((r) => ({ id: r.id, domain: r.domain, status: r.status, removed: r.removed, passesInRow: r.passes_in_row, failsInRow: r.fails_in_row, checks: r.checks }));
}

/** `stop`: a domain that now stops it; `lift`: paused for its domain and every domain passed twice in a row. */
export async function watchJourneyDomains(db: Db, journeyId: string, paused: boolean, now: Date): Promise<{ stop: JourneyDomain | null; lift: JourneyDomain[] | null }> {
  for (const d of await journeyDomains(db, journeyId)) {
    const doubt = paused ? !passesTwice(d) : d.status === "failing" && d.failsInRow === 1;
    if (doubt && !d.removed) await checkDomainAgain(db, d.id, now);
  }
  const after = await journeyDomains(db, journeyId);
  if (paused) return { stop: null, lift: after.length > 0 && after.every(passesTwice) ? after : null };
  return { stop: after.find(stopsJourney) ?? null, lift: null };
}
