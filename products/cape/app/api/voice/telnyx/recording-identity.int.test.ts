import { vi } from "vitest";

// This instance's Telnyx account, so the route knows whose recordings are its own.
vi.hoisted(() => { process.env.TELNYX_ACCOUNT_SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"; });

import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { observationInbox } from "@/lib/db/schema/observations";
import { resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { telnyxRequest } from "@/lib/test/telnyx";
import { recordingStatus, TX } from "@/lib/test/telnyx-fixtures";
import { POST } from "./recording-status/route";

/**
 * Full review (security M7): Telnyx signs `timestamp|body` with an account-wide key — not the URL, not the app. The spike
 * shares the account, so a spike delivery replayed to production inside the 300 s window verifies. The recording-status
 * route read neither the account nor the app; a callback for another account, or another TeXML app, is now refused as
 * soon as it is stored, so the engine never reads it.
 */
beforeEach(async () => { await resetDb(); resetWebhookConnection(); });
const states = async () => (await db.select({ state: observationInbox.state }).from(observationInbox)).map(r => r.state);

describe("security M7: a signed recording status is ours only when its account and app are", () => {
  it("our account and our app: kept for the engine", async () => {
    expect((await POST(telnyxRequest("/api/voice/telnyx/recording-status", recordingStatus("completed")))).status).toBe(204);
    expect(await states()).toEqual(["pending"]);
  });
  it.each([["another account", { AccountSid: "0c5f1e2a-7d3b-4c8e-9a16-5b2f4e8d7c01" }], ["another TeXML app", { ConnectionId: "1111111111" }]])(
    "%s: refused at once", async (_, over) => {
      expect(TX.account).toBe(process.env.TELNYX_ACCOUNT_SID);
      expect((await POST(telnyxRequest("/api/voice/telnyx/recording-status", recordingStatus("completed", over)))).status).toBe(204);
      expect(await states()).toEqual(["refused"]);
    });
});
