import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { commands } from "@/lib/db/schema/executor";
import { adapterConnections, observationInbox } from "@/lib/db/schema/observations";
import { applyPendingRecordingStatuses } from "@/lib/engine/recording";
import { persistDelivery, resetWebhookConnection } from "@/lib/inbox/persist";
import type { DriverId } from "@/lib/driver/types";
import { resetDb } from "@/lib/test/db";
import { workerFixture } from "@/lib/test/worker";

/**
 * DT C4: a delivery's driver is its route's; the engine's is the instance's
 * (`CAPE_VOICE_DRIVER`). Two drivers must not silently split: a receipt that
 * arrived on another driver's route is never read by the instance driver's
 * code, and the adapter connection it is ordered in is its own driver's.
 */
const e = env();
const verification = { result: { valid: true as const, keyUsed: "current" as const }, validator: "test", mode: "form", keyIds: {}, configId: "test" };
function deliver(driver: DriverId, eventType: string, body: Record<string, string>) {
  return persistDelivery({ driver, eventType, stableKey: null, signatureVerified: true, verification, receivedAt: new Date(),
    rawBody: Buffer.from(new URLSearchParams(body).toString()), contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null });
}

beforeEach(async () => { await resetDb(); resetWebhookConnection(); });

describe("DT C4: one driver identity per delivery, and the engine reads only its own", () => {
  it("each driver's deliveries are ordered in an adapter connection of that driver", async () => {
    const twilio = await deliver("twilio", "call-status", { CallSid: "CA" + "1".repeat(32) });
    const telnyx = await deliver("telnyx", "call-status", { CallSid: "v3:abcdefghijklmnopqrstuv" });
    const driverOf = async (id: bigint) => (await db.select({ driver: adapterConnections.driver }).from(observationInbox)
      .innerJoin(adapterConnections, eq(adapterConnections.id, observationInbox.adapterConnectionId)).where(eq(observationInbox.id, id)))[0].driver;
    expect(await driverOf(twilio.inboxId)).toBe("twilio");
    expect(await driverOf(telnyx.inboxId)).toBe("telnyx");
  });

  it("the worker refuses an instruction receipt from another driver's route, even one its own reader would accept", async () => {
    const worker = await workerFixture();
    // A body the Twilio reader parses happily: only the route it came in on says it is not Twilio's.
    const r = await deliver("telnyx", "instruction-request:incoming", { AccountSid: e.TWILIO_ACCOUNT_SID!, CallSid: "CA" + "2".repeat(32), To: "+27100000001", Direction: "inbound" });
    await expect(worker.plan(r.inboxId)).rejects.toThrow("receipt_driver_not_instance_driver");
    expect(await db.select().from(commands)).toEqual([]);
  });

  it("the recording-status sweep leaves another driver's receipt pending rather than reading it with the instance driver", async () => {
    const worker = await workerFixture();
    const r = await deliver("telnyx", "recording-status", { AccountSid: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      RecordingSid: "35094891-3290-4142-b2c2-b2eda57534cf", RecordingStatus: "completed" });
    await applyPendingRecordingStatuses(worker.engine);
    const [row] = await db.select().from(observationInbox).where(eq(observationInbox.id, r.inboxId));
    expect(row.state).toBe("pending");
  });
});
