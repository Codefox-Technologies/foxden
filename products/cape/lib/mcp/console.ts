import { z } from "zod/v3";
import * as action from "@/app/api/agent/[action]/route";
import * as callRequest from "@/app/api/agent/call-request/route";
import * as callbackZone from "@/app/api/agent/callback-zone/route";
import * as consent from "@/app/api/agent/consent/route";
import * as consultAction from "@/app/api/agent/consult/[id]/[action]/route";
import * as dialBasis from "@/app/api/agent/dial-basis/route";
import * as fennecContact from "@/app/api/agent/fennec-contact/route";
import * as fennecLead from "@/app/api/agent/fennec-lead/route";
import * as lines from "@/app/api/agent/lines/route";
import * as offers from "@/app/api/agent/offers/route";
import * as offerCaller from "@/app/api/agent/offers/[interactionId]/caller/route";
import * as outcomeSet from "@/app/api/agent/outcome-set/route";
import * as power from "@/app/api/agent/power/route";
import * as preview from "@/app/api/agent/preview/route";
import * as previewSkip from "@/app/api/agent/preview/skip/route";
import * as status from "@/app/api/agent/status/route";
import * as transferTargets from "@/app/api/agent/transfer-targets/route";
import * as wrapup from "@/app/api/agent/wrapup/route";
import * as wrapupSkip from "@/app/api/agent/wrapup/skip/route";
import { wrapUpAi } from "@/lib/ai/draft-types";
import { OUTCOME_CODE_PATTERN } from "@/lib/campaigns/types";
import { CONSULT_NOTE_MAX } from "@/lib/engine/consult";
import { TRANSFER_NOTE_MAX } from "@/lib/engine/transfer";
import { CALL_ID, leadInput } from "@/lib/fennec/lead";
import { consentPost } from "@/lib/outbound/consent";
import { CUSTOMERS, PHONE } from "@/lib/place-names";
import { DESTROY, READ, SET, WRITE, id, tool } from "./define";

/**
 * The console's work on a live call: what a server call can do for the agent while her own console holds the audio.
 * Each control is the console's own route, with her open console's session ref (`session: true`), so it acts on the
 * call her console is on and is refused exactly as her console's would be. Going available, accepting an offer, the
 * phone line itself stay in the browser. Dialling out is asked of the console
 * (`place_call`), which dials it itself.
 */
const interactionId = z.string().regex(/^int_[A-Za-z0-9]{16}$/).describe(id("call (int_…)", "list_calls or the live call on your Phone page"));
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
const wrapupBody = z.object({ interactionId, outcome: z.string().regex(OUTCOME_CODE_PATTERN).describe("One of this call's outcomes (its key), from get_call_outcome_set."),
  note: z.string().max(500).optional(), markDone: z.boolean().optional().describe("Finish the follow-up (a missed call or voicemail) or callback this call returned."),
  callback: z.object({ dueAt: z.string().datetime({ offset: true }), owner: z.enum(["me", "team"]), requested: z.boolean() }).strict().optional()
    .describe("Book a callback in the same save; get_callback_time_zone says which zone the time is read in."),
  ai: wrapUpAi.optional(), outcomeSetId: z.string().min(1).max(64).optional(), outcomeSetVersion: z.number().int().min(1).optional(),
  optOut: z.boolean().optional().describe("An inbound caller asked not to be called again.") }).strict();

// ponytail: a copy of `call-request/route.ts`'s body schema, as above.
const placeCallBody = z.object({
  to: z.string().min(1).max(40).describe("The number to call, best in international form with its country code (+…). A number without one is read in the home country (update_calling_settings)."),
  purpose: z.enum(["reply", "service", "sales"]).describe("The reason for the call, as the dial pad asks: reply (returning their call), service, or sales. Whether your team may make it is a rule on Settings → Calling rules."),
  fromNumberId: z.string().regex(/^num_[A-Za-z0-9_]{1,40}$/).nullable().optional().describe(id("number you call from (num_…)", "list_my_lines; omitted, the Phone page's own choice")),
  fennecContactId: z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/).nullable().optional().describe(`The contact in ${CUSTOMERS} the call is about (its id there): the call is filed on that contact, as the Call from ${PHONE} button in ${CUSTOMERS} does.`),
}).strict();

export const consoleTools = [
  tool({ name: "place_call", title: "Place a call", screen: "/console", route: callRequest, method: "POST", path: "/api/agent/call-request", session: true,
    body: placeCallBody, hints: { ...WRITE, openWorld: true },
    description: "Ask your open Phone page to call a number. The Phone page dials it on its next poll, exactly as its Call button does, once it is free. The same rules apply: countries, the do-not-call list and the limits always; while Settings → Calling rules lets agents call any number (the default), a reply or service call needs no hours and no earlier contact, and a sales call keeps every rule (hours, the reasons for a call your team may use, consent); it never dials over a call. The answer waits a few seconds and usually already says `dialling` with the call's `interactionId`, or `refused` with why. Then get_placed_call (or get_call, get_call_transcript) follows it. One request waits at a time; one no Phone page took in 60 s expires." }),
  tool({ name: "get_placed_call", title: "A placed call's progress", screen: "/console", route: callRequest, method: "GET", path: "/api/agent/call-request", hints: READ,
    query: z.object({ requestId: z.string().regex(/^clr_[A-Za-z0-9]{16}$/).describe(id("call request (clr_…)", "place_call")) }),
    description: "Where a call from place_call is: pending (waiting for your Phone page), dialling with the call's progress (calling, ringing, connected, ended, and its result), refused (why), or expired. After it ends, get_call_transcript and get_call give the transcript, summary and the outcome you saved." }),
  tool({ name: "list_my_lines", title: "Numbers I can call from", screen: "/console", route: lines, method: "GET", path: "/api/agent/lines", session: true, hints: READ,
    description: "The numbers you can call from on the Phone page, the fallback number, and the reasons for a call your team may use." }),
  tool({ name: "list_transfer_targets", title: "Transfer targets", screen: "/console", route: transferTargets, method: "GET", path: "/api/agent/transfer-targets", session: true, hints: READ,
    description: "Who a call can go to: colleagues with their state, the queues, and the allowlisted outside numbers (the transfer picker)." }),
  tool({ name: "get_call_outcome_set", title: "A call's outcomes", screen: "/console", route: outcomeSet, method: "GET", path: "/api/agent/outcome-set", hints: READ,
    query: z.object({ interactionId }), description: "The outcomes the after-call form offers for a call (its campaign's call outcomes in the version it was dialled under, or the built-in ones). Only for a call you were on." }),
  tool({ name: "get_callback_time_zone", title: "Callback time zone", screen: "/console", route: callbackZone, method: "GET", path: "/api/agent/callback-zone", hints: READ,
    query: z.object({ interactionId }), description: "The time zone a callback booked on this call is read in: the callee's, from their number, else that of your team's number on the call. Only for a call you were on." }),
  tool({ name: "get_call_consent", title: "Consent on a call", screen: "/console", route: consent, method: "GET", path: "/api/agent/consent", hints: READ,
    query: z.object({ interactionId }), description: "What the other party said about sales calls on this call, as recorded. Empty for a call that is not yours." }),
  tool({ name: "record_call_consent", title: "Record consent on a call", screen: "/console", route: consent, method: "POST", path: "/api/agent/consent", body: consentPost, hints: WRITE,
    description: "Record that the other party gave or refused consent to sales calls, against the call's recording; only by an agent on the call, while it is live and recorded." }),
  tool({ name: "hold_call", title: "Hold or resume the caller", screen: "/console", route: action, method: "POST", path: "/api/agent/hold", at: { action: "hold" }, session: true, hints: SET,
    body: z.object({ interactionId, hold: z.boolean().describe("true holds, false resumes.") }).strict(),
    description: "Put the caller on hold (they hear hold music; capped at an hour) or take them off it." }),
  tool({ name: "hang_up_call", title: "Hang up", screen: "/console", route: action, method: "POST", path: "/api/agent/hangup", at: { action: "hangup" }, session: true, body: call,
    hints: DESTROY, confirm: "interactionId",
    description: "End the call for everyone on it, the customer too. Your Phone page goes to the after-call form." }),
  tool({ name: "leave_call", title: "Leave a shared call", screen: "/console", route: action, method: "POST", path: "/api/agent/leave", at: { action: "leave" }, session: true, body: call, hints: WRITE,
    description: "Leave a call where you asked a colleague, or a three-way, while the caller's call goes on with the colleague. Refused `not_shared` when nobody else is on it (use hang_up_call)." }),
  tool({ name: "transfer_call", title: "Transfer a call", screen: "/console", route: action, method: "POST", path: "/api/agent/transfer", at: { action: "transfer" }, session: true,
    body: z.object({ interactionId, target, note: z.string().max(TRANSFER_NOTE_MAX).optional() }).strict(), hints: { ...DESTROY, idempotent: false }, confirm: "interactionId",
    description: "Blind-transfer the caller: your leg ends now (your Phone page goes to the after-call form) and the call goes to the target; a refused transfer comes back to you as an offer." }),
  tool({ name: "start_consult", title: "Ask a colleague before handing over", screen: "/console", route: action, method: "POST", path: "/api/agent/consult", at: { action: "consult" }, session: true,
    body: z.object({ interactionId, target: consultTarget, note: z.string().max(CONSULT_NOTE_MAX).optional() }).strict(), hints: WRITE,
    description: "Put the caller on hold and ring a colleague (or an allowlisted outside number) to talk first. Then finish_consult hands over, joins all three, or goes back." }),
  tool({ name: "finish_consult", title: "Finish asking a colleague", screen: "/console", route: consultAction, method: "POST", path: "/api/agent/consult/[id]/[action]", session: true,
    params: { id: { arg: "consultId", describe: "The ask-a-colleague call (csl_…), from start_consult." },
      action: { arg: "action", describe: "complete (hand the caller over), conference (three-way), cancel (back to the caller), or take (the colleague takes the caller)." } },
    hints: WRITE, description: "Finish asking a colleague: hand over, three-way, back to the caller, or (as the colleague) take the caller." }),
  tool({ name: "set_recording_pause", title: "Pause or resume recording", screen: "/console", route: action, method: "POST", path: "/api/agent/recording", at: { action: "recording" }, session: true,
    body: z.object({ interactionId, action: z.enum(["pause", "resume"]) }).strict(), hints: SET,
    description: "Pause the call's recording while the caller gives sensitive details, or resume it. A pause counts only once the phone provider has confirmed it." }),
  tool({ name: "wrap_up_call", title: "Save notes and outcome", screen: "/console", route: wrapup, method: "POST", path: "/api/agent/wrapup", session: true, body: wrapupBody, hints: WRITE,
    description: "Save a call's after-call form: its outcome (from get_call_outcome_set), a note, and optionally a callback booked in the same save; a Do-not-call outcome puts the number on the do-not-call list. Only by an agent who was on the call." }),
  tool({ name: "skip_wrap_up", title: "Skip the notes", screen: "/console", route: wrapupSkip, method: "POST", path: "/api/agent/wrapup/skip", session: true, body: call, hints: SET,
    description: "Skip a call's after-call form when there is nothing to note: no outcome or note is saved and you are ready for the next call. A callback this call dialled is due again. Only by an agent who was on the call." }),
  tool({ name: "decline_offer", title: "Decline an offer", screen: "/console", route: action, method: "POST", path: "/api/agent/decline", at: { action: "decline" }, session: true, body: call, hints: SET,
    description: "Decline a call offered to your Phone page: a transfer to you fails back at once; a queue call is not offered to you again for 60 s." }),
  tool({ name: "come_back_from_away", title: "I'm back", screen: "/console", route: action, method: "POST", path: "/api/agent/back", at: { action: "back" }, session: true, body: z.object({}).strict(), hints: SET,
    description: "Come out of Away (missed calls) so your Phone page is offered calls again." }),
  tool({ name: "get_preview_card", outside: true, title: "Call lists: the person you hold", screen: "/outreach", route: preview, method: "GET", path: "/api/agent/preview", hints: READ,
    description: "The person you hold from a call list (with whether each of their numbers can be called now), if any, and the call lists you may work through with how many people are left. Nothing is taken." }),
  tool({ name: "take_next_preview_lead", outside: true, title: "Take the next person from a call list", screen: "/outreach", route: preview, method: "POST", path: "/api/agent/preview",
    body: z.object({ listId: z.string().regex(/^lst_[A-Za-z0-9]{16}$/).nullable().optional() }).strict(), hints: WRITE,
    description: "Hold the next person to call (on that call list, or any you may call), for you alone until you call or skip them. Calling them stays on the Phone page." }),
  tool({ name: "skip_preview_lead", title: "Skip a person on a call list", screen: "/outreach", route: previewSkip, method: "POST", path: "/api/agent/preview/skip",
    body: z.object({ leadId: z.string().regex(/^led_[A-Za-z0-9]{16}$/) }).strict(), hints: WRITE, description: "Skip the person you hold (back to the end of the list), or, after you called them, move on to the next person." }),
  tool({ name: "get_power_dialing", title: "Auto-dial", screen: "/outreach", route: power, method: "GET", path: "/api/agent/power", hints: READ,
    description: "Your auto-dial run, or none, and the call lists' campaigns you may start one on." }),
  tool({ name: "control_power_run", title: "Pause or stop auto-dial", screen: "/outreach", route: power, method: "POST", path: "/api/agent/power", session: true,
    body: z.object({ action: z.enum(["pause", "stop"]) }).strict(), hints: SET,
    description: "Pause your auto-dial run after this call, or stop it. Starting and resuming stay on the Call lists page: its countdown dials the next person, and only the agent sitting at it can be on those calls." }),
  // The rest of what the console shows without audio.
  tool({ name: "get_console_status", outside: true, title: "My Phone page's live state", screen: "/console", route: status, method: "GET", path: "/api/agent/status", session: true, hints: READ,
    query: z.object({ interactionId: interactionId.optional().describe("A call your Phone page is joining: adds `leg`, whether your join on it is confirmed."),
      wrapup: interactionId.optional().describe("The call whose after-call form you are filling in: adds `draft`, the AI draft of its notes and outcome (kept in the Activity log when ready) for wrap_up_call's `ai`.") }),
    description: "What your open Phone page shows about the call it is on, read the way its own status poll reads it: your hold (and the seconds left before the hour cap), the outbound call's progress, the colleague you asked or the three-way you are in, the recording pause, a team lead listening in on you, your auto-dial run, and a take-offline waiting for this call to end. Use it before hold_call, finish_consult, set_recording_pause or wrap_up_call." }),
  tool({ name: "list_my_offers", title: "Calls offered to me", screen: "/console", route: offers, method: "GET", path: "/api/agent/offers", session: true,
    hints: SET,
    description: "The calls ringing on your Phone page right now (queue calls, transfers, a colleague asking you, a team lead's assignment), whether you are Away after missed offers, a take-offline waiting, and a placed call your Phone page has not dialled yet. It is the Phone page's own offer poll, so an offer it lists counts as shown to you. Answering stays in the browser (it connects the audio); decline_offer turns one down, come_back_from_away ends Away." }),
  tool({ name: "get_offer_caller_history", outside: true, title: "Who is calling", screen: "/console", route: offerCaller, method: "GET", path: "/api/agent/offers/[interactionId]/caller",
    session: true, params: { interactionId: { arg: "interactionId", describe: id("call (int_…) offered to you or that you are on", "list_my_offers") } }, hints: READ,
    description: "The offer card's caller history: the last five contacts from the number behind a call offered to your Phone page (or that you are on) in the last 90 days, with the centre's time zone. Not offered to you and not found are the same 404. Kept in the Activity log." }),
  tool({ name: "get_dial_basis", title: "Before you dial", screen: "/console", route: dialBasis, method: "GET", path: "/api/agent/dial-basis", session: true, hints: READ,
    query: z.object({ to: z.string().min(1).max(40).describe("The number about to be dialled, best in international form (+…)."),
      fromNumberId: z.string().regex(/^num_[A-Za-z0-9_]{1,40}$/).optional().describe(id("number you chose to call from (num_…)", "list_my_lines")),
      clientId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/).optional().describe("Only this client's numbers (cli_…): a contact's or a call's client, so the call goes out on that client's number; null `line` when it has none.") }),
    description: "What the dial pad shows for a number before Call: whether they called this client in the last 30 days (a reply), whether they are a known customer (service), and the number the call would go out from, with why. Read it to choose place_call's `purpose` (the reason for the call) and the number to call from; the dial decides again." }),
  tool({ name: "get_fennec_contact", outside: true, title: `The contact in ${CUSTOMERS} on a number`, screen: "/console/dial", route: fennecContact, method: "GET", path: "/api/agent/fennec-contact", hints: READ,
    query: z.object({ to: z.string().regex(/^\+[1-9]\d{6,14}$/).describe("The number, in international form (+ and digits)."),
      contact: z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/).optional().describe(`The id in ${CUSTOMERS} of the contact the call is about, when you have one.`) }),
    description: `Who a call started from ${CUSTOMERS} is about: the contact you name when ${CUSTOMERS} has them on that number, else the number's one match, else null. ${PHONE} asks ${CUSTOMERS}, for a client whose link to ${CUSTOMERS} is on and your Phone page is signed in for. At most 30 a minute.` }),
  tool({ name: "get_call_fennec_contact", outside: true, title: `Who ${CUSTOMERS} has on a call`, screen: "/console", route: fennecLead, method: "GET", path: "/api/agent/fennec-lead", hints: READ,
    query: z.object({ interactionId: z.string().regex(CALL_ID).describe(id("call", "list_calls or list_my_offers")),
      about: z.literal("know").optional().describe("know: instead of who it is, what is worth knowing before talking to them.") }),
    description: `Who ${CUSTOMERS} has on a call's number: \`people\` (one to five), an empty \`people\` when ${CUSTOMERS} answered that nobody has it (add_fennec_lead then adds the caller), or null while the call's client is not linked to ${CUSTOMERS}, the number was withheld or ${CUSTOMERS} has not answered. A call you may open, or one ringing for you. With \`about: "know"\`, \`know\` instead: a few lines on that one person, what they have not answered, what is still to do for them and what was last said; empty when there is nothing, or you may not open ${CUSTOMERS}.` }),
  tool({ name: "add_fennec_lead", outside: true, title: `Add a caller to ${CUSTOMERS} as a lead`, screen: "/console", route: fennecLead, method: "POST", path: "/api/agent/fennec-lead", body: leadInput,
    hints: { ...SET, openWorld: true },
    description: `Add as a lead: the caller of a call ${CUSTOMERS} has nobody on becomes a lead in ${CUSTOMERS}, with the call's number, the \`name\` you give (else the number) and a link back to the call; yours there when ${CUSTOMERS} has a user with your email. Answers the card to show (the lead, with its address in ${CUSTOMERS}). A second call for the same call answers the same lead. Refused while the call's client is not linked to ${CUSTOMERS}, or the caller withheld their number. Kept in the Activity log.` }),
];
