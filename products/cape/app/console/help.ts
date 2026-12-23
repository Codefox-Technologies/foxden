import { CUSTOMERS, PHONE } from "@/lib/place-names";

const ABOUT: [route: string, about: string][] = [
  ["/console", "Your phone. Go available to take calls; a waiting caller rings here with what is known about the number. On a call: hold, mute, transfer, ask a colleague and pause the recording, then write your notes and outcome after it. Between calls, Make a call dials any number or a contact you search for by name, and the page shows your headset check and what is waiting for you in Follow-ups."],
  ["/calls", "Every call you can see, newest first, a page at a time: when, the number, which way it went, its result, how long it ran, who took it, and whether it has a recording, a voicemail or a note. Search by name or number, filter by day, direction, result and more, or use the Missed, Voicemail and Recorded tabs. Call back from any row; open a call for everything about it."],
  ["/calls/", "One call: how long it rang and lasted, the recording (the caller, and what the caller heard), the summary and transcript, the notes and outcome saved after the call, and what happened, step by step. Call back, or see all calls with this number."],
  ["/calls/:caller", "All calls with this number: how many were answered and missed, anything waiting in Follow-ups, and every call with its notes, so you know what happened before you call back."],
  ["/contacts", "The people your team has saved, with their numbers and the last call with each. Search by name, company or number, add someone with New contact, open a name to change it, or call them from their row. Archived shows the contacts taken off the list; a team lead or a manager can restore one."],
  ["/worklist", "Your follow-ups: missed calls and voicemails to return, and the callbacks booked for you or your team, with when each is due."],
  ["/outreach", "Call lists: take the next person from a list, see whether each of their numbers can be called now, then call, skip or move on. Auto-dial calls the next person for you. A manager also uploads lists here, says how each one is called, and pauses or finishes it."],
  ["/lead", "Your team right now: who is available, ringing, on a call or writing up after a call, the callers waiting in each queue and for how long, and the callbacks booked across the team."],
  ["/reports", "Statistics for a period you choose: your own calls, time on calls and callbacks done; a team lead also sees the team's calls answered and missed, how long callers waited, the calls made and each person's figures. Each figure opens the calls it counts."],
  ["/admin", `The numbers people call you on: what each one is called, what callers hear, and the outside numbers a call can be passed to. Anything ${PHONE} still needs before it can take calls is listed first.`],
  ["/admin/hours", "When you are open, your time zone and the days that differ, then how long a caller waits before voicemail and the time for notes after a call."],
  ["/admin/calling", "The rules every outgoing call passes first: who can call whom, calling hours, the number shown and the spending limits. Its tabs hold the do-not-call list, your customers and the consent people gave, and the outcomes chosen after a call."],
  ["/admin/recording", `Which calls are recorded, what callers are told and how long recordings are kept; then transcripts and summaries, the numbers never sent to AI, and whether calls go to ${CUSTOMERS}.`],
  ["/admin/provider", `The provider ${PHONE} places and receives calls through, whether it answers, and the credentials it uses.`],
  ["/admin/users", `Who can sign in to ${PHONE} and what each person can do, and the invitations still open.`],
  ["/admin/updates", "Which version this install runs, whether a newer one is out, and how to move to it."],
  ["/admin/access-log", "Who opened which recording or transcript, and who changed which setting, and when."],
];

export function helpFor(pathname: string): string {
  const route = /^\/calls\/[^/]+\/caller$/.test(pathname) ? "/calls/:caller" : /^\/calls\/[^/]+$/.test(pathname) ? "/calls/" : pathname;
  let best: [string, string] | undefined;
  for (const entry of ABOUT) if ((route === entry[0] || route.startsWith(entry[0] + "/")) && (!best || entry[0].length > best[0].length)) best = entry;
  return best?.[1] ?? "This page of Phone.";
}
