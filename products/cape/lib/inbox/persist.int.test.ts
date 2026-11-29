import { beforeEach, describe, expect, it } from "vitest";

import { db, sql } from "@/lib/db/client";
import { observationInbox, rawPayloads } from "@/lib/db/schema/observations";
import { ownerSql, resetDb } from "@/lib/test/db";
import { verificationEvidence } from "@/lib/driver/twilio/signature";
import { conferenceStatusKey } from "@/lib/driver/twilio/dedupe";
import { decodeEnvelope, persistDelivery, resetWebhookConnection, type Delivery } from "./persist";

function delivery(over: Partial<Delivery> = {}): Delivery {
  return {
    driver: "twilio",
    eventType: "conference-status",
    stableKey: "k1",
    signatureVerified: true,
    idempotencyToken: "tok-1",
    rawBody: Buffer.from("CallSid=CA1"),
    receivedAt: new Date(),
    verification: verificationEvidence(over.signatureVerified === false ? { valid: false, reason: "bad_signature" } : { valid: true, keyUsed: "current" }, "https://calls.codefox.ai/api/voice/status", "form", { current: "test" }),
    contentType: "application/x-www-form-urlencoded",
    url: "https://calls.codefox.ai/api/voice/status",
    headers: { "x-twilio-signature": "sig" },
    ...over,
  };
}

const p = (o: Record<string, string>) => new URLSearchParams(o);

describe("inbox persistence", () => {
  beforeEach(async () => {
    await resetDb();
    resetWebhookConnection();
  });

  it("gives duplicate receipts their own receive scope and ordinal (9L A7)", async () => {
    await persistDelivery(delivery());
    await persistDelivery(delivery());
    const raws = await db.select().from(rawPayloads).orderBy(rawPayloads.createdAt);
    expect(raws[0].body?.receiveOrdinal).toBe(1);
    expect(raws[1].body?.receiveOrdinal).toBe(2);
    expect(raws[1].body?.adapterConnectionId).toBe(raws[0].body?.adapterConnectionId);
    expect(raws[1].body?.adapterConnectionGeneration).toBe(1);
    expect(raws[1].body?.receivedAt).toBeDefined();
  });
  it("records a duplicate in its new receiving process scope (9L A7)", async () => {
    await persistDelivery(delivery());
    resetWebhookConnection();
    await persistDelivery(delivery());
    const raws = await db.select().from(rawPayloads).orderBy(rawPayloads.createdAt);
    expect(raws[1].body?.adapterConnectionId).not.toBe(raws[0].body?.adapterConnectionId);
    expect(raws[1].body?.receiveOrdinal).toBe(1);
    expect(raws[1].body?.duplicateOf).toBeDefined();
  });
  it("does not reuse ordinals after retained inbox history is removed (9L A7)", async () => {
    await persistDelivery(delivery());
    await sql`DELETE FROM observation_inbox`;
    const next = await persistDelivery(delivery({ stableKey: "new" }));
    expect(next.status === "stored" && next.receiveOrdinal).toBe(2);
  });
  it("stores the raw payload and the inbox row together", async () => {
    const out = await persistDelivery(delivery());
    expect(out.status).toBe("stored");

    const rows = await db.select().from(observationInbox);
    expect(rows).toHaveLength(1);
    expect(rows[0].signatureVerified).toBe("yes");
    expect(rows[0].state).toBe("pending");
    expect(rows[0].idempotencyToken).toBe("tok-1");

    const raws = await db.select().from(rawPayloads);
    expect(raws).toHaveLength(1);
    expect(rows[0].rawPayloadRef).toBe(raws[0].id);
    // The receipt keeps the BYTES, not a parsed object: a body round-tripped
    // through JSONB loses key order, duplicate keys and whitespace, and could
    // not reproduce the signed string or the bodySHA256 afterwards.
    expect(decodeEnvelope(raws[0].body!)).toEqual({
      rawBody: "CallSid=CA1",
      url: "https://calls.codefox.ai/api/voice/status",
    });
  });

  it("security M6: keeps no Twilio signature (no timestamp: replayable); keeps Telnyx's (timestamped; re-verifies the bytes)", async () => {
    await persistDelivery(delivery({ headers: { "x-twilio-signature": "sig", "telnyx-signature-ed25519": "ed", "telnyx-timestamp": "1" } }));
    const [raw] = await db.select().from(rawPayloads);
    expect(raw.headers).toEqual({ "telnyx-signature-ed25519": "ed", "telnyx-timestamp": "1" });
  });

  it("gives successive deliveries strictly increasing ordinals", async () => {
    const a = await persistDelivery(delivery({ stableKey: "k1" }));
    const b = await persistDelivery(delivery({ stableKey: "k2" }));
    expect(a.status).toBe("stored");
    expect(b.status).toBe("stored");
    if (a.status === "stored" && b.status === "stored") {
      expect(b.receiveOrdinal).toBe(a.receiveOrdinal + 1);
    }
  });

  it("treats a redelivery of the same stable key as a duplicate", async () => {
    await persistDelivery(delivery({ stableKey: "k1" }));
    const again = await persistDelivery(delivery({ stableKey: "k1", idempotencyToken: "tok-2" }));
    expect(again.status).toBe("duplicate");
    expect(await db.select().from(observationInbox)).toHaveLength(1);
  });

  // Contract case C20: a changed idempotency token is the SAME occurrence.
  // Twilio documents that header as the way to distinguish retries, so keying
  // on it would apply one event twice.
  it("applies one occurrence once however the idempotency token changes", async () => {
    const key = conferenceStatusKey(
      p({ AccountSid: "AC" + "1".repeat(32), ConferenceSid: "CF" + "1".repeat(32), StatusCallbackEvent: "participant-join", SequenceNumber: "1" }),
    );
    await persistDelivery(delivery({ stableKey: key, idempotencyToken: "first" }));
    const retry = await persistDelivery(delivery({ stableKey: key, idempotencyToken: "second" }));
    expect(retry.status).toBe("duplicate");
    expect(await db.select().from(observationInbox)).toHaveLength(1);
  });

  // Freeze correction `9C` A4: the sequence a scope-only key destroys.
  it("keeps hold, unhold and hold as three rows", async () => {
    const base = { AccountSid: "AC" + "1".repeat(32), ConferenceSid: "CF" + "1".repeat(32), CallSid: "CA" + "1".repeat(32), ParticipantLabel: "agent" };
    for (const [event, seq] of [
      ["participant-hold", "5"],
      ["participant-unhold", "6"],
      ["participant-hold", "7"],
    ] as const) {
      const out = await persistDelivery(
        delivery({ stableKey: conferenceStatusKey(p({ ...base, StatusCallbackEvent: event, SequenceNumber: seq })) }),
      );
      expect(out.status).toBe("stored");
    }
    expect(await db.select().from(observationInbox)).toHaveLength(3);
  });

  // The no-collapse rule: with no occurrence term, two deliveries that look
  // identical must both be stored rather than one silently dropped.
  it("never collapses two deliveries that carry no occurrence term", async () => {
    const a = await persistDelivery(delivery({ stableKey: null }));
    const b = await persistDelivery(delivery({ stableKey: null }));
    expect(a.status).toBe("stored");
    expect(b.status).toBe("stored");
    expect(await db.select().from(observationInbox)).toHaveLength(2);
  });

  describe("unverified deliveries", () => {
    it("stores them refused rather than pending", async () => {
      const out = await persistDelivery(delivery({ signatureVerified: false }));
      expect(out.status).toBe("refused");
      const rows = await db.select().from(observationInbox);
      expect(rows[0].state).toBe("refused");
      expect(rows[0].signatureVerified).toBe("no");
    });

    // The dedupe index is partial on verified rows precisely so an unsigned
    // request cannot take a genuine callback's slot: the Twilio stable keys are
    // SIDs and statuses, not secrets, so anyone could guess one. Authenticate,
    // then deduplicate.
    it("cannot take a genuine delivery's dedupe slot", async () => {
      await persistDelivery(delivery({ stableKey: "k1", signatureVerified: false }));
      const genuine = await persistDelivery(delivery({ stableKey: "k1", signatureVerified: true }));
      expect(genuine.status).toBe("stored");

      const rows = await db.select().from(observationInbox).orderBy(observationInbox.id);
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.state)).toEqual(["refused", "pending"]);
    });

    it("does not deduplicate among themselves either", async () => {
      await persistDelivery(delivery({ stableKey: "k1", signatureVerified: false }));
      await persistDelivery(delivery({ stableKey: "k1", signatureVerified: false }));
      expect(await db.select().from(observationInbox)).toHaveLength(2);
    });
  });

  // A4: two verified deliveries of ONE occurrence arriving together. Both
  // preflight reads miss, one commits, and the loser hits the stable-key index.
  // The earlier concurrency test used twelve DIFFERENT keys, so it never
  // exercised this path at all — and the loser was throwing, because Drizzle
  // wraps the Postgres error and `code` lives on `cause`, not on the error.
  it("reports the loser of an identical-key race as a duplicate, not an error", async () => {
    const [a, b] = await Promise.all([
      persistDelivery(delivery({ stableKey: "same-occurrence" })),
      persistDelivery(delivery({ stableKey: "same-occurrence" })),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual(["duplicate", "stored"]);
    expect(await db.select().from(observationInbox)).toHaveLength(1);
  });

  it("survives many simultaneous deliveries of one occurrence", async () => {
    const outs = await Promise.all(
      Array.from({ length: 8 }, () => persistDelivery(delivery({ stableKey: "one-occurrence" }))),
    );
    expect(outs.filter((o) => o.status === "stored")).toHaveLength(1);
    expect(outs.filter((o) => o.status === "duplicate")).toHaveLength(7);
    expect(await db.select().from(observationInbox)).toHaveLength(1);
  });

  // A5: a retry is evidence that a retry happened. It must leave its own
  // receipt — with its own idempotency token — linked to the occurrence it
  // repeats, rather than vanishing because the inbox row already existed.
  it("keeps a linked receipt for a duplicate", async () => {
    const first = await persistDelivery(delivery({ stableKey: "k1", idempotencyToken: "first" }));
    await persistDelivery(delivery({ stableKey: "k1", idempotencyToken: "second" }));

    const raws = await db.select().from(rawPayloads);
    expect(raws).toHaveLength(2);

    const dupe = raws.find((r) => (r.body as Record<string, unknown>).duplicateOf !== undefined);
    expect(dupe).toBeDefined();
    const body = dupe!.body as Record<string, unknown>;
    expect(body.duplicateOf).toBe(String((first as { inboxId: bigint }).inboxId));
    expect(body.idempotencyToken).toBe("second");
  });

  // A3: a transient failure opening the connection must not poison the
  // process. A memoised REJECTED promise would be handed to every later
  // delivery for the life of the process — a brief outage becoming permanent
  // callback loss.
  it("recovers after a transient failure opening the connection", async () => {
    await ownerSql`CREATE FUNCTION cape_test_block() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'transient'; END $$ LANGUAGE plpgsql`;
    await ownerSql`CREATE TRIGGER cape_test_block_ins BEFORE INSERT ON adapter_connections
      FOR EACH ROW EXECUTE FUNCTION cape_test_block()`;

    await expect(persistDelivery(delivery({ stableKey: "during-outage" }))).rejects.toThrow();

    await ownerSql`DROP TRIGGER cape_test_block_ins ON adapter_connections`;
    await ownerSql`DROP FUNCTION cape_test_block()`;

    const after = await persistDelivery(delivery({ stableKey: "after-recovery" }));
    expect(after.status).toBe("stored");
  });

  it("allocates an ordinal under concurrency without losing a delivery", async () => {
    const keys = Array.from({ length: 12 }, (_, i) => `concurrent-${i}`);
    const outs = await Promise.all(keys.map((k) => persistDelivery(delivery({ stableKey: k }))));
    expect(outs.every((o) => o.status === "stored")).toBe(true);

    const rows = await db.select({ ord: observationInbox.receiveOrdinal }).from(observationInbox);
    const ordinals = rows.map((r) => r.ord).sort((a, b) => a - b);
    expect(new Set(ordinals).size).toBe(12);
    expect(ordinals).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });
});
