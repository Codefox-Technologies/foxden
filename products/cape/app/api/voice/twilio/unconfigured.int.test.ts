import { vi } from "vitest";

// Before any import reads the environment: this instance has no Twilio driver — production's case (D33).
vi.hoisted(() => {
  for (const name of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_API_KEY_SID", "TWILIO_API_KEY_SECRET"]) {
    delete process.env[name];
    process.env[name] = "";
  }
});

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { env, twilioCredentials } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { observationInbox, rawPayloads } from "@/lib/db/schema/observations";
import { resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";

/**
 * Full review (security I2): the Telnyx routes refuse before writing anything when the instance has no Telnyx (DV C2);
 * the Twilio routes did not, so with `TWILIO_*` empty, as in production, every post to one was stored and then refused.
 */
beforeEach(async () => { await resetDb(); resetWebhookConnection(); });

const routes = {
  "call-status": () => import("./call-status/route"), "conference-status": () => import("./conference-status/route"),
  "recording-status": () => import("./recording-status/route"), "voicemail-done": () => import("./voicemail-done/route"),
  "dial-action": () => import("./dial-action/route"), "agent-join": () => import("./agent-join/route"),
  "incoming": () => import("./incoming/route"), "menu": () => import("./menu/route"),
} as const;

describe("Twilio routes without Twilio credentials", () => {
  it("the instance has no Twilio driver", () => { expect(twilioCredentials(env())).toBeNull(); });
  // Each refusal writes nothing, so the routes are tried in turn on one empty database.
  it("every Twilio route refuses (403) before writing anything", async () => {
    for (const name of Object.keys(routes) as (keyof typeof routes)[]) {
      const { POST } = await routes[name]();
      const res = await POST(new NextRequest(`https://calls.test.invalid/api/voice/twilio/${name}`, { method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": "forged" }, body: "CallSid=CA1&From=%2B27820000001" }));
      expect(res.status, name).toBe(403);
      expect(await db.select().from(observationInbox), name).toEqual([]);
      expect(await db.select().from(rawPayloads), name).toEqual([]);
    }
  });
});
