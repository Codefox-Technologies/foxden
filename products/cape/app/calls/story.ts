import { blockedCountryOf, countryName } from "@/lib/outbound/rule-words";
import { supervisionRow } from "./supervision-rows";
import { outcomeLabel, type TimelineEvent } from "./types";

/** `index` is the event's place in the timeline, so the recording's offsets still line up. */
export type StoryRow = { index: number; at: string; title: string; detail: string | null; tone?: "danger" | "success" };

const NOT_PLACED: Record<string, string> = { "agent-not-joined": "your phone didn’t connect in time", "agent-left": "your phone line dropped",
  "agent-hung-up": "you hung up first", "room-ended": "your phone line dropped", "outbound-off": "calls out are switched off in Settings" };

const seconds = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} second${s === 1 ? "" : "s"}` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
};
const name = (e: TimelineEvent, fallback = "someone") => e.who ?? fallback;

function row(e: TimelineEvent, ctx: { startedAt: string; outbound: boolean; connected: boolean }): Omit<StoryRow, "index" | "at"> | null {
  const supervised = supervisionRow(e);
  if (supervised) return supervised;
  const them = ctx.outbound ? "They" : "The caller";
  switch (e.type) {
    case "inbound.plan_committed": return { title: "Call came in", detail: null };
    case "outbound.dial_committed": return { title: "Number dialled", detail: null };
    case "outbound.ringing": return { title: "Ringing", detail: null };
    case "outbound.answered": return { title: "They answered", detail: `After ${seconds(Date.parse(e.at) - Date.parse(ctx.startedAt))}`, tone: "success" };
    case "outbound.answered_without_agent": return { title: "They answered, but no agent was on the line", detail: null, tone: "danger" };
    case "outbound.ended": {
      const result = e.detail?.split(" · ")[0];
      return { title: "Call ended", detail: result && result !== "answered" ? outcomeLabel(result) : null };
    }
    case "outbound.not_placed": {
      const blocked = blockedCountryOf(e.detail);
      const why = blocked !== undefined ? `the phone provider doesn’t allow calls to ${blocked ? countryName(blocked) : "that country"}`
        : e.detail?.includes("suppressed") ? "the number is on the do-not-call list" : (e.detail && NOT_PLACED[e.detail]) ?? null;
      return { title: "Call not placed", detail: why ? `Because ${why}.` : null, tone: "danger" };
    }
    case "offer.accepted": return { title: e.who ? `Answered by ${e.who}` : "Answered", detail: `Rang for ${seconds(Date.parse(e.at) - Date.parse(ctx.startedAt))}`, tone: "success" };
    case "offer.released": return e.who ? { title: `Rang ${e.who}, not picked up`, detail: null } : null;
    case "agent.lost_before_join": return { title: `${name(e, "The agent")}’s phone didn’t connect`, detail: null, tone: "danger" };
    case "agent.superseded": return { title: `${name(e, "The agent")} opened Phone somewhere else`, detail: null };
    case "interaction.orphaned": return { title: "No agent left on the call", detail: null, tone: "danger" };
    case "hold.started": return { title: "Put on hold", detail: null };
    case "hold.ended": return { title: "Back from hold", detail: null };
    case "hold.capped": return { title: "On hold too long", detail: "The call was taken off hold automatically.", tone: "danger" };
    case "transfer.initiated": return { title: e.who ? `Passing to ${e.who}` : "Passing the call on", detail: null };
    case "transfer.completed": return { title: e.who ? `Passed to ${e.who}` : "Call passed on", detail: null, tone: "success" };
    case "transfer.failed": return { title: e.who ? `Couldn’t pass to ${e.who}` : "Couldn’t pass the call on", detail: null, tone: "danger" };
    case "transfer.cancelled": return { title: "Stopped passing the call on", detail: null };
    case "transfer.returned": return { title: "Call came back", detail: null };
    case "transfer.return_failed": return { title: "The call couldn’t come back", detail: null, tone: "danger" };
    case "transfer.alerting": return { title: e.who ? `Ringing ${e.who}` : "Ringing the other number", detail: null };
    case "transfer.external_ended": return { title: e.who ? `${e.who} hung up` : "The other number hung up", detail: null };
    case "transfer.external_capped": return { title: "The call to the other number ran out of time", detail: null };
    case "interaction.rescued": return { title: "Caller back in the queue", detail: null };
    case "consult.initiated": return { title: e.who ? `Asked ${e.who}` : "Asked a colleague", detail: null };
    case "consult.connected": return { title: e.who ? `Talking to ${e.who}` : "Talking to a colleague", detail: "The caller was on hold." };
    case "consult.conferenced": return { title: e.who ? `${e.who} joined the call` : "A colleague joined the call", detail: null };
    case "consult.completed": return { title: "Finished asking a colleague", detail: null };
    case "consult.cancelled": return { title: "Stopped asking a colleague", detail: null };
    case "consult.failed": return { title: e.who ? `Couldn’t reach ${e.who}` : "Couldn’t reach the colleague", detail: null, tone: "danger" };
    case "consult.owner_passed": return { title: e.who ? `Call passed to ${e.who}` : "Call passed to a colleague", detail: null };
    case "call.ended_by_agent": return { title: `${name(e, "The agent")} hung up`, detail: null };
    // A call we made that nobody picked up was never hung up on: its end says how it ended.
    case "leg.ended": return e.legRole === "customer" && (ctx.connected || !ctx.outbound) ? { title: `${them} hung up`, detail: null } : null;
    case "interaction.closed": return { title: "Call ended", detail: null };
    case "recording.capturing": return { title: "Recording started", detail: null };
    case "recording.import_failed": return { title: "The recording couldn’t be saved", detail: null, tone: "danger" };
    case "recording.deleted": return { title: "Recording deleted", detail: null };
    case "recording.paused": return { title: "Recording paused for card or ID details", detail: e.who ? `By ${e.who}` : null };
    case "recording.pause_unverified": return { title: "Recording pause not confirmed", detail: "It couldn’t be confirmed that the recording stopped.", tone: "danger" };
    case "recording.resumed": return { title: "Recording back on", detail: null };
    case "recording.pause_limit_reached": return { title: "Recording back on", detail: "The pause ran out of time." };
    case "wrapup.recorded": return { title: e.who ? `${e.who} saved the notes and outcome` : "Notes and outcome saved", detail: null };
    case "wrapup.skipped": return { title: e.who ? `${e.who} skipped the notes` : "Notes skipped", detail: null };
    case "worklist.called_back": return { title: e.who ? `Called back by ${e.who}` : "Called back", detail: null };
    case "suppression.added": return { title: "Added to the do-not-call list", detail: e.who ? `By ${e.who}` : null };
    // Hidden: the phone system's own joins, leaves and confirmations, requests before their result, import steps.
    default: return null;
  }
}

export function callStory(timeline: TimelineEvent[], call: { startedAt: string; direction?: "inbound" | "outbound" }): StoryRow[] {
  const ctx = { startedAt: call.startedAt, outbound: call.direction === "outbound", connected: false };
  const story: StoryRow[] = [];
  timeline.forEach((e, index) => {
    if (e.type === "outbound.answered" || e.type === "offer.accepted") ctx.connected = true;
    const r = row(e, ctx);
    if (r && story.at(-1)?.title !== r.title) story.push({ index, at: e.at, ...r });
  });
  return story;
}
