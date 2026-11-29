import { sql } from "@/lib/db/client";
import type { Env } from "@/lib/config/env";
import type { DriverId } from "@/lib/driver/types";

/**
 * What both drivers' provider checklists share (stage 6 B5; Twilio parity): the row shape — a tone, a
 * word and why, the word carrying the state, never the colour alone — and the rows read from what Cape itself
 * received and runs, which do not depend on whose carrier it is.
 */
export type Tone = "on" | "warn" | "danger" | "off";
export interface HealthRow { key: string; label: string; tone: Tone; word: string; why: string; fix: string | null }

const WORD: Record<Tone, string> = { on: "Healthy", warn: "Attention", danger: "Problem", off: "Not checked" };
export const row = (key: string, label: string, tone: Tone, why: string, fix: string | null = null): HealthRow => ({ key, label, tone, word: WORD[tone], why, fix });
const ago = (at: Date, now: Date) => {
  const minutes = Math.round((now.getTime() - at.getTime()) / 60_000);
  return minutes < 1 ? "just now" : minutes < 90 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
};

export type SelfCheck = () => Promise<{ ok: boolean; detail: string }>;
const PROVIDER: Record<DriverId, string> = { telnyx: "Telnyx", twilio: "Twilio" };

/**
 * Rows 3–5: what Cape itself received from this driver's carrier in the last 24 hours — signed deliveries, refused
 * signatures, and the last one ever — plus, when given, this server's own fetch of BASE_URL/api/healthz.
 */
export async function receivedRows(driver: DriverId, e: Env, now: Date, words: { testCall: string; signatureFix: string }, selfCheck?: SelfCheck): Promise<HealthRow[]> {
  const name = PROVIDER[driver], rows: HealthRow[] = [];
  const [seen] = await sql<{ verified: number; refused: number; last: Date | null }[]>`
    SELECT count(*) FILTER (WHERE i.signature_verified = 'yes')::int AS verified, count(*) FILTER (WHERE i.signature_verified = 'no'
        AND coalesce(r.body->'verification'->'result'->>'reason', '') NOT IN ('no_signature', 'no_timestamp'))::int AS refused,
      max(i.received_at) FILTER (WHERE i.signature_verified = 'yes') AS last
    FROM observation_inbox i JOIN raw_payloads r ON r.id = i.raw_payload_ref
    WHERE r.driver = ${driver} AND i.received_at > ${new Date(now.getTime() - 24 * 3_600_000).toISOString()}::timestamptz`;
  const self = selfCheck ? await selfCheck().catch(error => ({ ok: false, detail: error instanceof Error ? error.message : String(error) })) : null;
  const selfWords = self ? ` This server asked ${e.BASE_URL}/api/healthz and got ${self.detail}; that proves DNS and TLS from this server only.` : "";
  rows.push(seen.verified > 0 ? row("webhook", "Webhook reachable", "on", `${seen.verified} signed ${seen.verified === 1 ? "delivery" : "deliveries"} from ${name} in 24 h.${selfWords}`)
    : row("webhook", "Webhook reachable", "warn", `No signed delivery from ${name} in 24 h.${selfWords}`, words.testCall));
  rows.push(seen.refused > 0 ? row("signatures", "Signatures verifying", "danger", `${seen.refused} of ${seen.refused + seen.verified} deliveries in 24 h failed the signature check`, words.signatureFix)
    : seen.verified > 0 ? row("signatures", "Signatures verifying", "on", `All ${seen.verified} deliveries in 24 h verified`)
    : row("signatures", "Signatures verifying", "warn", "Nothing received in 24 h to check", "Make a test call"));
  const [ever] = seen.last ? [{ last: seen.last }] : await sql<{ last: Date | null }[]>`SELECT max(i.received_at) AS last FROM observation_inbox i
    JOIN raw_payloads r ON r.id = i.raw_payload_ref WHERE r.driver = ${driver} AND i.signature_verified = 'yes'`;
  rows.push(ever?.last ? row("callback", "Last callback seen", seen.last ? "on" : "warn", `${new Date(ever.last).toISOString().replace("T", " ").slice(0, 16)} UTC, ${ago(new Date(ever.last), now)}`)
    : row("callback", "Last callback seen", "warn", "Never", "Make a test call"));
  return rows;
}

/** Whether the engine worker holds its lease: nothing is placed, joined or recorded without it. */
export async function engineRunning(): Promise<boolean> {
  const [engine] = await sql<{ epoch: number }[]>`SELECT epoch FROM engine_leases WHERE state = 'active'`;
  return !!engine;
}
