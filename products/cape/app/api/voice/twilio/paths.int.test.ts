import { getExpectedTwilioSignature } from "twilio";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { eq } from "drizzle-orm";
import { adapterConnections, observationInbox, rawPayloads } from "@/lib/db/schema/observations";
import { resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { paramsToObject } from "@/lib/driver/twilio/signature";
import * as driverCallStatus from "@/app/api/voice/twilio/call-status/route";
import * as legacyCallStatus from "@/app/api/voice/call-status/route";
import * as driverConferenceStatus from "@/app/api/voice/twilio/conference-status/route";
import * as legacyConferenceStatus from "@/app/api/voice/conference-status/route";
import * as driverRecordingStatus from "@/app/api/voice/twilio/recording-status/route";
import * as legacyRecordingStatus from "@/app/api/voice/recording-status/route";
import * as driverIncoming from "@/app/api/voice/twilio/incoming/route";
import * as legacyIncoming from "@/app/api/voice/incoming/route";
import * as driverDialAction from "@/app/api/voice/twilio/dial-action/route";
import * as legacyDialAction from "@/app/api/voice/dial-action/route";
import * as driverAgentJoin from "@/app/api/voice/twilio/agent-join/route";
import * as legacyAgentJoin from "@/app/api/voice/agent-join/route";
import * as driverMenu from "@/app/api/voice/twilio/menu/route";
import * as legacyMenu from "@/app/api/voice/menu/route";
import * as driverVoicemailDone from "@/app/api/voice/twilio/voicemail-done/route";
import * as legacyVoicemailDone from "@/app/api/voice/voicemail-done/route";
import * as driverPreflight from "@/app/api/voice/twilio/preflight/route";
import * as legacyPreflight from "@/app/api/voice/preflight/route";

/**
 * Driver slice 0 (DR §4.5): the Twilio driver's webhooks live under
 * `/api/voice/twilio/*`, and the bare `/api/voice/*` paths stay as aliases
 * for the live number and the TwiML Bins. Each path verifies the signature
 * over its OWN URL — the one Twilio requested — so a signature for one is
 * never accepted at the other, and the driver comes from the route.
 */
const e = env();
const ROUTES = ["call-status", "conference-status", "recording-status"] as const;
const form = { AccountSid: e.TWILIO_ACCOUNT_SID!, CallSid: "CA" + "7".repeat(32), CallStatus: "completed", SequenceNumber: "3", To: "+27100000009", Direction: "inbound",
  ConferenceSid: "CF" + "7".repeat(32), StatusCallbackEvent: "conference-end", RecordingSid: "RE" + "7".repeat(32), RecordingStatus: "completed" };

const HANDLERS: Record<string, { POST(req: NextRequest): Promise<Response> }> = {
  "/api/voice/twilio/call-status": driverCallStatus, "/api/voice/call-status": legacyCallStatus,
  "/api/voice/twilio/conference-status": driverConferenceStatus, "/api/voice/conference-status": legacyConferenceStatus,
  "/api/voice/twilio/recording-status": driverRecordingStatus, "/api/voice/recording-status": legacyRecordingStatus,
  "/api/voice/twilio/incoming": driverIncoming, "/api/voice/incoming": legacyIncoming,
  "/api/voice/twilio/dial-action": driverDialAction, "/api/voice/dial-action": legacyDialAction,
  "/api/voice/twilio/agent-join": driverAgentJoin, "/api/voice/agent-join": legacyAgentJoin,
  "/api/voice/twilio/menu": driverMenu, "/api/voice/menu": legacyMenu,
  "/api/voice/twilio/voicemail-done": driverVoicemailDone, "/api/voice/voicemail-done": legacyVoicemailDone,
  "/api/voice/twilio/preflight": driverPreflight, "/api/voice/preflight": legacyPreflight,
};
/** DT C9: the instruction routes, which the live number's voice URL is one of. None of these requests
 * carries what the route needs to go further (no mapped number, token or app), so each stops just
 * after verification — which is the part that depends on the path. */
const INSTRUCTIONS = ["incoming", "dial-action", "agent-join", "menu", "voicemail-done", "preflight"] as const;

async function post(path: string, signedFor = path) {
  const route = HANDLERS[path];
  const params = new URLSearchParams(form);
  const signature = getExpectedTwilioSignature(e.TWILIO_AUTH_TOKEN!, `${e.BASE_URL}${signedFor}`, paramsToObject(params));
  return route.POST(new NextRequest(`${e.BASE_URL}${path}`, { method: "POST", body: params.toString(),
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": signature } }));
}

beforeEach(async () => { await resetDb(); resetWebhookConnection(); });

describe("Twilio webhook paths: driver routes and their legacy aliases", () => {
  it.each(ROUTES)("%s: accepted on both paths, each verified against its own URL, persisted as the twilio driver", async name => {
    for (const path of [`/api/voice/twilio/${name}`, `/api/voice/${name}`]) {
      expect((await post(path)).status).toBe(204);
      const [row] = await db.select({ inbox: observationInbox, raw: rawPayloads, connection: adapterConnections }).from(observationInbox)
        .innerJoin(rawPayloads, eq(rawPayloads.id, observationInbox.rawPayloadRef))
        .innerJoin(adapterConnections, eq(adapterConnections.id, observationInbox.adapterConnectionId));
      expect(row.connection.driver).toBe("twilio");
      expect(row.inbox.signatureVerified).toBe("yes");
      expect(row.raw.body?.url).toBe(`${e.BASE_URL}${path}`);
      await resetDb(); resetWebhookConnection();
    }
  });
});

describe("DT C9: Twilio instruction routes on /api/voice/twilio/*", () => {
  it.each(INSTRUCTIONS)("%s: verified on the driver path against its own URL; the receipt names that path and the twilio driver", async name => {
    const path = `/api/voice/twilio/${name}`;
    // agent-join and preflight answer 403 too, for their own reason (no minted token / not the pre-flight App).
    const res = await post(path);
    expect(await res.text()).not.toBe("invalid signature");
    const rows = await db.select({ inbox: observationInbox, raw: rawPayloads, connection: adapterConnections }).from(observationInbox)
      .innerJoin(rawPayloads, eq(rawPayloads.id, observationInbox.rawPayloadRef))
      .innerJoin(adapterConnections, eq(adapterConnections.id, observationInbox.adapterConnectionId));
    // The pre-flight echo persists nothing (it touches no interaction); every other instruction keeps a verified receipt.
    expect(rows.length).toBe(name === "preflight" ? 0 : 1);
    for (const row of rows) {
      expect(row.inbox.signatureVerified).toBe("yes");
      expect(row.connection.driver).toBe("twilio");
      expect(String(row.raw.body?.url)).toContain(path);
    }
  });
});

// Each refusal writes nothing that the next one reads, so every route's two paths are tried in one test.
describe("a signature for one path is never accepted at the other", () => {
  it("the callbacks (403, on both) and the instruction routes (403 `invalid signature`, on both)", async () => {
    for (const name of [...ROUTES, ...INSTRUCTIONS]) {
      for (const [path, signedFor] of [[`/api/voice/twilio/${name}`, `/api/voice/${name}`], [`/api/voice/${name}`, `/api/voice/twilio/${name}`]]) {
        const res = await post(path, signedFor);
        expect(res.status, `${path} signed for ${signedFor}`).toBe(403);
        if ((INSTRUCTIONS as readonly string[]).includes(name)) expect(await res.text(), `${path} signed for ${signedFor}`).toBe("invalid signature");
      }
    }
  });
});
