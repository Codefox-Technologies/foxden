/**
 * Help's first line (den canon v9, 7.8; gate G3): what the screen in front of you shows, written only from what it
 * shows, and never the same words on two screens. Longest matching route wins.
 */
const ABOUT: [route: string, about: string][] = [
  ["/console", "Your phone. Go available to take calls from the queues you are in; a waiting caller rings here with what Cape knows about the number. On a call: hold, mute, transfer, consult a colleague and pause the recording, then choose an outcome in wrap-up. While you are offline it shows your worklist, callbacks and today's calls."],
  ["/dialer", "A dial pad for outbound calls: the number you are calling from, which you can switch to a line in another country, a keypad, and Call. The call itself opens on the console."],
  ["/calls", "Every call you can see, newest first: when it started, the number and line, who took it, how long it ran, its outcome and whether a recording is ready. Filter by period, direction and outcome; open a call for its recording and transcript."],
  ["/calls/", "One call: its facts, the recording on two channels (the caller, and what the caller heard), the transcript that follows the playhead, the AI summary when there is one, and every event in the call's timeline."],
  ["/calls/:caller", "Every call with this number, so you can see what happened before you call back."],
  ["/worklist", "What is waiting for someone to act: voicemails and missed calls to return, and the callbacks booked for you or your team, with when each is due."],
  ["/lead", "Your team right now: who is available, ringing, on a call or in wrap-up, the callers waiting in each queue and for how long, and the callbacks booked across the team."],
  ["/lead/label", "Blind labelling: a call's transcript without its outcome, so you can choose the outcome yourself and check how often agents and the AI agree."],
  ["/reports", "How the lines did over a period: calls answered and missed, how long callers waited, outcomes, and the outbound campaigns, with each figure opening the calls it counts."],
  ["/admin", "What this instance still needs before it can take calls, in order, with a link to each setting."],
  ["/admin/provider", "The phone provider Cape places and receives calls through, whether it answers, and the credentials it uses."],
  ["/admin/numbers", "The phone numbers callers dial, which line each one is, and which queue it rings."],
  ["/admin/queue", "The queues calls wait in, who is in each one, and what a caller hears while they wait."],
  ["/admin/transfers", "Where agents may transfer a caller: colleagues, queues and outside numbers."],
  ["/admin/do-not-call", "Numbers Cape will never dial, and why each one is on the list."],
  ["/admin/lists", "Contact lists for outbound calling: their imports, the rows kept or refused, and which campaigns use them."],
  ["/admin/campaigns", "Outbound campaigns: which list each one dials, when, how fast, and how far it has got."],
  ["/admin/outcome-sets", "The outcomes an agent chooses from in wrap-up, grouped into the sets each line uses."],
  ["/admin/calling", "The rules every outbound call passes first: calling hours, caller ID, consent, and the spending limit."],
  ["/admin/hours", "When each line is open, its time zone, and what a caller hears when it is closed."],
  ["/admin/users", "Who can sign in to this instance, with which role, and the invitations still open."],
  ["/admin/recording", "Which calls are recorded, what callers are told, and how long recordings are kept."],
  ["/admin/ai", "Transcripts, summaries and drafts: whether the AI service answers and what it is allowed to do."],
  ["/admin/fennec", "The link to Fennec: whether calls reach it, and the recent deliveries with their result."],
  ["/admin/access-log", "Who opened which recording or transcript, and when."],
];

export function helpFor(pathname: string): string {
  // A caller's history is /calls/<id>/caller, a call is /calls/<id>; both sit under the list's own route.
  const route = /^\/calls\/[^/]+\/caller$/.test(pathname) ? "/calls/:caller" : /^\/calls\/[^/]+$/.test(pathname) ? "/calls/" : pathname;
  let best: [string, string] | undefined;
  for (const entry of ABOUT) if ((route === entry[0] || route.startsWith(entry[0] + "/")) && (!best || entry[0].length > best[0].length)) best = entry;
  return best?.[1] ?? "This page of Cape Calls.";
}
