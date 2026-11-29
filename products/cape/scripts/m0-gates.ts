/**
 * M0 gate evidence, read from the record rather than remembered (`05` v3 §12).
 *
 *   set -a; . ~/.cape-spike.env; set +a; npx tsx scripts/m0-gates.ts [runs.jsonl ...]
 *
 * E4 (G4): every imported profile-B segment's probe verdict — the gate is the
 * customer on channel 1 on 100% of calls, 30 per cell, never averaged (RP-4).
 * E6 (G6): per orphaned interaction, agent loss → customer held → agent re-joined
 * → customer unheld, on provider timestamps. Twilio's speech events are not
 * audio probes, so these are exploratory until measured acoustically.
 * E7b (G7b): the console's accept → connected figure from harness runs; the gate
 * proper is accept → two-way audio by probes, so this is its upper-bound proxy.
 * A cell under 30 samples is `exploratory` and closes nothing (XP-B).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { classifyProbes, type Span } from "../lib/recording/wav";
import { readRecording } from "../lib/recording/mp3";

const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : NaN; };
const status = (n: number) => (n >= 30 ? "gate-eligible" : `exploratory (${n}/30)`);

async function main() {
  // Re-classified from the stored files with the CURRENT classifier: an import
  // event's verdict is history, and the classifier has been corrected once.
  const segs = await sql<{ interaction_id: string; storage_key: string | null; import_state: string; capture_started_at: Date | null;
    participant_timeline: { type: string; role: string; at: string | null }[] }[]>`
    SELECT r.interaction_id, s.storage_key, s.import_state, s.capture_started_at, s.participant_timeline
    FROM recording_segments s JOIN recordings r ON r.id = s.recording_id ORDER BY s.created_at`;
  const defaults = { callerHz: 1000, agentHz: 2000, windowMs: 100, dominance: 10, floor: 1e-5, share: 0.05 };
  const e4 = await Promise.all(segs.map(async g => {
    if (!g.storage_key) return { interaction_id: g.interaction_id, e4: null, faults: [g.import_state] };
    const spans = bothPresent(g.participant_timeline, g.capture_started_at);
    if (!spans.length) return { interaction_id: g.interaction_id, e4: null, faults: ["no-agent-in-room"] };
    // A Telnyx call recording is stored as the provider's MP3; classify its decoded PCM.
    const { pcm, info } = await readRecording(readFileSync(path.join(process.env.STORAGE_DIR ?? "./data", g.storage_key)));
    return { interaction_id: g.interaction_id, e4: classifyProbes(pcm, info, defaults, spans), faults: [] as string[] };
  }));
  const verdicts = new Map<string, number>();
  for (const r of e4) { const v = r.e4?.verdict ?? `not-imported:${r.faults.join(",")}`; verdicts.set(v, (verdicts.get(v) ?? 0) + 1); }
  const probed = e4.filter(r => r.e4 && r.e4.verdict !== "no-probe").length;
  const pass = verdicts.get("customer-on-channel-1") ?? 0;
  console.log(`\nE4 / G4 — profile B, inbound main-customer: ${status(probed)}`);
  for (const [v, n] of verdicts) console.log(`  ${v.padEnd(28)} ${n}`);
  console.log(`  verdict: ${probed === 0 ? "no evidence" : pass === probed ? `customer on channel 1 in ${pass}/${probed} (100%)` : `FAIL — ${probed - pass} of ${probed} not on channel 1`}`);

  const e6 = await sql<{ interaction_id: string; lost: Date | null; held: Date | null; rejoined: Date | null; unheld: Date | null; closed: Date | null }[]>`
    WITH o AS (SELECT DISTINCT interaction_id FROM call_events WHERE type = 'interaction.orphaned')
    SELECT o.interaction_id,
      (SELECT min(occurred_at) FROM call_events e JOIN legs l ON l.id = e.payload->>'legId' WHERE e.interaction_id = o.interaction_id AND e.type = 'member.left' AND l.role = 'agent') AS lost,
      (SELECT min(occurred_at) FROM call_events e WHERE e.interaction_id = o.interaction_id AND e.type = 'member.held') AS held,
      (SELECT min(e.occurred_at) FROM call_events e JOIN legs l ON l.id = e.payload->>'legId' WHERE e.interaction_id = o.interaction_id AND e.type = 'member.joined' AND l.role = 'agent'
         AND e.log_position > (SELECT min(log_position) FROM call_events x WHERE x.interaction_id = o.interaction_id AND x.type = 'interaction.orphaned')) AS rejoined,
      (SELECT min(occurred_at) FROM call_events e WHERE e.interaction_id = o.interaction_id AND e.type = 'member.unheld') AS unheld,
      (SELECT closed_at FROM interactions i WHERE i.id = o.interaction_id) AS closed
    FROM o`;
  const ms = (a: Date | null, b: Date | null) => (a && b ? b.getTime() - a.getTime() : NaN);
  const toHold = e6.map(r => ms(r.lost, r.held)).filter(Number.isFinite), toUnhold = e6.map(r => ms(r.lost, r.unheld)).filter(Number.isFinite);
  console.log(`\nE6 / G6 — refresh recovery (provider-second timestamps): ${status(toUnhold.length)}`);
  console.log(`  orphaned calls ${e6.length}; loss→held p50 ${pct(toHold, 50)} ms p95 ${pct(toHold, 95)} ms (limit 2000)`);
  console.log(`  loss→unheld p50 ${pct(toUnhold, 50)} ms p95 ${pct(toUnhold, 95)} ms (G6 bound 10000, measured acoustically for the gate)`);
  const stranded = e6.filter(r => !r.unheld && !r.rejoined);
  console.log(`  never unheld: ${e6.filter(r => !r.unheld).length} — caller hung up within 45 s: ${stranded.filter(r => r.closed && r.lost && r.closed.getTime() - r.lost.getTime() <= 45_000).length}, ` +
    `left on hold past the window (no orphan action until M1): ${stranded.filter(r => !r.closed || !r.lost || r.closed.getTime() - r.lost.getTime() > 45_000).length}`);

  const runs = process.argv.slice(2).flatMap(f => readFileSync(f, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)));
  const connected = runs.map(r => r.onScreen?.connectedInMs).filter((n: unknown): n is number => typeof n === "number");
  const failed = runs.filter(r => !r.ok).length;
  console.log(`\nE7b / G7b proxy — accept → connected (console): ${status(connected.length)}`);
  if (runs.length) console.log(`  runs ${runs.length}, failed ${failed}; p50 ${pct(connected, 50)} ms p95 ${pct(connected, 95)} ms (gate: accept→two-way audio p95 ≤ 1500)`);
  await sql.end();
}
/** Agent present and customer unheld, from provider-second timestamps: trimmed
 * 1 s at each edge for their resolution (and for Twilio's capture start). */
function bothPresent(timeline: { type: string; role: string; at: string | null }[], capture: Date | null): Span[] {
  if (!capture) return [];
  const t = (at: string | null) => (at ? (Date.parse(at) - capture.getTime()) / 1000 : NaN);
  const spans: Span[] = [];
  let agentFrom: number | null = null, heldFrom: number | null = null;
  const close = (end: number) => { if (agentFrom !== null && heldFrom === null && end - agentFrom > 2) spans.push([agentFrom + 1, end - 1]); };
  for (const e of timeline) {
    const at = t(e.at);
    if (!Number.isFinite(at)) continue;
    if (e.role === "agent" && e.type === "member.joined") agentFrom = at;
    else if (e.role === "agent" && e.type === "member.left") { close(at); agentFrom = null; }
    else if (e.role === "customer" && e.type === "member.held") { close(at); heldFrom = at; }
    else if (e.role === "customer" && e.type === "member.unheld") { heldFrom = null; if (agentFrom !== null) agentFrom = Math.max(agentFrom, at); }
  }
  return spans;
}
void main();
