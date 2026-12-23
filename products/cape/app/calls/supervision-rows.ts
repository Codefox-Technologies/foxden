import type { TimelineEvent } from "./types";

/**
 * `detail` is the server's bits joined " · ", the reason before the mode: "listen", "party_cap · listen", "stopped · listen".
 * Null for any other event.
 */
const STARTED: Record<string, string> = { listen: "started listening in", whisper: "started coaching", barge: "joined the call" };
const SWITCHED: Record<string, string> = { listen: "went back to listening in", whisper: "started coaching", barge: "joined the call" };
const STOPPED: Record<string, string> = { listen: "stopped listening in", whisper: "stopped coaching", barge: "left the call" };
const ENDS: Record<string, string> = { stopped: "Stopped by the lead", "call-ended": "The call ended", "lead-left": "The team lead’s line dropped",
  scope_recheck: "Ended: the team lead could no longer listen in on this call", external_transfer: "Ended: the caller went to an outside number",
  sensitive_pause: "Ended: the recording was paused for sensitive details", superseded: "Ended: the team lead moved to another call",
  join_failed: "The team lead’s line didn’t connect" };

export function supervisionRow(e: Pick<TimelineEvent, "type" | "who" | "detail">): { title: string; detail: string | null } | null {
  if (!e.type.startsWith("supervision.")) return null;
  const lead = e.who ?? "A team lead";
  const bits = (e.detail ?? "").split(" · ").filter(Boolean);
  const [reason, mode] = bits.length > 1 ? [bits[0], bits[1]] : [null, bits[0] ?? null];
  if (e.type === "supervision.started") return { title: `${lead} ${(mode && STARTED[mode]) ?? "started listening in"}`, detail: null };
  if (e.type === "supervision.mode_changed") {
    if (reason === "coached_agent_left") return { title: `${lead} is listening in: the agent being coached left the call`, detail: null };
    if (reason === "party_cap") return { title: `${lead} is listening in: a third person joined the call`, detail: null };
    return { title: `${lead} ${(mode && SWITCHED[mode]) ?? "changed mode"}`, detail: null };
  }
  if (e.type === "supervision.ended") {
    const why = reason ?? (mode && ENDS[mode] ? mode : null);
    return { title: `${lead} ${(reason && mode && STOPPED[mode]) ?? "stopped listening in"}`, detail: why ? ENDS[why] ?? null : null };
  }
  return { title: `${lead} · ${e.type.slice("supervision.".length).replaceAll("_", " ")}`, detail: e.detail };
}

/**
 * Only what the recording's profile has evidence for: `unknown` is said as unknown, never as "not in the recording". Null with
 * no whisper on the call.
 */
export function coachingWords(captures: "yes" | "no" | "unknown" | null): string | null {
  switch (captures) {
    case null: return null;
    case "no": return "A team lead coached the agent on this call. Coaching isn’t in the recording: only the agent heard it.";
    case "yes": return "A team lead coached the agent on this call. The coaching may be in the recording.";
    case "unknown": return "A team lead coached the agent on this call. It isn’t known yet whether coaching is in recordings on this line.";
  }
}
