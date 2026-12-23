import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { CUSTOMERS, PHONE } from "@/lib/place-names";

export type AlertTone = "urgent" | "warning" | "info";
export interface LeadAlert {
  id: string; kind: string; at: string; tone: AlertTone; title: string; detail: string | null; interactionId: string | null;
  acknowledged: { byName: string; at: string } | null;
}
const ALERT_DAYS = 7;

export async function listAlerts(): Promise<{ alerts: LeadAlert[]; open: number }> {
  const rows = await db.execute<{ id: string; at: Date; interaction_id: string | null; payload: Record<string, unknown>; agent_name: string | null;
    ack_by: string | null; ack_at: Date | null }>(sql`
    SELECT e.id, e.recorded_at AS at, e.interaction_id, e.payload,
      (SELECT COALESCE(NULLIF(u.name, ''), u.email) FROM users u WHERE u.id = e.payload->>'userId') AS agent_name,
      ack.by_name AS ack_by, ack.at AS ack_at
    FROM call_events e
    LEFT JOIN LATERAL (SELECT COALESCE(NULLIF(u.name, ''), u.email) AS by_name, k.recorded_at AS at FROM call_events k
      JOIN users u ON u.id = k.payload->>'byUserId'
      WHERE k.type = 'alert.acknowledged' AND k.payload->>'eventId' = e.id ORDER BY k.log_position LIMIT 1) ack ON TRUE
    WHERE e.type = 'alert.raised' AND e.recorded_at > clock_timestamp() - ${ALERT_DAYS} * interval '1 day'
    ORDER BY (ack.at IS NULL) DESC, e.log_position DESC LIMIT 60`);
  const alerts = rows.map(r => ({ id: r.id, at: new Date(r.at).toISOString(), interactionId: r.interaction_id, kind: String(r.payload.kind ?? "unknown"),
    ...describeAlert(r.payload, r.agent_name), acknowledged: r.ack_at ? { byName: r.ack_by ?? "", at: new Date(r.ack_at).toISOString() } : null }));
  return { alerts, open: alerts.filter(a => !a.acknowledged).length };
}

const count = (n: unknown, one: string, many: string) => `${n} ${Number(n) === 1 ? one : many}`;
const duration = (seconds: number) => seconds >= 60 && seconds % 60 === 0 ? count(seconds / 60, "minute", "minutes") : count(seconds, "second", "seconds");

/** What Cape did about a pause the call recorded through: never a re-pause it didn't make. */
function undoneDetail(p: Record<string, unknown>): string {
  const held = "the recording will be held for review.";
  if (typeof p.autoRepause === "number") return `${PHONE} paused it again on its own. They've been told not to take card or ID details until that is confirmed; ${held}`;
  switch (p.capped ? "capped" : p.notRepaused) {
    case "capped": return `${PHONE} stopped re-pausing it after 3 tries. They've been told not to take card or ID details; ${held}`;
    case "call_ended": return `The call ended before ${PHONE} could pause it again; ${held}`;
    case "recording_stopped": return `The recording stopped before ${PHONE} could pause it again; ${held}`;
    case "resume_asked": return `${PHONE} didn’t pause it again: a Resume had already been asked. The recording will be held for review.`;
    default: return `${PHONE} didn’t pause it again. They've been told not to take card or ID details; ${held}`;
  }
}

function sweepWords(sweep: unknown): string {
  const s = String(sweep ?? "");
  if (s.startsWith("reservations:")) return "Keeping the call budget";
  if (s.startsWith("recording")) return "Recording calls";
  if (s.startsWith("supervis")) return "Listening in on calls";
  if (/^(hold|transfer|consult)/.test(s)) return "Holds, transfers and consults";
  if (s === "callback") return "Scheduled callbacks";
  if (/^(assignment|queue-visit|pending-offline)/.test(s)) return "Offering calls to agents";
  if (/^(agent|early-join|room-end|operation-deadline|observation|instruction-receipt|reconcile|normalize)/.test(s)) return "Following calls with the phone provider";
  return "A background step";
}

/** An alert in a lead's words: what happened and, where it helps, what it means. Never the engine's raw reason alone. */
export function describeAlert(p: Record<string, unknown>, agentName: string | null): { tone: AlertTone; title: string; detail: string | null } {
  switch (p.kind) {
    case "missed_offers":
      return { tone: "warning", title: `${agentName ?? "An agent"} missed ${count(p.misses, "call", "calls")} in a row`,
        detail: "Set to Away (missed calls). No calls ring for them until they press “I’m back” or you set them available on their card." };
    case "caller_stranded":
      return { tone: "urgent", title: "A caller may be stuck", detail: p.reason === "redirect_not_taken" ? "Their move to voicemail could not be confirmed."
        : p.reason === "redirect_refused_repeatedly" ? "The phone provider refused to move them to voicemail, more than once."
        : `${PHONE} keeps failing on a step of their call.` };
    case "tick_item_failed":
      return { tone: "warning", title: `${PHONE} is skipping a failing step`, detail: `${sweepWords(p.sweep)}${p.repeat ? `, still failing (alert ${Number(p.repeat) + 1})` : ""}. ${PHONE} retries it on every pass; the server's log names it (${String(p.sweep ?? "unknown")}).` };
    case "recording_import_failed":
      return { tone: "warning", title: "A call recording could not be saved", detail: p.attempts ? `Gave up after ${count(p.attempts, "attempt", "attempts")}.` : null };
    case "recording_not_started":
      return { tone: "warning", title: "A call’s recording did not start", detail: "The call went ahead without a recording." };
    case "report_projection_failed":
    case "report_projection_failing":
      return { tone: "warning", title: "Statistics are behind", detail: "Some calls are not in Statistics yet. They are added once the step succeeds." };
    // Never call it "PCI".
    case "recording_pause_unverified":
      return { tone: "urgent", title: `${agentName ?? "An agent"}'s recording pause couldn't be confirmed`,
        detail: "They've been told not to take card or ID details. The call may still be recording." };
    case "recording_pause_limit":
      return { tone: "warning", title: `${agentName ?? "An agent"}'s recording has been paused for ${duration(Number(p.limitSeconds))}`,
        detail: "They've been prompted to resume. Recording stays paused until a person resumes it." };
    case "recording_pause_gap_not_found":
      return { tone: "urgent", title: Array.isArray(p.undone) && p.undone.length ? "A call recorded during a sensitive-details pause" : "A paused stretch couldn't be found in a recording",
        detail: "The recording is held for review: only managers can play it, and it isn't sent to AI." };
    case "recording_pause_undone":
      return { tone: "urgent", title: `${agentName ?? "An agent"}'s call recorded during a sensitive-details pause`,
        detail: undoneDetail(p) };
    case "fennec_undelivered":
      return { tone: "warning", title: `${CUSTOMERS} hasn't taken ${count(p.calls ?? 1, "call", "calls")}`,
        detail: "Settings → Recording and AI lists them. Fix what it says, then press Send again." };
    case "outage_voicemail_imported":
      return { tone: "info", title: "A voicemail left during an outage was recovered", detail: "It is waiting in Follow-ups." };
    // Nothing is freed on its own.
    case "reservation_expired":
      return { tone: "warning", title: "A call’s budget hold was never settled",
        detail: `Its amount still counts against the call budget: ${PHONE} frees nothing on its own. Tell whoever runs ${PHONE}; the server’s log names it.` };
    default:
      return { tone: "warning", title: String(p.kind ?? "Alert").replace(/_/g, " "), detail: null };
  }
}
