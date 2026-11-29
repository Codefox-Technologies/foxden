import { vi } from "vitest";

// Before any import reads the environment: this instance has no Telnyx driver.
// (`int-setup.ts` configures one for the other files; it re-sets these per file.)
vi.hoisted(() => {
  for (const name of ["TELNYX_API_KEY", "TELNYX_PUBLIC_KEY", "TELNYX_TEXML_APP_ID", "TELNYX_CONNECTION_ID"]) delete process.env[name];
});

import { beforeEach, describe, expect, it } from "vitest";
import { env, telnyxCredentials, twilioCredentials } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { observationInbox, observations, rawPayloads } from "@/lib/db/schema/observations";
import { resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { telnyxRequest } from "@/lib/test/telnyx";
import { agentLegInstruction, callCompleted, conferenceEvent, inboundInstruction, recordingStatus as recordingStatusBody } from "@/lib/test/telnyx-fixtures";
import * as callStatus from "./call-status/route";
import * as incoming from "./incoming/route";
import * as conferenceStatus from "./conference-status/route";
import * as recordingStatus from "./recording-status/route";
import * as agentJoin from "./agent-join/route";

/** Slice 1: with the four TELNYX_* unset, every Telnyx route refuses — a correctly signed request included — and Twilio is untouched. */
beforeEach(async () => { await resetDb(); resetWebhookConnection(); });

describe("Telnyx routes without Telnyx credentials", () => {
  it("the instance has no Telnyx driver, and its Twilio driver is as it was", () => {
    expect(telnyxCredentials(env())).toBeNull();
    expect(twilioCredentials(env())).not.toBeNull();
  });
  it.each([["call-status", callStatus, callCompleted()], ["conference-status", conferenceStatus, conferenceEvent("participant-join")],
    ["recording-status", recordingStatus, recordingStatusBody("completed")], ["incoming", incoming, inboundInstruction()],
    ["agent-join", agentJoin, agentLegInstruction("gencredX", "J".repeat(43))]] as const)(
    "DV C2: %s refuses (403) a request signed with a key it was never given, before writing anything", async (name, route, body) => {
      const res = await route.POST(telnyxRequest(`/api/voice/telnyx/${name}`, body));
      expect(res.status).toBe(403);
      // An unconfigured driver has nothing to keep as evidence: no inbox row, no raw payload.
      expect(await db.select().from(observationInbox)).toEqual([]);
      expect(await db.select().from(rawPayloads)).toEqual([]);
      expect(await db.select().from(observations)).toEqual([]);
    });
});
