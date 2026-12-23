import { AGENT_CONNECTION_UNSAFE, SOFTPHONE_UNCONFIGURED } from "../console/refusals";

/** The shapes are the engine's (`GET /api/lead/agents`, `GET /api/lead/supervise`). */
export type Mode = "listen" | "whisper" | "barge";
export const MODES: readonly Mode[] = ["listen", "whisper", "barge"];
export type Availability = "yes" | "unproven" | "unsupported";
export type EndReason = "stopped" | "call-ended" | "lead-left" | "scope_recheck" | "external_transfer" | "sensitive_pause" | "superseded" | "join_failed"
  | "mode_unproven" | "lead_busy";
export type DropReason = "coached_agent_left" | "party_cap" | "mode_unproven";
export type ModeState = Availability | "mode_taken" | "party_cap" | "no_agent";
export interface LeadSupervisionView {
  id: string; interactionId: string; state: "joining" | "live" | "ended";
  mode: Mode; appliedMode: Mode | null; agentNames: string[]; coaching: string | null;
  startedAt: string; joinedAt: string | null;
  modes: Record<Mode, ModeState>;
  dropped: { from: "whisper" | "barge"; to: "listen"; reason: DropReason; at: string } | null;
  ended: { at: string; reason: EndReason } | null;
  agentToldOnListen: boolean;
}
export interface AgentSupervision { id: string; byName: string; mine: boolean; mode: Mode }

export const KEY_NAMES: Record<Mode, string> = { listen: "Listen in", whisper: "Coach", barge: "Join the call" };
const DOING: Record<Mode, string> = { listen: "Listening in", whisper: "Coaching", barge: "Joining the call" };

function names(list: readonly string[], fallback = "the agent"): string {
  if (!list.length) return fallback;
  return list.length === 1 ? list[0] : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}

export function clockOf(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

/** Why a mode key can't be pressed, in words; null when it can. `agent` is whose call it is. */
export function modeWhy(mode: Mode, state: ModeState | undefined, agent: string): string | null {
  switch (state) {
    case "yes": case undefined: return null;
    case "unproven": return `${DOING[mode]} hasn’t been tested on this phone provider yet, so it’s off.`;
    case "unsupported": return `${DOING[mode]} isn’t possible with this phone provider.`;
    case "mode_taken": return "Someone is already coaching or on this call.";
    case "party_cap": return "This call already has three people on it.";
    case "no_agent": return `Nobody to coach: ${agent === "the agent" ? "the agent has" : `${agent} has`} left the call.`;
  }
}

export function refusalWords(code: string, agent: string, mode: Mode): string {
  switch (code) {
    case "lead_busy": return "You’re taking calls on the Phone page. Go offline there to listen in.";
    case "mode_unproven": return modeWhy(mode, "unproven", agent)!;
    case "mode_unsupported": return modeWhy(mode, "unsupported", agent)!;
    case "mode_taken": case "party_cap": case "no_agent": return modeWhy(mode, code, agent)!;
    case "recording_paused": return `${agent} paused the recording for private details. Listen in again once it’s resumed.`;
    case "scope": return "You can’t listen in to this client’s calls. Ask a manager for access.";
    case "call_ended": case "ended": return `${agent}’s call has ended.`;
    // The engine's `not_on_call` is a live call without both sides in its room yet (an outbound call still ringing, a
    // caller not yet put through), never an ended one.
    case "not_on_call": return `${agent}’s call isn’t connected yet. Listen in once ${agent} and the other side are both on it.`;
    case "already_monitoring": return "You’re already listening in to this call.";
    case "not_found": return "You’re no longer listening in to that call.";
    case "softphone_unconfigured": return SOFTPHONE_UNCONFIGURED;
    case "agent_connection_unsafe": return AGENT_CONNECTION_UNSAFE;
    case "provider_unconfigured": return "No phone provider is connected yet, so nobody can listen in. A manager connects one in Settings → Phone provider.";
    case "phone_system_reconnecting": return "Reconnecting to the phone system. Try again in a few seconds.";
    default: return "Couldn’t start listening in. Try again.";
  }
}

/** The engine refuses a start while the recording is paused for sensitive details (`paused`). */
export function boardWhy(mode: Mode, args: { supervise: Record<Mode, Availability>; leadBusy: boolean; listening: boolean;
  taken: boolean; parties: number | null; paused?: boolean; agent?: string }): string | null {
  const alike = MODES.every(m => args.supervise[m] === args.supervise[mode]);
  const line = modeWhy(alike ? "listen" : mode, args.supervise[mode], "the agent");
  if (line) return line;
  if (args.leadBusy) return refusalWords("lead_busy", "", mode);
  if (args.paused) return refusalWords("recording_paused", args.agent ?? "The agent", mode);
  if (args.listening) return "Stop listening in to the other call first.";
  if (mode !== "listen" && args.taken) return modeWhy(mode, "mode_taken", "");
  if (mode === "barge" && args.parties !== null && args.parties >= 3) return modeWhy(mode, "party_cap", "");
  return null;
}

export function monitoredWords(s: AgentSupervision): string {
  if (s.mine) return s.mode === "whisper" ? "You’re coaching" : s.mode === "barge" ? "You’ve joined the call" : "You’re listening in";
  return s.mode === "whisper" ? `${s.byName} is coaching` : s.mode === "barge" ? `${s.byName} has joined the call` : `${s.byName} is listening in`;
}

export function stripHeadline(view: Pick<LeadSupervisionView, "state" | "mode" | "appliedMode" | "agentNames" | "coaching">, fallbackAgent: string): string {
  const who = names(view.agentNames, fallbackAgent);
  if (view.state === "joining") return `Connecting to ${view.agentNames[0] ?? fallbackAgent}’s call…`;
  // Never claimed as listening from the join's document.
  if (view.appliedMode === null) return "Checking who can hear you…";
  if (view.appliedMode !== null && view.mode !== view.appliedMode) return `Switching to ${KEY_NAMES[view.mode].toLowerCase()}…`;
  if (view.mode === "whisper") return `Coaching ${view.coaching ?? who}`;
  if (view.mode === "barge") return `In the call with ${who}`;
  return `Listening in to ${who}`;
}

/** The mode the provider PROVED (null: not read back yet). */
export function heardBy(mode: Mode | null, coaching: string | null): string {
  if (mode === null) return "checking who hears you";
  if (mode === "whisper") return `only ${coaching ?? "the agent"} hears you`;
  if (mode === "barge") return "everyone hears you";
  return "nobody hears you";
}

/**
 * Null for the lead's own Stop (the strip just closes). A `lead-left` right after a drop from whisper that never landed is the
 * coached agent leaving: Twilio ends a coach's call with her coachee's, so it is not said as her own line dropping.
 */
export function endedWords(reason: EndReason, agent: string, s?: Pick<LeadSupervisionView, "dropped" | "appliedMode">): string | null {
  if (reason === "lead-left" && s?.dropped?.reason === "coached_agent_left" && s.appliedMode === "whisper")
    return `Listening in ended: ${agent} left the call while you were coaching. Press Listen in to listen again.`;
  switch (reason) {
    case "stopped": return null;
    case "call-ended": return "The call ended.";
    case "lead-left": return "Your connection dropped. Listening in ended.";
    case "scope_recheck": return "Listening in ended: you can no longer listen to this call.";
    case "external_transfer": return "Listening in ended: the caller was transferred to an outside number.";
    case "sensitive_pause": return `Listening in ended: ${agent} paused the recording for private details.`;
    case "superseded": return "You’re now listening in to another call.";
    case "join_failed": return "Couldn’t connect you to the call.";
    case "mode_unproven": return "Listening in ended: it couldn’t be confirmed that the caller can’t hear you.";
    case "lead_busy": return "Listening in ended: you went available on the Phone page.";
  }
}

/** A barging lead counts as one of a three-way's three parties. */
export function droppedWords(reason: DropReason, who: string | null): string {
  if (reason === "mode_unproven") return "It couldn’t be confirmed who hears you, so you’re muted and listening in.";
  return reason === "party_cap" ? `${who ?? "The agent"} added a third person, so you’re listening in now.` : `${who ?? "The agent"} left the call, so you’re listening in now.`;
}
