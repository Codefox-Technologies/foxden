import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { sql } from "@/lib/db/client";
import { verificationEvidence } from "@/lib/driver/twilio/signature";
import { resetDb } from "@/lib/test/db";
import { persistDelivery, resetWebhookConnection, type Delivery } from "./persist";
import { sweepInboxRetention } from "./retention";

/**
 * Full review, database M6 (the founder's ruling: raw webhook bodies are erased after 30 days) and security I2 (a
 * retention sweep for refused inbox rows). Every provider body — callers' and callees' numbers included — was kept
 * for good, the largest unbounded growth in the database; and refused unverified deliveries were never deleted.
 */
const BODY = "CallSid=CA1&From=%2B27820000001&To=%2B27100000001";
const delivery = (verified: boolean): Delivery => ({ driver: "twilio", eventType: "call-status", stableKey: null, signatureVerified: verified,
  idempotencyToken: null, rawBody: Buffer.from(BODY), receivedAt: new Date(), contentType: "application/x-www-form-urlencoded",
  url: "https://calls.test.invalid/api/voice/call-status", headers: { "user-agent": "TwilioProxy/1.1", "x-forwarded-for": "198.51.100.1" },
  verification: verificationEvidence(verified ? { valid: true, keyUsed: "current" } : { valid: false, reason: "bad_signature" },
    "https://calls.test.invalid/api/voice/call-status", "form", { current: "test" }) });

async function receipt(verified: boolean, ageDays: number, state?: "applied" | "pending" | "quarantined") {
  const r = await persistDelivery(delivery(verified));
  await sql`UPDATE observation_inbox SET received_at = now() - ${ageDays} * interval '1 day',
    state = ${state ?? (verified ? "pending" : "refused")}, applied_at = ${state === "applied" ? sql`now()` : null} WHERE id = ${String(r.inboxId)}`;
  const [{ raw }] = await sql<{ raw: string }[]>`SELECT raw_payload_ref AS raw FROM observation_inbox WHERE id = ${String(r.inboxId)}`;
  await sql`UPDATE raw_payloads SET created_at = now() - ${ageDays} * interval '1 day' WHERE id = ${raw}`;
  return { inbox: String(r.inboxId), raw };
}
const rawRow = async (id: string) => (await sql<{ body: Record<string, unknown> | null; headers: unknown; erased_at: Date | null }[]>`
  SELECT body, headers, erased_at FROM raw_payloads WHERE id = ${id}`)[0];

beforeEach(async () => { await resetDb(); resetWebhookConnection(); });

describe("database M6 / security I2: what the inbox keeps, and for how long", () => {
  it("a webhook body more than 30 days old loses its bytes and headers, keeps their hash, and is marked erased", async () => {
    const old = await receipt(true, 31, "applied"), recent = await receipt(true, 29, "applied");
    expect(await sweepInboxRetention()).toMatchObject({ erased: 1 });
    const erased = await rawRow(old.raw);
    expect(erased.erased_at).not.toBeNull();
    expect(erased.headers).toBeNull();
    expect(erased.body).not.toHaveProperty("bytes");
    expect(erased.body).toMatchObject({ bytesSha256: createHash("sha256").update(BODY).digest("hex"), verification: { result: { valid: true } } });
    expect(JSON.stringify(erased.body)).not.toContain("27820000001");
    expect(await rawRow(recent.raw)).toMatchObject({ erased_at: null, body: expect.objectContaining({ bytes: expect.any(String) }) });
    expect(await sweepInboxRetention()).toMatchObject({ erased: 0 });
  });
  it("a body still waiting to be applied keeps its bytes, however old", async () => {
    const pending = await receipt(true, 40, "pending");
    await sweepInboxRetention();
    expect(await rawRow(pending.raw)).toMatchObject({ erased_at: null, body: expect.objectContaining({ bytes: expect.any(String) }) });
  });
  it("a refused unverified delivery more than 30 days old is deleted, inbox row and evidence", async () => {
    const old = await receipt(false, 31), recent = await receipt(false, 2);
    expect(await sweepInboxRetention()).toMatchObject({ refusedDeleted: 1 });
    expect(await sql`SELECT 1 FROM observation_inbox WHERE id = ${old.inbox}`).toHaveLength(0);
    expect(await rawRow(old.raw)).toBeUndefined();
    expect(await sql`SELECT 1 FROM observation_inbox WHERE id = ${recent.inbox}`).toHaveLength(1);
  });
});
