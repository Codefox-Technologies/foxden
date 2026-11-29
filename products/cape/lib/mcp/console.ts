import { z } from "zod/v3";
import * as back from "@/app/api/agent/back/route";
import * as callRequest from "@/app/api/agent/call-request/route";
import * as callbackZone from "@/app/api/agent/callback-zone/route";
import * as consent from "@/app/api/agent/consent/route";
import * as consult from "@/app/api/agent/consult/route";
import * as consultAction from "@/app/api/agent/consult/[id]/[action]/route";
import * as decline from "@/app/api/agent/decline/route";
import * as dialBasis from "@/app/api/agent/dial-basis/route";
import * as fennecContact from "@/app/api/agent/fennec-contact/route";
import * as hangup from "@/app/api/agent/hangup/route";
import * as hold from "@/app/api/agent/hold/route";
import * as leave from "@/app/api/agent/leave/route";
import * as lines from "@/app/api/agent/lines/route";
import * as offers from "@/app/api/agent/offers/route";
import * as offerCaller from "@/app/api/agent/offers/[interactionId]/caller/route";
import * as outcomeSet from "@/app/api/agent/outcome-set/route";
import * as power from "@/app/api/agent/power/route";
import * as preview from "@/app/api/agent/preview/route";
import * as previewSkip from "@/app/api/agent/preview/skip/route";
import * as recording from "@/app/api/agent/recording/route";
import * as status from "@/app/api/agent/status/route";
import * as transferTargets from "@/app/api/agent/transfer-targets/route";
import * as transfer from "@/app/api/agent/transfer/route";
import * as wrapup from "@/app/api/agent/wrapup/route";
import { wrapUpAi } from "@/lib/ai/draft-types";
import { OUTCOME_CODE_PATTERN } from "@/lib/campaigns/types";
import { CONSULT_NOTE_MAX } from "@/lib/engine/consult";
import { TRANSFER_NOTE_MAX } from "@/lib/engine/transfer";
import { consentPost } from "@/lib/outbound/consent";
import { DESTROY, READ, SET, WRITE, id, tool } from "./define";

/**
 * The console's work on a live call: what a server call can do for the agent while her own console holds the audio.
 * Each control is the console's own route, with her open console's session ref (`session: true`), so it acts on the
 * call her console is on and is refused exactly as her console's would be. Going available, accepting an offer, the
 * phone line itself stay in the browser. Dialling out is asked of the console
 * (`place_call`), which dials it itself.
 */
const interactionId = z.string().regex(/^int_[A-Za-z0-9]{16}$/).describe(id("call (int_…)", "list_calls or the live call your console is on"));
const call = z.object({ interactionId }).strict();
// ponytail: copies of the routes' local body schemas (Next lets a route file export only its handlers). The route still
// validates, so a drift is a 400 naming the field, never a wrong write.
const target = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("agent"), userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/) }).strict(),
  z.object({ kind: z.literal("queue"), queueId: z.string().regex(/^que_[A-Za-z0-9]{16}$/) }).strict(),
  z.object({ kind: z.literal("external"), destinationId: z.string().regex(/^xtd_[A-Za-z0-9]{16}$/) }).strict(),
]).describe("Who takes the call: a colleague (userId, from list_transfer_targets), a queue, or an allowlisted outside number by its id; never a typed number.");
const consultTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("agent"), userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/) }).strict(),
  z.object({ kind: z.literal("external"), destinationId: z.string().regex(/^xtd_[A-Za-z0-9]{16}$/) }).strict(),
]).describe("A colleague (userId) or an allowlisted outside number by its id, from list_transfer_targets.");
const wrapupBody = z.object({ interactionId, outcome: z.string().regex(OUTCOME_CODE_PATTERN).describe("An outcome key of this call's set, from get_call_outcome_set."),
  note: z.string().max(500).optional(), markDone: z.boolean().optional().describe("Finish the worklist item or callback this call returned."),
  callback: z.object({ dueAt: z.string().datetime({ offset: true }), owner: z.enum(["me", "team"]), requested: z.boolean() }).strict().optional()
    .describe("Book a callback in the same save; get_callback_time_zone says which zone the time is read in."),
  ai: wrapUpAi.optional(), outcomeSetId: z.string().min(1).max(64).optional(), outcomeSetVersion: z.number().int().min(1).optional(),
  optOut: z.boolean().optional().describe("An inbound caller asked not to be called again.") }).strict();

// ponytail: a copy of `call-request/route.ts`'s body schema, as above.
const placeCallBody = z.object({
  to: z.string().min(1).max(40).describe("The number to call, best in international form with its country code (+…). A number without one is read in the home country (update_calling_settings)."),
  purpose: z.enum(["reply", "service", "sales"]).describe("The kind of call, as the dial pad asks: reply (returning their call), service, or sales. Whether your team may make it is Settings → Calling's rule."),
  fromNumberId: z.string().regex(/^num_[A-Za-z0-9_]{1,40}$/).nullable().optional().describe(id("line (num_…) to call from", "list_my_lines; omitted, the console's own choice")),
  fennecContactId: z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/).nullable().optional().describe("The Fennec contact the call is about (its id in Fennec): the call is filed on that contact, as Fennec's Call with Cape does."),
}).strict();

export const consoleTools = [
  tool({ name: "place_call", title: "Place a call", screen: "/console", route: callRequest, method: "POST", path: "/api/agent/call-request", session: true,
    body: placeCallBody, hints: { ...WRITE, openWorld: true },
    description: "Ask your open Cape console to call a number. The console dials it on its next poll, exactly as its Call button does (the same rules: hours, countries, do-not-call, your team's kinds of call), once it is free; it never dials over a call. The answer waits a few seconds and usually already says `dialling` with the call's `interactionId`, or `refused` with why. Then get_placed_call (or get_call, get_call_transcript) follows it. One request waits at a time; one nobody's console took in 60 s expires." }),
  tool({ name: "get_placed_call", title: "A placed call's progress", screen: "/console", route: callRequest, method: "GET", path: "/api/agent/call-request", hints: READ,
    query: z.object({ requestId: z.string().regex(/^clr_[A-Za-z0-9]{16}$/).describe(id("call request (clr_…)", "place_call")) }),
    description: "Where a call from place_call is: pending (waiting for your console), dialling with the call's progress (calling, ringing, connected, ended, and its result), refused (why), or expired. After it ends, get_call_transcript and get_call give the transcript, summary and the outcome you saved." }),
  tool({ name: "list_my_lines", title: "My lines", screen: "/console", route: lines, method: "GET", path: "/api/agent/lines", session: true, hints: READ,
    description: "The lines your console can call from, the fallback line, and the kinds of call your team may make." }),
  tool({ name: "list_transfer_targets", title: "Transfer targets", screen: "/console", route: transferTargets, method: "GET", path: "/api/agent/transfer-targets", session: true, hints: READ,
    description: "Who a call can go to: colleagues with their state, the queues, and the allowlisted outside numbers (the transfer picker)." }),
  tool({ name: "get_call_outcome_set", title: "A call's outcomes", screen: "/console", route: outcomeSet, method: "GET", path: "/api/agent/outcome-set", hints: READ,
    query: z.object({ interactionId }), description: "The outcomes a call's wrap-up takes (its campaign's set in the version it was dialled under, or the built-in one). Only for a call you were on." }),
  tool({ name: "get_callback_time_zone", title: "Callback time zone", screen: "/console", route: callbackZone, method: "GET", path: "/api/agent/callback-zone", hints: READ,
    query: z.object({ interactionId }), description: "The time zone a callback booked on this call is read in: the callee's, from their number, else the line's. Only for a call you were on." }),
  tool({ name: "get_call_consent", title: "Consent on a call", screen: "/console", route: consent, method: "GET", path: "/api/agent/consent", hints: READ,
    query: z.object({ interactionId }), description: "What the other party said about sales calls on this call, as recorded. Empty for a call that is not yours." }),
  tool({ name: "record_call_consent", title: "Record consent on a call", screen: "/console", route: consent, method: "POST", path: "/api/agent/consent", body: consentPost, hints: WRITE,
    description: "Record that the other party gave or refused consent to sales calls, against the call's recording; only by an agent on the call, while it is live and recorded." }),
  tool({ name: "hold_call", title: "Hold or resume the caller", screen: "/console", route: hold, method: "POST", path: "/api/agent/hold", session: true, hints: SET,
    body: z.object({ interactionId, hold: z.boolean().describe("true holds, false resumes.") }).strict(),
    description: "Put the caller on hold (they hear hold music; capped at an hour) or take them off it." }),
  tool({ name: "hang_up_call", title: "Hang up", screen: "/console", route: hangup, method: "POST", path: "/api/agent/hangup", session: true, body: call,
    hints: DESTROY, confirm: "interactionId",
    description: "End the call for everyone on it, the customer too. Your console goes to wrap-up." }),
  tool({ name: "leave_call", title: "Leave a shared call", screen: "/console", route: leave, method: "POST", path: "/api/agent/leave", session: true, body: call, hints: WRITE,
    description: "Leave a consult or three-way while the caller's call goes on with the colleague. Refused `not_shared` when nobody else is on it (use hang_up_call)." }),
  tool({ name: "transfer_call", title: "Transfer a call", screen: "/console", route: transfer, method: "POST", path: "/api/agent/transfer", session: true,
    body: z.object({ interactionId, target, note: z.string().max(TRANSFER_NOTE_MAX).optional() }).strict(), hints: { ...DESTROY, idempotent: false }, confirm: "interactionId",
    description: "Blind-transfer the caller: your leg ends now (your console goes to wrap-up) and the call goes to the target; a refused transfer comes back to you as an offer." }),
  tool({ name: "start_consult", title: "Consult before handing over", screen: "/console", route: consult, method: "POST", path: "/api/agent/consult", session: true,
    body: z.object({ interactionId, target: consultTarget, note: z.string().max(CONSULT_NOTE_MAX).optional() }).strict(), hints: WRITE,
    description: "Put the caller on hold and ring a colleague (or an allowlisted outside number) to talk first. Then finish_consult hands over, joins all three, or goes back." }),
  tool({ name: "finish_consult", title: "Finish a consult", screen: "/console", route: consultAction, method: "POST", path: "/api/agent/consult/[id]/[action]", session: true,
    params: { id: { arg: "consultId", describe: "The consult (csl_…), from start_consult." },
      action: { arg: "action", describe: "complete (hand the caller over), conference (three-way), cancel (back to the caller), or take (the colleague takes the caller)." } },
    hints: WRITE, description: "Finish the consult you are in: hand over, three-way, back to the caller, or (as the colleague) take the caller." }),
  tool({ name: "set_recording_pause", title: "Pause or resume recording", screen: "/console", route: recording, method: "POST", path: "/api/agent/recording", session: true,
    body: z.object({ interactionId, action: z.enum(["pause", "resume"]) }).strict(), hints: SET,
    description: "Pause the call's recording while the caller gives sensitive details, or resume it. A pause counts only once the phone provider has confirmed it." }),
  tool({ name: "wrap_up_call", title: "Wrap up a call", screen: "/console", route: wrapup, method: "POST", path: "/api/agent/wrapup", session: true, body: wrapupBody, hints: WRITE,
    description: "Save a call's wrap-up: its outcome (from get_call_outcome_set), a note, and optionally a callback booked in the same save; a Do-not-call outcome lists the number. Only by an agent who was on the call." }),
  tool({ name: "decline_offer", title: "Decline an offer", screen: "/console", route: decline, method: "POST", path: "/api/agent/decline", session: true, body: call, hints: SET,
    description: "Decline a call offered to your console: a transfer to you fails back at once; a queue call is not offered to you again for 60 s." }),
  tool({ name: "come_back_from_away", title: "I'm back", screen: "/console", route: back, method: "POST", path: "/api/agent/back", session: true, body: z.object({}).strict(), hints: SET,
    description: "Come out of Away (missed calls) so your console is offered calls again." }),
  tool({ name: "get_preview_card", outside: true, title: "Preview card", screen: "/console", route: preview, method: "GET", path: "/api/agent/preview", hints: READ,
    description: "The lead you hold to call now, if any, and the lists you may call from. Nothing is taken." }),
  tool({ name: "take_next_preview_lead", outside: true, title: "Take the next lead", screen: "/console", route: preview, method: "POST", path: "/api/agent/preview",
    body: z.object({ listId: z.string().regex(/^lst_[A-Za-z0-9]{16}$/).nullable().optional() }).strict(), hints: WRITE,
    description: "Hold the next lead to call (on that list, or any you may call), for you alone until you call or skip it. Calling it stays on the console." }),
  tool({ name: "skip_preview_lead", title: "Skip a lead", screen: "/console", route: previewSkip, method: "POST", path: "/api/agent/preview/skip",
    body: z.object({ leadId: z.string().regex(/^led_[A-Za-z0-9]{16}$/) }).strict(), hints: WRITE, description: "Skip the lead you hold (or move on after its call)." }),
  tool({ name: "get_power_dialing", title: "Power dialling", screen: "/console", route: power, method: "GET", path: "/api/agent/power", hints: READ,
    description: "Your console's power run (or none) and the power campaigns you may start one on." }),
  tool({ name: "control_power_run", title: "Pause or stop power dialling", screen: "/console", route: power, method: "POST", path: "/api/agent/power", session: true,
    body: z.object({ action: z.enum(["pause", "stop"]) }).strict(), hints: SET,
    description: "Pause your power run after this call, or stop it. Starting and resuming a run stay on the console: its countdown dials the next customer, and only the agent sitting at it can be on that line." }),
  // The rest of what the console shows without audio.
  tool({ name: "get_console_status", outside: true, title: "My console's live state", screen: "/console", route: status, method: "GET", path: "/api/agent/status", session: true, hints: READ,
    query: z.object({ interactionId: interactionId.optional().describe("A call your console is joining: adds `leg`, whether your join on it is confirmed."),
      wrapup: interactionId.optional().describe("The call you are wrapping up: adds `draft`, its AI wrap-up draft (access-logged when ready) for wrap_up_call's `ai`.") }),
    description: "What your open console shows about the call it is on, read the way its own status poll reads it: your hold (and the seconds left before the hour cap), the outbound call's progress, the consult or three-way you are in, the recording pause, a team lead monitoring you, your power run, and a forced offline waiting for this call to end. Use it before hold_call, finish_consult, set_recording_pause or wrap_up_call." }),
  tool({ name: "list_my_offers", title: "Calls offered to me", screen: "/console", route: offers, method: "GET", path: "/api/agent/offers", session: true,
    hints: SET,
    description: "The calls ringing on your console right now (queue calls, transfers, a colleague's consult, a team lead's assignment), whether you are Away after missed offers, a forced offline waiting, and a placed call your console has not dialled yet. It is the console's own offer poll, so an offer it lists counts as shown to you. Answering stays in the browser (it connects the audio); decline_offer turns one down, come_back_from_away ends Away." }),
  tool({ name: "get_offer_caller_history", outside: true, title: "Who is calling", screen: "/console", route: offerCaller, method: "GET", path: "/api/agent/offers/[interactionId]/caller",
    session: true, params: { interactionId: { arg: "interactionId", describe: id("call (int_…) offered to you or that you are on", "list_my_offers") } }, hints: READ,
    description: "The offer card's caller history: the last five contacts from the number behind a call offered to your console (or that you are on) in the last 90 days, with the centre's time zone. Not offered to you and not found are the same 404. Access-logged." }),
  tool({ name: "get_dial_basis", title: "Before you dial", screen: "/console", route: dialBasis, method: "GET", path: "/api/agent/dial-basis", session: true, hints: READ,
    query: z.object({ to: z.string().min(1).max(40).describe("The number about to be dialled, best in international form (+…)."),
      fromNumberId: z.string().regex(/^num_[A-Za-z0-9_]{1,40}$/).optional().describe(id("line (num_…) you chose to call from", "list_my_lines")) }),
    description: "What the dial pad shows for a number before Call: whether they called this client in the last 30 days (a reply), whether they are a known customer (service), and the line the call would go out on, with why. Read it to choose place_call's purpose and line; the dial decides again." }),
  tool({ name: "get_fennec_contact", outside: true, title: "The Fennec contact on a number", screen: "/console/dial", route: fennecContact, method: "GET", path: "/api/agent/fennec-contact", hints: READ,
    query: z.object({ to: z.string().regex(/^\+[1-9]\d{6,14}$/).describe("The number, in international form (+ and digits)."),
      contact: z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/).optional().describe("The Fennec contact id the call is about, when you have one.") }),
    description: "Who the Call with Cape sheet is about: the named Fennec contact when Fennec has them on that number, else the number's one match, else null. Asked of Fennec by Cape for a client whose Fennec link is on and your console is signed in for. At most 30 a minute." }),
];
