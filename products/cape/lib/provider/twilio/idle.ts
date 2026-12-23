import { isDeepStrictEqual } from "node:util";
import { capeWebhooks, fallbackOf, readTwilioNumber, targetOf, type TwilioNumber, type twilioSetupClient } from "./numbers";

type Account = NonNullable<ReturnType<typeof twilioSetupClient>>;
type Route = { kind: "outage" | "quiet" } | { kind: "message" | "forward"; sid: string; to: string | null };
const name = (number: TwilioNumber) => `Cape idle line ${number.sid}`;
const webhook = (account: Account, sid: string) => `https://webhooks.twilio.com/v1/Accounts/${account.accountSid}/Flows/${sid}`;

/** One Studio flow per line. Both paths end at Twilio, even when Cape is down. */
export function idleFlow(to: string | null) {
  const offset = { x: 0, y: 200 };
  return {
    description: "Cape idle line", initial_state: "Trigger", flags: { allow_concurrent_calls: true },
    states: [
      { name: "Trigger", type: "trigger", properties: { offset: { x: 0, y: 0 } },
        transitions: [{ event: "incomingMessage" }, { event: "incomingCall", next: "route" }, { event: "incomingRequest" }] },
      to ? { name: "route", type: "connect-call-to", properties: { offset, noun: "number", to,
        caller_id: "{{contact.channel.address}}", record: false, timeout: 30 }, transitions: [{ event: "callCompleted" }, { event: "hangup" }] }
        : { name: "route", type: "say-play", properties: { offset, say: "This line is no longer in use.", loop: 1 },
          transitions: [{ event: "audioComplete" }] },
    ],
  };
}

/** A different app, trunk or hand-edited flow is never ours to change. */
export async function readIdleRoute(account: Account, number: TwilioNumber, baseUrl: string): Promise<Route | null> {
  const target = targetOf(number, capeWebhooks(baseUrl));
  if (target.kind === "cape") return { kind: fallbackOf(number).bin ? "outage" : "quiet" };
  if (target.kind === "free") return { kind: "quiet" };
  const sid = number.voiceUrl?.match(/\/(FW[\da-f]{32})$/i)?.[1];
  if (!sid || number.voiceApplicationSid || number.trunkSid || number.voiceUrl !== webhook(account, sid)) return null;
  const flow = await account.client.studio.v2.flows(sid).fetch();
  const to = flow.definition?.states?.[1]?.properties?.to ?? null;
  if (flow.friendlyName !== name(number) || flow.status !== "published" || !flow.valid ||
    !isDeepStrictEqual(flow.definition, idleFlow(to))) return null;
  return { kind: to ? "forward" : "message", sid, to };
}

/** Publish before moving the number. Keep its outage fallback and status callback intact. */
export async function setIdleRoute(account: Account, number: TwilioNumber, baseUrl: string, to: string | null) {
  const prior = await readIdleRoute(account, number, baseUrl);
  if (!prior || (to !== null && (!/^\+[1-9]\d{6,14}$/.test(to) || to === number.e164))) return false;
  const flows = account.client.studio.v2.flows;
  const spec = { friendlyName: name(number), status: "published" as const, definition: idleFlow(to) };
  if ("sid" in prior) {
    if (prior.to === to) return true;
    await flows(prior.sid).update(spec);
  } else {
    const flow = await flows.create(spec);
    if (!flow.valid || flow.status !== "published" || !isDeepStrictEqual(flow.definition, spec.definition)) return false;
    await account.client.incomingPhoneNumbers(number.sid).update({ voiceUrl: webhook(account, flow.sid), voiceMethod: "POST" });
  }
  const after = await readTwilioNumber(account.client, number.sid);
  const route = after?.e164 === number.e164 && await readIdleRoute(account, after, baseUrl);
  return !!route && "to" in route && route.to === to;
}
