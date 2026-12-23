import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { tenants } from "@/lib/db/schema/scope";
import { displayCallerNumber } from "@/lib/calls/display";
import type { FennecContact } from "@/lib/db/schema/fennec";
import { contactView, type ContactView } from "@/lib/fennec/contact-view";
import { savedContactSql, type SavedContact } from "@/lib/contacts/saved";

/** Read-only: claiming, releasing and finishing go through the engine, because each is an event in the log. */
export interface WorklistItem {
  id: string; kind: "voicemail" | "missed"; interactionId: string; createdAt: string;
  numberLabel: string | null; clientLabel: string; callerNumber: string | null;
  callerClass: "presented" | "withheld" | "unrecognised" | null;
  reason: "closed-hours" | "no-agents" | "timed-out" | "outage" | "abandoned";
  voicemail: { segmentId: string; durationMs: number | null; importState: string } | null;
  claimedBy: { userId: string; name: string } | null;
  state: "open" | "claimed" | "done";
  calledBackInteractionId: string | null;
  /** Plan 05 A4: a voicemail's first two transcribed lines (the caller's), once transcribed; null before, or never. */
  transcript: string[] | null;
  /** `callerNumber` stays the stored E.164. */
  callerDisplay: string | null;
  /** Who Fennec has on a presented caller's number, as last looked up (the Calls list's `contact`); null when nobody. */
  contact: ContactView | null;
  /**
   * Only when Fennec has exactly one person on the number and their record has an owner. The missed call raises no task
   * in Fennec, so this row is where the owner sees it.
   */
  fennecOwner: { name: string; yours: boolean } | null;
  clientId: string;
  savedContact: SavedContact;
  /** A done item: when, by whom, and the note it was closed with (null while open). */
  doneAt: string | null;
  doneBy: { userId: string; name: string } | null;
  doneNote: string | null;
}

export function fennecOwner(matches: FennecContact[] | null | undefined, viewerEmail: string | null): WorklistItem["fennecOwner"] {
  if (matches?.length !== 1) return null;
  const [{ ownerEmail, record }] = matches;
  const name = record?.ownerName?.trim() || ownerEmail?.trim();
  if (!name) return null;
  return { name, yours: !!viewerEmail && !!ownerEmail && ownerEmail.trim().toLowerCase() === viewerEmail.trim().toLowerCase() };
}

export const DONE_DAYS = 7;

/** Users carry no tenant: refuse to guess past one. */
export async function soleTenantId(): Promise<string | null> {
  const all = await db.select({ id: tenants.id }).from(tenants).limit(2);
  return all.length === 1 ? all[0].id : null;
}

/** Outstanding work is returned whole: a cap would silently hide the oldest callbacks. Only the done list is capped. */
export async function listWorklist(tenantId: string, state: "open" | "done" = "open", limit = 200, viewerEmail: string | null = null): Promise<{ items: WorklistItem[] }> {
  const rows = await db.execute<{ id: string; kind: WorklistItem["kind"]; interaction_id: string; created_at: Date; number_label: string | null;
    client_label: string; caller_number: string | null; caller_class: WorklistItem["callerClass"]; called_back: string | null; reason: WorklistItem["reason"];
    segment_id: string | null; duration_ms: number | null; transcript: string[] | null;
    import_state: string | null; claimed_by: string | null; claimer_name: string | null; state: WorklistItem["state"]; fennec: FennecContact[] | null;
    done_at: Date | null; done_by: string | null; done_by_name: string | null; done_note: string | null; client_id: string; saved: SavedContact }>(sql`
    SELECT w.id, w.kind, w.interaction_id, w.created_at, n.label AS number_label, c.name AS client_label, cn.e164 AS caller_number,
      cn.number_class AS caller_class, w.called_back_interaction_id AS called_back,
      w.reason, w.segment_id, s.duration_ms,
      CASE WHEN s.deleted_reason = 'retention' THEN 'deleted-by-retention' ELSE s.import_state END AS import_state, w.claimed_by, u.name AS claimer_name, w.state,
      w.done_at, w.done_by, d.name AS done_by_name, w.done_note,
      -- Plan 05 A4: the voicemail's latest live transcript, the caller's first two lines (redacted before storage).
      (SELECT array(SELECT left(u->>'text', 160) FROM jsonb_array_elements(ch->'utterances') u LIMIT 2)
        FROM transcripts t, jsonb_array_elements(t.channels) ch
        WHERE t.segment_id = w.segment_id AND t.deleted_at IS NULL AND (ch->>'channel')::int = 1
          AND t.revision = (SELECT max(revision) FROM transcripts WHERE segment_id = w.segment_id) LIMIT 1) AS transcript,
      -- Who Fennec has on the caller's number, the same lookup the Calls list reads (lib/calls/query.ts).
      (SELECT m.matches FROM contact_matches m WHERE m.client_id = w.client_id AND m.e164 = cn.e164 AND cn.number_class = 'presented') AS fennec,
      w.client_id, CASE WHEN cn.number_class = 'presented' THEN ${savedContactSql(sql`w.client_id`, sql`cn.e164`)} END AS saved
    FROM worklist_items w
    JOIN clients c ON c.id = w.client_id
    LEFT JOIN numbers n ON n.id = w.number_id
    LEFT JOIN caller_numbers cn ON cn.interaction_id = w.interaction_id
    LEFT JOIN recording_segments s ON s.id = w.segment_id
    LEFT JOIN users u ON u.id = w.claimed_by
    LEFT JOIN users d ON d.id = w.done_by
    WHERE w.tenant_id = ${tenantId} AND ${state === "done"
      ? sql`w.state = 'done' AND (w.done_at IS NULL OR w.done_at > clock_timestamp() - make_interval(days => ${DONE_DAYS}))` : sql`w.state IN ('open', 'claimed')`}
    ORDER BY w.created_at DESC, w.id DESC ${state === "done" ? sql`LIMIT ${Math.min(Math.max(limit, 1), 500)}` : sql``}`);
  return { items: rows.map(r => ({
    id: r.id, kind: r.kind, interactionId: r.interaction_id, createdAt: new Date(r.created_at).toISOString(),
    numberLabel: r.number_label, clientLabel: r.client_label, callerNumber: r.caller_number, callerClass: r.caller_class ?? null, reason: r.reason,
    voicemail: r.segment_id ? { segmentId: r.segment_id, durationMs: r.duration_ms, importState: r.import_state ?? "pending" } : null,
    // A done item keeps its last claimer: the person who returned the call.
    claimedBy: r.claimed_by ?{ userId: r.claimed_by, name: r.claimer_name ?? "" } : null,
    state: r.state, calledBackInteractionId: r.called_back,
    transcript: r.kind === "voicemail" && r.transcript?.length ? r.transcript : null,
    callerDisplay: r.caller_number ? displayCallerNumber(r.caller_number) : null, contact: contactView(r.fennec), fennecOwner: fennecOwner(r.fennec, viewerEmail),
    clientId: r.client_id, savedContact: r.saved ?? null,
    doneAt: r.done_at ? new Date(r.done_at).toISOString() : null, doneBy: r.done_by ? { userId: r.done_by, name: r.done_by_name ?? "" } : null,
    doneNote: r.done_note,
  })) };
}
