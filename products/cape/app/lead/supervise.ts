import { AGENT_CONNECTION_UNSAFE, SOFTPHONE_UNCONFIGURED } from "../console/refusals";

/**
 * Stage 5e (plan 04 Phase 4): listen, whisper, barge — the lead's words, as one pure module the Team board, the monitor
 * strip and the unit tests share. Shapes are the engine's (`GET /api/lead/agents`, `GET /api/lead/supervise`).
 */
export type Mode = "listen" | "whisper" | "barge";
export const MODES: readonly Mode[] = ["listen", "whisper", "barge"];
export type Availability = "yes" | "unproven" | "unsupported";
export type EndReason = "stopped" | "call-ended" | "lead-left" | "scope_recheck" | "external_transfer" | "sensitive_pause" | "superseded" | "join_failed"
  | "mode_unproven" | "lead_busy";
/** The system's own drop to listen. */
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
/** Someone monitoring an agent's call, as the Team board's agent row says it. */
export interface AgentSupervision { id: string; byName: string; mine: boolean; mode: Mode }

/** The key's name, and the verb the refusals use. */
export const KEY_NAMES: Record<Mode, string> = { listen: "Listen", whisper: "Whisper", barge: "Barge" };
const DOING: Record<Mode, string> = { listen: "Listening", whisper: "Whispering", barge: "Barging in" };

/** "Jamie", "Jamie and Priya", "Jamie, Priya and Alex". */
export function names(list: readonly string[], fallback = "the agent"): string {
  if (!list.length) return fallback;
  return list.length === 1 ? list[0] : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}

/** m:ss, or h:mm:ss past the hour. */
export function clockOf(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

/** Why a mode key can't be pressed, in words; null when it can. `agent` is whose call it is. */
export function modeWhy(mode: Mode, state: ModeState | undefined, agent: string): string | null {
  switch (state) {
    case "yes": case undefined: return null;
    case "unproven": return `${DOING[mode]} isn’t proven on this line yet.`;
    case "unsupported": return `${DOING[mode]} isn’t available on this line.`;
    case "mode_taken": return "Someone is already coaching or on this call.";
    case "party_cap": return "This call already has three people on it.";
    case "no_agent": return `Nobody to coach: ${agent === "the agent" ? "the agent has" : `${agent} has`} left the call.`;
  }
}

/** What a 409 from start or mode says. */
export function refusalWords(code: string, agent: string, mode: Mode): string {
  switch (code) {
    // The engine's lead_busy: Available, or on a call (ringing, connected, wrap-up), in the console.
    case "lead_busy": return "You’re taking calls in the console. Go offline there to listen in.";
    case "mode_unproven": return modeWhy(mode, "unproven", agent)!;
    case "mode_unsupported": return modeWhy(mode, "unsupported", agent)!;
    case "mode_taken": case "party_cap": case "no_agent": return modeWhy(mode, code, agent)!;
    case "recording_paused": return `${agent} paused the recording for sensitive details. Listen again once it’s resumed.`;
    case "scope": return "You can’t monitor this client’s calls.";
    case "call_ended": case "ended": return `${agent}’s call has ended.`;
    // The engine's `not_on_call` is a live call without both sides in its room yet — an outbound call still ringing, a
    // caller not yet put through — never an ended one.
    case "not_on_call": return `${agent}’s call isn’t connected yet. Listen once ${agent} and the other side are both on it.`;
    case "already_monitoring": return "You’re already listening to this call.";
    case "not_found": return "That call isn’t being monitored any more.";
    // The engine's named refusals: none of them is helped by trying again.
    case "softphone_unconfigured": return SOFTPHONE_UNCONFIGURED;
    case "agent_connection_unsafe": return AGENT_CONNECTION_UNSAFE;
    case "provider_unconfigured": return "No phone provider is connected yet, so nobody can listen in. A manager connects one in Settings → Provider.";
    case "phone_system_reconnecting": return "Reconnecting to the phone system. Try again in a few seconds.";
    default: return "Couldn’t start listening. Try again.";
  }
}

/**
 * The key's reason on the Team board: the instance's line first, then the lead's own console, then this call.
 * `taken`: another lead whispers or barges on this call; `parties`: people on it now; `paused` (5e review M4): the
 * agent has the recording paused for sensitive details, which the engine refuses a start for (`recording_paused`) —
 * `agent` is whose call it is. A line that refuses all three modes alike gives the three keys one reason, in
 * listening's words (plan 04: "Listening isn't available on this line").
 */
export function boardWhy(mode: Mode, args: { supervise: Record<Mode, Availability>; leadBusy: boolean; listening: boolean;
  taken: boolean; parties: number | null; paused?: boolean; agent?: string }): string | null {
  const alike = MODES.every(m => args.supervise[m] === args.supervise[mode]);
  const line = modeWhy(alike ? "listen" : mode, args.supervise[mode], "the agent");
  if (line) return line;
  if (args.leadBusy) return refusalWords("lead_busy", "", mode);
  if (args.paused) return refusalWords("recording_paused", args.agent ?? "The agent", mode);
  if (args.listening) return "Stop listening to the other call first.";
  if (mode !== "listen" && args.taken) return modeWhy(mode, "mode_taken", "");
  if (mode === "barge" && args.parties !== null && args.parties >= 3) return modeWhy(mode, "party_cap", "");
  return null;
}

/** "Sam is listening" on the agent's card (another lead's session), or the lead's own. */
export function monitoredWords(s: AgentSupervision): string {
  if (s.mine) return s.mode === "whisper" ? "You’re coaching" : s.mode === "barge" ? "You’re on the call" : "You’re listening";
  return s.mode === "whisper" ? `${s.byName} is coaching` : s.mode === "barge" ? `${s.byName} is on the call` : `${s.byName} is listening`;
}

/** The strip's headline, before its clock. */
export function stripHeadline(view: Pick<LeadSupervisionView, "state" | "mode" | "appliedMode" | "agentNames" | "coaching">, fallbackAgent: string): string {
  const who = names(view.agentNames, fallbackAgent);
  if (view.state === "joining") return `Connecting to ${view.agentNames[0] ?? fallbackAgent}’s call…`;
  // 5e review M2: in the room, nothing read back yet — never claimed as listening from the join's document.
  if (view.appliedMode === null) return "Checking your line…";
  if (view.appliedMode !== null && view.mode !== view.appliedMode) return `Switching to ${view.mode === "listen" ? "listening" : view.mode}…`;
  if (view.mode === "whisper") return `Coaching ${view.coaching ?? who}`;
  if (view.mode === "barge") return `On the call with ${who}`;
  return `Listening to ${who}`;
}

/** Who hears the lead now, under the "You" meter: the mode the provider PROVED (null: not read back yet). */
export function heardBy(mode: Mode | null, coaching: string | null): string {
  if (mode === null) return "checking who hears you";
  if (mode === "whisper") return `${coaching ?? "the agent"} hears you`;
  if (mode === "barge") return "everyone hears you";
  return "nobody hears you";
}

/**
 * Why the session ended; null for the lead's own Stop (the strip just closes). `s`: the ended session — a `lead-left`
 * right after a drop from whisper that never landed is the coached agent leaving (a transfer): Twilio ends a coach's call
 * with her coachee's (founder ruling), so it is said as that, not as her own line dropping. `agent`: who she coached.
 */
export function endedWords(reason: EndReason, agent: string, s?: Pick<LeadSupervisionView, "dropped" | "appliedMode">): string | null {
  if (reason === "lead-left" && s?.dropped?.reason === "coached_agent_left" && s.appliedMode === "whisper")
    return `Listening ended: ${agent} left the call while you were coaching. Press Listen to listen again.`;
  switch (reason) {
    case "stopped": return null;
    case "call-ended": return "The call ended.";
    case "lead-left": return "Your line dropped. Listening ended.";
    case "scope_recheck": return "Listening ended: you can no longer monitor this call.";
    case "external_transfer": return "Listening ended: the caller was transferred to an outside number.";
    case "sensitive_pause": return `Listening ended: ${agent} paused the recording for sensitive details.`;
    case "superseded": return "Listening moved to another call.";
    case "join_failed": return "Couldn’t connect you to the call.";
    case "mode_unproven": return "Listening ended: Cape couldn’t confirm your line was muted.";
    case "lead_busy": return "Listening ended: you went available in the console.";
  }
}

/**
 * The system's own drop to listen: from whisper when the coached agent left, from barge when the agent made the call a
 * three-way (TX-10: a barging lead counts as one of its three parties). `who` is that agent.
 */
export function droppedWords(reason: DropReason, who: string | null): string {
  // 5e review C1: the line read back louder than asked (or never proved the mode asked): muted, back to listening.
  if (reason === "mode_unproven") return "Cape couldn’t confirm your line, so you’re muted and listening.";
  return reason === "party_cap" ? `${who ?? "The agent"} made it a three-way, so you’re listening now.` : `${who ?? "The agent"} left the call, so you’re listening now.`;
}
