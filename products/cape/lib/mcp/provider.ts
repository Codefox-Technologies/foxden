import { copyFromId } from "@/lib/admin/attach-line";
import { z } from "zod/v3";
import * as provider from "@/app/api/admin/provider/route";
import * as connect from "@/app/api/admin/provider/connect/route";
import * as health from "@/app/api/admin/provider/health/route";
import * as inventory from "@/app/api/admin/provider/inventory/route";
import * as numbers from "@/app/api/admin/provider/numbers/route";
import * as attach from "@/app/api/admin/provider/numbers/attach/route";
import * as search from "@/app/api/admin/provider/numbers/search/route";
import * as orders from "@/app/api/admin/provider/orders/route";
import * as resources from "@/app/api/admin/provider/resources/route";
import * as create from "@/app/api/admin/provider/resources/[key]/create/route";
import * as repair from "@/app/api/admin/provider/resources/[key]/repair/route";
import * as raise from "@/app/api/admin/provider/resources/profile/raise-daily-limit/route";
import * as switching from "@/app/api/admin/provider/switch/route";
import { connectBody, saveBody, switchBody } from "@/app/api/admin/provider/schema";
import * as twilioHealth from "@/app/api/admin/provider/twilio/health/route";
import * as twilioNumbers from "@/app/api/admin/provider/twilio/numbers/route";
import * as twilioAttach from "@/app/api/admin/provider/twilio/numbers/attach/route";
import * as twilioFallback from "@/app/api/admin/provider/twilio/fallback/route";
import { PHONE } from "@/lib/place-names";
import { READ, SET, WRITE, DESTROY, tool } from "./define";

/** Every tool here talks to the phone provider (Telnyx or Twilio) on the operator's own account. */
const CARRIER_READ = { ...READ, openWorld: true };
const CARRIER_WRITE = { ...WRITE, openWorld: true };
const prepare = z.object({ prepare: z.enum(["telnyx", "twilio"]).optional().describe("Work on this account without switching calls. Omit for the selected provider.") });
const fresh = z.object({ fresh: z.enum(["1"]).optional().describe("`1` asks the provider again (twice a minute at most); otherwise a minute-old answer may come back.") });
const clientId = z.string().trim().max(64).optional().describe("The client a new number routes to, when there is more than one.");
// ponytail: the attach and order routes' local schemas, copied; the route validates again.
const E164 = /^\+[1-9]\d{6,14}$/;

/** Settings → Provider: the phone account Cape runs on, its health, its numbers and the resources Cape needs on it. */
export const providerTools = [
  tool({ name: "get_provider_switch", query: z.object({ preview: z.literal("1").optional().describe("Set to 1 before switching to read line destinations.") }), title: "Compare phone providers", screen: "/admin/provider", route: switching, method: "GET", path: "/api/admin/provider/switch", hints: CARRIER_READ,
    description: `See which account is selected, whether ${PHONE} is accepting calls, both providers’ lines, caller IDs and last incoming calls. Read before moving calls.` }),
  tool({ name: "switch_provider", title: "Switch phone provider", screen: "/admin/provider", route: switching, method: "POST", path: "/api/admin/provider/switch", body: switchBody,
    hints: { ...DESTROY, idempotent: false, openWorld: true }, confirm: "to",
    description: "Move calls to the other provider. Call get_provider_switch with preview=1 first. Show each quiet line’s destination and the new caller ID. Wait five minutes after the last call on the live provider. Change forwards in Numbers. Read again until pending clears and online is true." }),
  tool({ name: "get_provider", query: prepare, title: "Phone provider", screen: "/admin/provider", route: provider, method: "GET", path: "/api/admin/provider", hints: READ,
    description: "Where the phone account comes from (environment or saved here), which driver runs, and whether the engine runs on it yet. Never the key." }),
  tool({ name: "verify_provider_account", query: prepare, title: "Verify a Telnyx account", screen: "/admin/provider", route: connect, method: "POST", path: "/api/admin/provider/connect", body: connectBody,
    hints: { ...CARRIER_READ, readOnly: false, idempotent: true },
    description: "Connect and verify, Telnyx: checks the key, account and public key against Telnyx and reads what is on the account. Writes nothing. The API key you send passes through this conversation; prefer pasting it in Settings → Phone provider." }),
  tool({ name: "save_provider_account", query: prepare, title: "Save the Telnyx account", screen: "/admin/provider", route: provider, method: "PUT", path: "/api/admin/provider", body: saveBody,
    hints: { ...SET, openWorld: true }, description: `Save the Telnyx account ${PHONE} runs on, verified again first, with its TeXML app and credential connection. Omit the account ID for discovery and both resource IDs to match this server. ${PHONE} applies a live change after current calls finish. Refused while the environment holds the account.` }),
  tool({ name: "get_provider_health", title: "Provider health (Telnyx)", screen: "/admin/provider", route: health, method: "GET", path: "/api/admin/provider/health", query: fresh.merge(prepare), hints: CARRIER_READ,
    description: "The Telnyx health checklist (apps, connection, numbers, webhooks). On a Twilio instance it says so and whether its keys are set." }),
  tool({ name: "get_twilio_health", title: "Provider health (Twilio)", screen: "/admin/provider", route: twilioHealth, method: "GET", path: "/api/admin/provider/twilio/health", query: fresh.merge(prepare),
    hints: CARRIER_READ, description: "A Twilio instance's checklist: the apps, the numbers and the geo permissions per allowed country." }),
  tool({ name: "get_provider_inventory", query: prepare, title: "Provider account inventory", screen: "/admin/provider", route: inventory, method: "GET", path: "/api/admin/provider/inventory",
    hints: CARRIER_READ, description: "The Telnyx account in use: its balance and its apps, connections, outbound profiles and numbers." }),
  tool({ name: "list_provider_resources", query: prepare, title: "Provider resources", screen: "/admin/provider", route: resources, method: "GET", path: "/api/admin/provider/resources", hints: CARRIER_READ,
    description: `Each resource ${PHONE} needs on the Telnyx account (as needed, drifted, missing, or not made by ${PHONE}) and which can be created or repaired.` }),
  tool({ name: "create_provider_resource", query: prepare, title: "Create a provider resource", screen: "/admin/provider", route: create, method: "POST", path: "/api/admin/provider/resources/[key]/create",
    params: { key: { arg: "key", describe: `\`app\` (${PHONE}'s TeXML app) or \`connection\` (the agents' credential connection).` } }, hints: CARRIER_WRITE,
    description: `Create ${PHONE}'s own TeXML app or agents' connection on the saved Telnyx account and adopt it. ${PHONE} applies it automatically when live. Kept in the Activity log.` }),
  tool({ name: "repair_provider_resource", query: prepare, title: "Repair a provider resource", screen: "/admin/provider", route: repair, method: "POST", path: "/api/admin/provider/resources/[key]/repair",
    params: { key: { arg: "key", describe: "The resource key, from list_provider_resources." } }, hints: { ...CARRIER_WRITE, idempotent: true },
    description: `Apply the drift fix to one resource ${PHONE} created, then read it back. Refused for one ${PHONE} did not create. Kept in the Activity log.` }),
  tool({ name: "raise_provider_daily_limit", query: prepare, title: "Raise the outbound daily limit", screen: "/admin/provider", route: raise, method: "POST",
    path: "/api/admin/provider/resources/profile/raise-daily-limit", hints: { ...CARRIER_WRITE, idempotent: true },
    description: `Raise the daily spend limit of ${PHONE}'s own outbound profile to the daily limit set in Settings → Calling rules (USD 25.00 unless changed there). Kept in the Activity log.` }),
  tool({ name: "list_provider_numbers", query: prepare, title: "Telnyx numbers", screen: "/admin/provider", route: numbers, method: "GET", path: "/api/admin/provider/numbers", hints: CARRIER_READ,
    description: `The Telnyx account's numbers (on ${PHONE}'s app, elsewhere, or nowhere) beside each one's row in ${PHONE}, the clients a new one can route to, and recent orders.` }),
  tool({ name: "list_twilio_numbers", query: prepare, title: "Twilio numbers", screen: "/admin/provider", route: twilioNumbers, method: "GET", path: "/api/admin/provider/twilio/numbers", hints: CARRIER_READ,
    description: `The Twilio account's numbers (pointed here, free, or elsewhere) beside each one's row in ${PHONE}, and the clients a new one can route to.` }),
  tool({ name: "attach_provider_number", query: prepare, title: "Attach a Telnyx number", screen: "/admin/provider", route: attach, method: "POST", path: "/api/admin/provider/numbers/attach", hints: { ...CARRIER_WRITE, idempotent: true },
    body: z.object({ phoneNumberId: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/), move: z.boolean().optional().describe("Move it off another connection."), copyFromId, clientId }).strict(),
    description: `Put a Telnyx account number on ${PHONE}'s app (read back before it counts) and give it its row in Settings → Numbers. It can ring here once Telnyx is live. Kept in the Activity log.` }),
  tool({ name: "attach_twilio_number", query: prepare, title: "Attach a Twilio number", screen: "/admin/provider", route: twilioAttach, method: "POST", path: "/api/admin/provider/twilio/numbers/attach",
    hints: { ...CARRIER_WRITE, idempotent: true },
    body: z.object({ sid: z.string().trim().regex(/^PN[0-9a-fA-F]{32}$/), move: z.boolean().optional().describe("Move it off another voice URL, app or trunk."), copyFromId, clientId }).strict(),
    description: `Point a Twilio account number at this server's ${PHONE} (read back before it counts) and give it its row in Settings → Numbers. Kept in the Activity log.` }),
  tool({ name: "get_twilio_fallback", title: "Outage message (Twilio)", screen: "/admin/provider", route: twilioFallback, method: "GET", path: "/api/admin/provider/twilio/fallback", hints: READ,
    query: z.object({ hangupBinUrl: z.string().max(200).optional().describe("Bin 1's URL once it is made in the Twilio Console: the answer then carries Bin 2's document, built for it.") }),
    description: `The outage message's TwiML Bins: the saved Bin URL ${PHONE} sets as each number's voice fallback, Bin 1's document to paste into a new TwiML Bin, and Bin 2's for a given Bin 1 URL. Twilio has no API that makes a Bin: a person pastes them in the Twilio Console.` }),
  tool({ name: "set_twilio_fallback", title: "Set the outage message (Twilio)", screen: "/admin/provider", route: twilioFallback, method: "PUT", path: "/api/admin/provider/twilio/fallback",
    hints: { ...CARRIER_WRITE, idempotent: true },
    body: z.object({ url: z.string().max(200).describe("Bin 2's URL, https://handler.twilio.com/twiml/EH…"), hangupBinUrl: z.string().max(200).optional().describe("Bin 1's URL, to refuse the same Bin pasted twice.") }).strict(),
    description: `Save Bin 2's URL and set it as the voice fallback of every number ${PHONE} answers on, each read back from Twilio. Numbers attached later get it too. Kept in the Activity log.` }),
  tool({ name: "search_numbers_to_buy", title: "Search numbers to buy", screen: "/admin/provider", route: search, method: "GET", path: "/api/admin/provider/numbers/search", hints: CARRIER_READ,
    query: z.object({ country: z.string().regex(/^[A-Za-z]{2}$/).describe("ISO country code."), areaCode: z.string().regex(/^\d{1,6}$/).optional() }),
    description: "Telnyx numbers for sale with their costs, or, for a country with ordering requirements (ZA), what it needs." }),
  tool({ name: "list_number_orders", title: "Number orders", screen: "/admin/provider", route: orders, method: "GET", path: "/api/admin/provider/orders", hints: READ,
    description: "The recent number orders, as the background pass has left them." }),
  tool({ name: "order_number", title: "Buy a number", screen: "/admin/provider", route: orders, method: "POST", path: "/api/admin/provider/orders",
    hints: { ...DESTROY, idempotent: false, openWorld: true }, confirm: "e164", passConfirm: true,
    body: z.object({ e164: z.string().regex(E164), country: z.string().regex(/^[A-Z]{2}$/),
      upfrontCost: z.string().max(20), monthlyCost: z.string().max(20), currency: z.string().max(8), clientId }).strict(),
    description: "Buy one number on the operator's Telnyx account: real money. Send the costs search_numbers_to_buy showed: the order goes ahead only at those. Never for a country with ordering requirements." }),
];
