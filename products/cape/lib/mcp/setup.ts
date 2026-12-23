import * as repair from "@/app/api/admin/calling/repair/route";
import { repairBody } from "@/lib/admin/calling-repair";
import { z } from "zod/v3";
import * as calling from "@/app/api/admin/calling/route";
import * as callingStatus from "@/app/api/admin/calling/status/route";
import * as destinations from "@/app/api/admin/destinations/route";
import * as destination from "@/app/api/admin/destinations/[id]/route";
import * as hours from "@/app/api/admin/hours/route";
import * as days from "@/app/api/admin/hours/days/route";
import * as dayRoute from "@/app/api/admin/hours/days/[id]/route";
import * as monitoring from "@/app/api/admin/monitoring/route";
import * as monitoringClient from "@/app/api/admin/monitoring/[clientId]/route";
import * as routing from "@/app/api/admin/numbers/routing/route";
import * as numbers from "@/app/api/admin/numbers/route";
import * as numberRoute from "@/app/api/admin/numbers/[id]/route";
import * as prompts from "@/app/api/admin/prompts/route";
import * as prompt from "@/app/api/admin/prompts/[id]/route";
import * as promptAudio from "@/app/api/admin/prompts/[id]/audio/route";
import * as promptPreview from "@/app/api/admin/prompts/preview/route";
import * as queue from "@/app/api/admin/queue/route";
import * as recordingPolicy from "@/app/api/admin/recording-policy/route";
import * as release from "@/app/api/admin/recordings/[segmentId]/release/route";
import { callingPut, customerPost, limitsPost, ownSalesPost, profileBoundsPost, providerCapPost } from "@/lib/admin/calling";
import { destinationCreate, destinationPatch } from "@/lib/admin/destinations";
import { dayPost, hoursPut } from "@/lib/admin/hours";
import { monitoringPut } from "@/lib/admin/monitoring";
import { numberPatch } from "@/lib/admin/numbers";
import { queuePatch } from "@/lib/admin/queue";
import { policyPut } from "@/lib/admin/recording-policy";
import { previewRequest, promptCreate, promptPatch } from "@/lib/prompts/library";
import { UPLOAD_MAX_BYTES } from "@/lib/prompts/slots";
import { PHONE } from "@/lib/place-names";
import { DESTROY, READ, SET, WRITE, id, tool } from "./define";

const promptId = { id: { arg: "promptId", describe: id("prompt", "list_prompts") } };
const destinationId = { id: { arg: "destinationId", describe: id("transfer destination (xtd_…)", "list_transfer_destinations") } };
const clientId = { clientId: { arg: "clientId", describe: id("client", "get_monitoring_notices or get_calling_settings") } };

/** Admin's settings: Calling, Hours, Queue, Numbers and their prompts, Transfers, Recording and monitoring notices. */
export const setupTools = [
  tool({ name: "repair_calling_rule", title: "Apply one calling rule fix", screen: "/admin/calling", route: repair, method: "POST",
    path: "/api/admin/calling/repair", body: repairBody, hints: { ...SET, openWorld: true },
    description: "Apply exactly one repairs[].input from get_calling_settings. Confirm the named increase or country with the manager first. A country or Telnyx limit change also updates the carrier and checks it." }),
  tool({ name: "get_calling_settings", title: "Calling rules", screen: "/admin/calling", route: calling, method: "GET", path: "/api/admin/calling", hints: READ,
    description: "Settings → Calling rules: the countries, the default number to call from, the reasons for a call per team, call length cap, sales window, own-sales setting, the consent ledger, budgets, per-client limits, and every layer an outbound call passes. The read is kept in the Activity log (it carries the consent ledger)." }),
  tool({ name: "get_outbound_status", title: "Outbound readiness", screen: "/admin", route: callingStatus, method: "GET", path: "/api/admin/calling/status", hints: READ,
    description: "Whether each layer an outbound call passes (the engine's switch and the number to call from, countries, permissions, hours, budget) lets a typical call through. No personal data." }),
  tool({ name: "update_calling_settings", title: "Update calling rules", screen: "/admin/calling", route: calling, method: "PUT", path: "/api/admin/calling", body: callingPut, hints: SET,
    description: "Change the countries calls may go to, the default number to call from, which teams may make calls for which reasons, the maximum call length, the special-rate numbers, the call outcomes a call outside a campaign takes in the after-call form, and whether the daily budget is on (off: no call is refused for what today's calls cost). Kept in the Activity log." }),
  tool({ name: "set_own_sales_calls", title: "Own sales calls", screen: "/admin/calling", route: calling, method: "POST", path: "/api/admin/calling", body: ownSalesPost,
    fixed: { action: "own-sales" }, hints: SET, description: "Switch Codefox's own B2B sales calls on (naming the client it covers) or off, with a reason. Only on an instance that allows it." }),
  tool({ name: "add_existing_customer", title: "Add an existing customer", screen: "/admin/calling", route: calling, method: "POST", path: "/api/admin/calling", body: customerPost,
    fixed: { action: "existing-customer" }, hints: WRITE, description: "Record a number as an existing customer (with your reference), the basis a service call to it rests on." }),
  tool({ name: "set_client_outbound_limits", title: "A client's outbound limits", screen: "/admin/calling", route: calling, method: "POST", path: "/api/admin/calling", body: limitsPost,
    fixed: { action: "limits" }, hints: SET, description: "Set one client's outbound limits: live calls at once (null: as many as agents signed in), dials per day, and USD budget per day." }),
  tool({ name: "set_provider_daily_cap", title: "Provider daily cap", screen: "/admin/calling", route: calling, method: "POST", path: "/api/admin/calling", body: providerCapPost,
    fixed: { action: "provider-cap" }, hints: SET, description: `Set the phone account's daily USD cap that ${PHONE} keeps outbound spend under, for the whole install.` }),
  tool({ name: "set_provider_profile_bounds", title: "Telnyx outbound limits", screen: "/admin/calling", route: calling, method: "POST", path: "/api/admin/calling",
    body: profileBoundsPost, fixed: { action: "provider-profile" }, hints: SET,
    description: "Set the outbound profile's bounds (Telnyx outbound voice profile) for the whole install: the countries it carries, calls at once, its daily spend limit (USD) and its dearest rate (USD a minute). Telnyx keeps the old bounds until the profile is repaired (repair_provider_resource, key profile)." }),
  tool({ name: "get_hours", title: "Opening hours", screen: "/admin/hours", route: hours, method: "GET", path: "/api/admin/hours", hints: READ,
    description: "The weekly opening hours, time zone, public-holiday set and dated open or closed days." }),
  tool({ name: "set_hours", title: "Set opening hours", screen: "/admin/hours", route: hours, method: "PUT", path: "/api/admin/hours", body: hoursPut, hints: SET,
    description: "Save the weekly hours, time zone and holiday set. Callers outside them reach voicemail. Kept in the Activity log." }),
  tool({ name: "set_hours_day", title: "Open or close a date", screen: "/admin/hours", route: days, method: "POST", path: "/api/admin/hours/days", body: dayPost, hints: SET,
    description: "Mark one date open or closed with a reason; a second one for the same date replaces it. Refused until weekly hours are saved." }),
  tool({ name: "delete_hours_day", title: "Remove a dated day", screen: "/admin/hours", route: dayRoute, method: "DELETE", path: "/api/admin/hours/days/[id]",
    params: { id: { arg: "dayId", describe: id("dated day", "get_hours") } }, hints: DESTROY, confirm: "dayId", description: "Remove a dated open or closed day; the weekly hours apply to it again." }),
  tool({ name: "get_queue", title: "Queue settings", screen: "/admin/hours", route: queue, method: "GET", path: "/api/admin/queue", hints: READ,
    description: "The queue: how long a caller waits before voicemail, the time for the after-call form, whether its calls may go to AI, and the fixed limits (missed offers that set an agent Away, voicemail length)." }),
  tool({ name: "update_queue", title: "Update queue settings", screen: "/admin/hours", route: queue, method: "PATCH", path: "/api/admin/queue", body: queuePatch, hints: SET,
    description: "Change how long a caller waits, the time for the after-call form, or whether the queue's calls may go to AI. Kept in the Activity log." }),
  tool({ name: "list_numbers", title: "List numbers", screen: "/admin", route: numbers, method: "GET", path: "/api/admin/numbers", hints: READ,
    description: "The phone numbers callers ring, with their label, client, greeting and menu, and whether each is ready on this instance's phone provider." }),
  tool({ name: "get_number_routes", title: "Check incoming routes", screen: "/admin", route: routing, method: "GET", path: "/api/admin/numbers/routing",
    hints: { ...READ, openWorld: true }, description: "Check both providers for line destinations, eligible forwarding targets, stored USD rates per minute and voicemail availability. Match IDs with list_numbers." }),
  tool({ name: "route_idle_number", title: "Route calls on an idle number", screen: "/admin", route: routing, method: "PATCH", path: "/api/admin/numbers/routing",
    hints: { ...SET, openWorld: true }, body: z.object({
      id: z.string().describe("The idle line ID from get_number_routes."),
      destinationId: z.string().nullable().describe("A live line ID from this line’s choices, null for the message, or cape to stop forwarding or remove the message."),
    }).strict(),
    description: "Forward an idle number to a live line of the same client or play the no-longer-in-use message. Set destinationId to cape to remove either route, including after a switch. Both providers can charge for forwarding. Check get_number_routes first." }),
  tool({ name: "update_number", title: "Update a number", screen: "/admin", route: numberRoute, method: "PATCH", path: "/api/admin/numbers/[id]",
    params: { id: { arg: "numberId", describe: id("number (num_…)", "list_numbers") } }, body: numberPatch, hints: SET,
    description: "Change a number's label, greeting, menu, prompts or recording notice. Callers hear the change on their next call. Kept in the Activity log." }),
  tool({ name: "list_prompts", title: "List prompts", screen: "/admin", route: prompts, method: "GET", path: "/api/admin/prompts", hints: READ,
    description: "The caller-prompt library (greetings, hold and menu words) and whether AI voice is available here, with its voices." }),
  tool({ name: "create_prompt", title: "Create a prompt", screen: "/admin", route: prompts, method: "POST", path: "/api/admin/prompts", body: promptCreate,
    hints: { ...WRITE, openWorld: true }, description: "Save a prompt read by the phone provider's voice (`carrier`) or voiced by AI (`ai`, which spends characters on the voice service as it saves)." }),
  tool({ name: "update_prompt", title: "Update a prompt", screen: "/admin", route: prompt, method: "PATCH", path: "/api/admin/prompts/[id]", params: promptId, body: promptPatch,
    hints: { ...SET, openWorld: true }, description: "Change a prompt's name, words, source or voice; new words on an `ai` prompt are voiced again." }),
  tool({ name: "delete_prompt", title: "Delete a prompt", screen: "/admin", route: prompt, method: "DELETE", path: "/api/admin/prompts/[id]", params: promptId,
    hints: DESTROY, confirm: "promptId", description: "Delete a prompt. Refused while a number uses it." }),
  tool({ name: "preview_prompt", title: "Preview AI voice", screen: "/admin", route: promptPreview, method: "POST", path: "/api/admin/prompts/preview", body: previewRequest,
    hints: { ...WRITE, openWorld: true, idempotent: true }, description: "Voice words in an AI voice before saving them; answers a `previewUrl` to play in a signed-in browser. Spends voice characters (30 a minute)." }),
  tool({ name: "upload_prompt_audio", title: "Upload a prompt recording", screen: "/admin", route: promptAudio, method: "POST", path: "/api/admin/prompts/[id]/audio", params: promptId,
    hints: SET, raw: { schema: z.object({ audioBase64: z.string().min(1).max(Math.ceil(UPLOAD_MAX_BYTES * 4 / 3) + 4)
      .describe("The recording, base64: a 16-bit mono WAV at 8 or 16 kHz, or an MP3; at most 5 MB and 60 s.") }),
      build: a => ({ body: new Uint8Array(Buffer.from(String(a.audioBase64), "base64")), headers: { "content-type": "application/octet-stream" } }) },
    description: "Make an operator's own recording the prompt's source, read by its bytes." }),
  tool({ name: "list_transfer_destinations", title: "Transfer destinations", screen: "/admin", route: destinations, method: "GET", path: "/api/admin/destinations", hints: READ,
    description: "The outside numbers a call may be transferred to: the only ones an agent can pick." }),
  tool({ name: "add_transfer_destination", title: "Add a transfer destination", screen: "/admin", route: destinations, method: "POST", path: "/api/admin/destinations",
    body: destinationCreate, hints: WRITE, description: "Allow an outside number as a transfer destination, with its label and time limit." }),
  tool({ name: "update_transfer_destination", title: "Update a transfer destination", screen: "/admin", route: destination, method: "PATCH", path: "/api/admin/destinations/[id]",
    params: destinationId, body: destinationPatch, hints: SET, description: "Change a destination's label or time limit." }),
  tool({ name: "remove_transfer_destination", title: "Remove a transfer destination", screen: "/admin", route: destination, method: "DELETE", path: "/api/admin/destinations/[id]",
    params: destinationId, hints: DESTROY, confirm: "destinationId", description: "Take a number off the transfer allowlist (past transfers keep their reference)." }),
  tool({ name: "get_recording_policy", title: "Recording policy", screen: "/admin/recording", route: recordingPolicy, method: "GET", path: "/api/admin/recording-policy", hints: READ,
    description: "Whether calls are recorded, how long recordings are kept, the pause limit, the caller notice, what this instance can actually capture, and which copies retention does not reach." }),
  tool({ name: "set_recording_policy", title: "Set the recording policy", screen: "/admin/recording", route: recordingPolicy, method: "PUT", path: "/api/admin/recording-policy", body: policyPut,
    hints: DESTROY, confirm: "retentionDays",
    description: "Turn recording on or off, set the retention in days (a shorter one deletes older recordings at the next sweep), the pause limit and the caller notice. Kept in the Activity log." }),
  tool({ name: "release_recording_from_review", title: "Release a recording from review", screen: "/calls/[id]", route: release, method: "POST", path: "/api/admin/recordings/[segmentId]/release",
    params: { segmentId: { arg: "segmentId", describe: id("recording segment (rsg_…)", "get_call's recording") } },
    body: z.object({ reason: z.string().max(500) }).strict(), hints: SET,
    description: "Release a recording held for review (a sensitive-details pause that could not be placed in it) back to normal access, with a reason. It is never sent to AI. Kept in the Activity log." }),
  tool({ name: "get_monitoring_notices", title: "Listening in without telling the agent", screen: "/admin/recording", route: monitoring, method: "GET", path: "/api/admin/monitoring", hints: READ,
    description: "Per client: whether agents are told when a team lead listens in (the default) or listening in without telling them is allowed, and who confirmed it." }),
  tool({ name: "set_monitoring_notice", title: "Change listening in without telling the agent", screen: "/admin/recording", route: monitoringClient, method: "PUT", path: "/api/admin/monitoring/[clientId]",
    params: clientId, body: monitoringPut, hints: SET,
    description: "Tell agents when a team lead listens in (`always`), or allow listening in without telling them (`silent-listen-allowed`) on your written confirmation that the client's agents were told." }),
];
