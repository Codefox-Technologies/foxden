import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { tenants } from "@/lib/db/schema/scope";
import { displayCallerNumber } from "@/lib/calls/display";
import type { FennecContact } from "@/lib/db/schema/fennec";
import { contactView, type ContactView } from "@/lib/fennec/contact-view";

/**
 * The worklist read model (`03` §1.7), in the exact contract the console codes
 * against. Read-only: claiming, releasing and finishing go through the engine
 * (`lib/engine/worklist.ts`) because each is an event in the log.
 */
export interface WorklistItem {
  id: string; kind: "voicemail" | "missed"; interactionId: string; createdAt: string;
  numberLabel: string | null; clientLabel: string; callerNumber: string | null;
  /** Plan 03 P2: the caller's number class — only a `presented` number can be called back. */
  callerClass: "presented" | "withheld" | "unrecognised" | null;
  reason: "closed-hours" | "no-agents" | "timed-out" | "outage" | "abandoned";
  voicemail: { segmentId: string; durationMs: number | null; importState: string } | null;
  claimedBy: { userId: string; name: string } | null;
  state: "open" | "claimed" | "done";
  /** Plan 03 P2: the outbound call that returned it ("Call back"), if any. */
  calledBackInteractionId: string | null;
  /** Plan 05 A4: a voicemail's first two transcribed lines (the caller's), once transcribed; null before, or never. */
  transcript: string[] | null;
  /** The caller's number as people read it ("+1 202 555 0114"); `callerNumber` stays the stored E.164. Null with it. */
  callerDisplay: string | null;
  /** Who Fennec has on a presented caller's number, as last looked up (the Calls list's `contact`); null when nobody. */
  contact: ContactView | null;
}

/** M1 has one tenant and users carry none (the schema is frozen): refuse to guess past one. */
export async function soleTenantId(): Promise<string | null> {
  const all = await db.select({ id: tenants.id }).from(tenants).limit(2);
  return all.length === 1 ? all[0].id : null;
}

/** Open and claimed (claimed are still somebody's work), newest first; or the done ones.
 * Outstanding work is returned whole: the M1 contract has no pagination, and a
 * cap would silently hide the oldest callbacks and claimed items (DB B1). The
 * done list is history, so it keeps its cap — the newest `limit` (≤ 500). */
export async function listWorklist(tenantId: string, state: "open" | "done" = "open", limit = 200): Promise<{ items: WorklistItem[] }> {
  const rows = await db.execute<{ id: string; kind: WorklistItem["kind"]; interaction_id: string; created_at: Date; number_label: string | null;
    client_label: string; caller_number: string | null; caller_class: WorklistItem["callerClass"]; called_back: string | null; reason: WorklistItem["reason"];
    segment_id: string | null; duration_ms: number | null; transcript: string[] | null;
    import_state: string | null; claimed_by: string | null; claimer_name: string | null; state: WorklistItem["state"]; fennec: FennecContact[] | null }>(sql`
    SELECT w.id, w.kind, w.interaction_id, w.created_at, n.label AS number_label, c.name AS client_label, cn.e164 AS caller_number,
      cn.number_class AS caller_class, w.called_back_interaction_id AS called_back,
      w.reason, w.segment_id, s.duration_ms,
      CASE WHEN s.deleted_reason = 'retention' THEN 'deleted-by-retention' ELSE s.import_state END AS import_state, w.claimed_by, u.name AS claimer_name, w.state,
      -- Plan 05 A4: the voicemail's latest live transcript, the caller's first two lines (redacted before storage).
      (SELECT array(SELECT left(u->>'text', 160) FROM jsonb_array_elements(ch->'utterances') u LIMIT 2)
        FROM transcripts t, jsonb_array_elements(t.channels) ch
        WHERE t.segment_id = w.segment_id AND t.deleted_at IS NULL AND (ch->>'channel')::int = 1
          AND t.revision = (SELECT max(revision) FROM transcripts WHERE segment_id = w.segment_id) LIMIT 1) AS transcript,
      -- Who Fennec has on the caller's number, the same lookup the Calls list reads (lib/calls/query.ts).
      (SELECT m.matches FROM contact_matches m WHERE m.client_id = w.client_id AND m.e164 = cn.e164 AND cn.number_class = 'presented') AS fennec
    FROM worklist_items w
    JOIN clients c ON c.id = w.client_id
    LEFT JOIN numbers n ON n.id = w.number_id
    LEFT JOIN caller_numbers cn ON cn.interaction_id = w.interaction_id
    LEFT JOIN recording_segments s ON s.id = w.segment_id
    LEFT JOIN users u ON u.id = w.claimed_by
    WHERE w.tenant_id = ${tenantId} AND ${state === "done" ? sql`w.state = 'done'` : sql`w.state IN ('open', 'claimed')`}
    ORDER BY w.created_at DESC, w.id DESC ${state === "done" ? sql`LIMIT ${Math.min(Math.max(limit, 1), 500)}` : sql``}`);
  return { items: rows.map(r => ({
    id: r.id, kind: r.kind, interactionId: r.interaction_id, createdAt: new Date(r.created_at).toISOString(),
    numberLabel: r.number_label, clientLabel: r.client_label, callerNumber: r.caller_number, callerClass: r.caller_class ?? null, reason: r.reason,
    voicemail: r.segment_id ? { segmentId: r.segment_id, durationMs: r.duration_ms, importState: r.import_state ?? "pending" } : null,
    // A done item keeps its last claimer: the person who returned the call.
    claimedBy: r.claimed_by ?{ userId: r.claimed_by, name: r.claimer_name ?? "" } : null,
    state: r.state, calledBackInteractionId: r.called_back,
    transcript: r.kind === "voicemail" && r.transcript?.length ? r.transcript : null,
    callerDisplay: r.caller_number ? displayCallerNumber(r.caller_number) : null, contact: contactView(r.fennec),
  })) };
}
