import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /api/hooks/email — Resend delivery/bounce ingest (spec §9). Svix
 * signature verification (hand-rolled HMAC), the event → evidence mapping
 * (delivered → audit, bounced → audit + suppression list, complained →
 * suppression list only), and the loop back into the send path: a bounce
 * upsert gates the next email.send run.
 *
 * env() is process-cached, but the 501 test needs the secret absent while
 * the rest need it set — so the module is mocked with a per-test override.
 */

const hookSecret = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("@/lib/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config/env")>();
  return {
    ...actual,
    env: () => ({ ...actual.parseEnv(process.env), RESEND_WEBHOOK_SECRET: hookSecret.value }),
  };
});

import { POST } from "@/app/api/hooks/email/route";
import { verifyChain } from "@/lib/audit/log";
import { db } from "@/lib/db/client";
import { auditEvents, documents, emailBounces } from "@/lib/db/schema";
import { clearSentMailbox, sentMailbox } from "@/lib/email/transport";
import { newId } from "@/lib/ids";
import { dispatchJob } from "@/lib/jobs/handlers";
import { registerEmailHandlers } from "./send-job";

const SECRET_BYTES = Buffer.from("corsac-resend-webhook-test-key-1");
const SECRET = `whsec_${SECRET_BYTES.toString("base64")}`;

const bouncedEmails: string[] = [];
// email_bounces is instance-global: leave none behind for later suites.
afterAll(async () => {
  for (const email of bouncedEmails) {
    await db.delete(emailBounces).where(eq(emailBounces.email, email));
  }
});

beforeEach(() => {
  hookSecret.value = SECRET;
});

function sign(id: string, ts: number, raw: string, key: Buffer = SECRET_BYTES): string {
  return createHmac("sha256", key).update(`${id}.${ts}.${raw}`).digest("base64");
}

function hookRequest(
  body: unknown,
  opts: { timestamp?: number; signature?: string; rawOverride?: string } = {},
): Request {
  const raw = JSON.stringify(body);
  const id = `msg_${newId("evt")}`;
  const ts = opts.timestamp ?? Math.floor(Date.now() / 1000);
  const signature = opts.signature ?? `v1,${sign(id, ts, raw)}`;
  return new Request("http://localhost/api/hooks/email", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "svix-id": id,
      "svix-timestamp": String(ts),
      "svix-signature": signature,
    },
    body: opts.rawOverride ?? raw,
  });
}

/** A bare document row — the audit chain's FK anchor; nothing else needed. */
async function hookDoc(): Promise<string> {
  const docId = newId("doc");
  await db.insert(documents).values({ id: docId, kind: "document", title: "Hook Doc" });
  return docId;
}

async function eventsFor(docId: string, type: string) {
  return db
    .select({ type: auditEvents.type, payload: auditEvents.payload })
    .from(auditEvents)
    .where(and(eq(auditEvents.documentId, docId), eq(auditEvents.type, type)))
    .orderBy(auditEvents.seq);
}

async function bounceRow(email: string) {
  const [row] = await db.select().from(emailBounces).where(eq(emailBounces.email, email));
  return row;
}

describe("POST /api/hooks/email — signature layer", () => {
  it("501 when RESEND_WEBHOOK_SECRET is unset", async () => {
    hookSecret.value = undefined;
    const res = await POST(hookRequest({ type: "email.delivered", data: {} }));
    expect(res.status).toBe(501);
  });

  it("401 when svix headers are missing", async () => {
    const res = await POST(
      new Request("http://localhost/api/hooks/email", { method: "POST", body: "{}" }),
    );
    expect(res.status).toBe(401);
  });

  it("401 on a signature minted with the wrong key", async () => {
    const res = await POST(
      hookRequest(
        { type: "email.delivered", data: {} },
        {
          signature: `v1,${createHmac("sha256", Buffer.from("wrong-key")).update("x").digest("base64")}`,
        },
      ),
    );
    expect(res.status).toBe(401);
  });

  it("401 when the delivered body differs from the signed body", async () => {
    const res = await POST(
      hookRequest(
        { type: "email.delivered", data: {} },
        { rawOverride: JSON.stringify({ type: "email.bounced", data: {} }) },
      ),
    );
    expect(res.status).toBe(401);
  });

  it("401 on stale and future timestamps (±5 min window), even with a valid signature", async () => {
    const body = { type: "email.delivered", data: {} };
    const stale = await POST(hookRequest(body, { timestamp: Math.floor(Date.now() / 1000) - 360 }));
    expect(stale.status).toBe(401);
    const future = await POST(hookRequest(body, { timestamp: Math.floor(Date.now() / 1000) + 360 }));
    expect(future.status).toBe(401);
  });

  it("accepts when any one of the space-separated v1 signatures matches (secret rotation)", async () => {
    const body = { type: "email.opened", data: {} };
    const raw = JSON.stringify(body);
    const id = `msg_${newId("evt")}`;
    const ts = Math.floor(Date.now() / 1000);
    const good = sign(id, ts, raw);
    const bogus = sign(id, ts, raw, Buffer.from("retired-key"));
    const res = await POST(
      new Request("http://localhost/api/hooks/email", {
        method: "POST",
        headers: {
          "svix-id": id,
          "svix-timestamp": String(ts),
          "svix-signature": `v1,${bogus} v1,${good}`,
        },
        body: raw,
      }),
    );
    expect(res.status).toBeGreaterThanOrEqual(200);
    expect(res.status).toBeLessThan(300);
  });
});

describe("POST /api/hooks/email — event mapping", () => {
  it("email.delivered with record-shape tags appends email_delivered to the right chain", async () => {
    const docId = await hookDoc();
    const rcpId = newId("rcp");
    const res = await POST(
      hookRequest({
        type: "email.delivered",
        data: {
          to: ["ada@x.com"],
          tags: { document_id: docId, recipient_id: rcpId, email_type: "invite" },
        },
      }),
    );
    expect(res.status).toBe(200);
    const events = await eventsFor(docId, "email_delivered");
    expect(events).toHaveLength(1);
    expect(events[0].payload).toEqual({ recipientId: rcpId, emailType: "invite" });
    expect(await verifyChain(db, docId)).toEqual({ ok: true });
  });

  it("email.delivered with {name,value}[] tags is parsed the same (shape tolerance)", async () => {
    const docId = await hookDoc();
    const rcpId = newId("rcp");
    const res = await POST(
      hookRequest({
        type: "email.delivered",
        data: {
          to: ["ada@x.com"],
          tags: [
            { name: "document_id", value: docId },
            { name: "recipient_id", value: rcpId },
            { name: "email_type", value: "your_turn" },
          ],
        },
      }),
    );
    expect(res.status).toBe(200);
    const events = await eventsFor(docId, "email_delivered");
    expect(events).toHaveLength(1);
    expect(events[0].payload).toEqual({ recipientId: rcpId, emailType: "your_turn" });
  });

  it("email.bounced audits email_bounced and upserts the lowercased suppression row", async () => {
    const docId = await hookDoc();
    const rcpId = newId("rcp");
    const addr = `Bouncy-${docId}@X.com`;
    bouncedEmails.push(addr.toLowerCase());

    const res = await POST(
      hookRequest({
        type: "email.bounced",
        data: {
          to: [addr],
          bounce: { type: "Permanent", message: "mailbox unavailable" },
          tags: { document_id: docId, recipient_id: rcpId, email_type: "invite" },
        },
      }),
    );
    expect(res.status).toBe(200);

    const events = await eventsFor(docId, "email_bounced");
    expect(events).toHaveLength(1);
    expect(events[0].payload).toEqual({
      recipientId: rcpId,
      emailType: "invite",
      bounceType: "Permanent",
    });
    const row = await bounceRow(addr.toLowerCase());
    expect(row).toMatchObject({ email: addr.toLowerCase(), bounceType: "Permanent" });

    // §9 "bounces gate future sends": the next email.send run suppresses.
    registerEmailHandlers();
    clearSentMailbox();
    await dispatchJob({
      id: newId("job"),
      kind: "email.send",
      payload: {
        to: addr,
        subject: "s",
        html: "<p>h</p>",
        text: "h",
        emailType: "reminder",
        documentId: docId,
        recipientId: rcpId,
      },
      attempts: 1,
      maxAttempts: 5,
      lockedBy: "vitest",
      leaseGeneration: 1,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    expect(sentMailbox).toHaveLength(0);
    const suppressed = await eventsFor(docId, "email_suppressed");
    expect(suppressed).toHaveLength(1);
    expect(suppressed[0].payload).toEqual({
      recipientId: rcpId,
      emailType: "reminder",
      reason: "bounced",
    });
    expect(await verifyChain(db, docId)).toEqual({ ok: true });
  });

  it("a repeated bounce updates the one suppression row (upsert, not insert)", async () => {
    const addr = `re-bounce-${newId("rcp")}@x.com`.toLowerCase();
    bouncedEmails.push(addr);
    const body = (type: string) => ({
      type: "email.bounced",
      data: { to: [addr], bounce: { type }, tags: { email_type: "otp_code" } },
    });
    expect((await POST(hookRequest(body("Transient")))).status).toBe(200);
    expect((await POST(hookRequest(body("Permanent")))).status).toBe(200);
    const rows = await db.select().from(emailBounces).where(eq(emailBounces.email, addr));
    expect(rows).toHaveLength(1);
    expect(rows[0].bounceType).toBe("Permanent");
  });

  it("email.complained upserts bounce_type 'complaint' and appends NO audit event", async () => {
    const docId = await hookDoc();
    const addr = `complainer-${docId}@x.com`.toLowerCase();
    bouncedEmails.push(addr);
    const res = await POST(
      hookRequest({
        type: "email.complained",
        data: {
          to: [addr],
          tags: { document_id: docId, recipient_id: newId("rcp"), email_type: "invite" },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(await bounceRow(addr)).toMatchObject({ email: addr, bounceType: "complaint" });
    const all = await db.select().from(auditEvents).where(eq(auditEvents.documentId, docId));
    expect(all).toHaveLength(0); // not in the §7 evidence catalog
  });

  it("events without our tags are acknowledged 202 and write nothing", async () => {
    const addr = `untagged-${newId("rcp")}@x.com`;
    const res = await POST(
      hookRequest({ type: "email.bounced", data: { to: [addr], bounce: { type: "Permanent" } } }),
    );
    expect(res.status).toBe(202);
    expect(await bounceRow(addr)).toBeUndefined();
  });

  it("unhandled event types with our tags are acknowledged 202", async () => {
    const res = await POST(
      hookRequest({
        type: "email.opened",
        data: { to: ["ada@x.com"], tags: { email_type: "invite" } },
      }),
    );
    expect(res.status).toBe(202);
  });

  it("delivered/bounced for a document that no longer exists: 2xx, no throw", async () => {
    const ghost = newId("doc");
    const res = await POST(
      hookRequest({
        type: "email.delivered",
        data: {
          to: ["ada@x.com"],
          tags: { document_id: ghost, recipient_id: newId("rcp"), email_type: "invite" },
        },
      }),
    );
    expect(res.status).toBe(202);
  });
});
