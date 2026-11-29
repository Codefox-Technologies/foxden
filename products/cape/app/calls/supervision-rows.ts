import type { TimelineEvent } from "./types";

/**
 * Stage 5e (plan 04 Phase 4): a lead's monitoring on the call timeline — `supervision.started`, `.mode_changed` and
 * `.ended`, with `who` the lead and `detail` the server's bits joined " · ", the reason before the mode:
 *  - started: "<mode>" ("listen");
 *  - mode_changed by the lead: "<to-mode>" ("whisper"); by the system: "<reason> · listen" ("coached_agent_left · listen",
 *    or "party_cap · listen" when the agent made it a three-way while the lead was barging);
 *  - ended: "<end reason> · <mode at the end>" ("stopped · listen", "sensitive_pause · whisper").
 * Null for any other event.
 */
const STARTED: Record<string, string> = { listen: "started listening", whisper: "started coaching", barge: "joined the call" };
const SWITCHED: Record<string, string> = { listen: "went back to listening", whisper: "switched to whisper", barge: "switched to barge" };
const STOPPED: Record<string, string> = { listen: "stopped listening", whisper: "stopped coaching", barge: "left the call" };
const ENDS: Record<string, string> = { stopped: "Stopped by the lead", "call-ended": "The call ended", "lead-left": "The lead’s line dropped",
  scope_recheck: "Ended: the lead could no longer monitor this call", external_transfer: "Ended: the caller went to an outside number",
  sensitive_pause: "Ended: the recording was paused for sensitive details", superseded: "Ended: the lead moved to another call",
  join_failed: "The lead’s line didn’t connect" };

export function supervisionRow(e: Pick<TimelineEvent, "type" | "who" | "detail">): { title: string; detail: string | null } | null {
  if (!e.type.startsWith("supervision.")) return null;
  const lead = e.who ?? "A lead";
  const bits = (e.detail ?? "").split(" · ").filter(Boolean);
  // Two bits: the reason first, then the mode; one bit: the mode alone (started, a lead's own switch).
  const [reason, mode] = bits.length > 1 ? [bits[0], bits[1]] : [null, bits[0] ?? null];
  if (e.type === "supervision.started") return { title: `${lead} ${(mode && STARTED[mode]) ?? "started monitoring"}`, detail: null };
  if (e.type === "supervision.mode_changed") {
    if (reason === "coached_agent_left") return { title: `${lead} is listening: the coached agent left the call`, detail: null };
    if (reason === "party_cap") return { title: `${lead} is listening: the call became a three-way`, detail: null };
    return { title: `${lead} ${(mode && SWITCHED[mode]) ?? "changed mode"}`, detail: null };
  }
  if (e.type === "supervision.ended") {
    // An older single-bit detail carried the reason alone.
    const why = reason ?? (mode && ENDS[mode] ? mode : null);
    return { title: `${lead} ${(reason && mode && STOPPED[mode]) ?? "stopped listening"}`, detail: why ? ENDS[why] ?? null : null };
  }
  return { title: `${lead} · ${e.type.slice("supervision.".length).replaceAll("_", " ")}`, detail: e.detail };
}

/**
 * 5e review M3: what call detail says about a lead's whisper and the recording — only what the recording's profile has
 * evidence for (`captures_whisper`): `no` (the harness measured channel 2), `yes`, or `unknown`, said as unknown and
 * never as "not in the recording". Null with no whisper on the call.
 */
export function coachingWords(captures: "yes" | "no" | "unknown" | null): string | null {
  switch (captures) {
    case null: return null;
    case "no": return "Coaching isn’t in the recording; a lead’s whisper is heard by the agent only.";
    case "yes": return "A lead whispered on this call. Coaching may be in the recording.";
    case "unknown": return "A lead whispered on this call. Whether coaching is in the recording isn’t known for this line yet.";
  }
}
