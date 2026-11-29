import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "@/lib/test/db";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { db, sql } from "@/lib/db/client";
import { destinations } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { encryptSecret } from "@/lib/crypto/secretbox";
import { leaseJobs, reapStuckJobs } from "@/lib/jobs/service";
import { processBatch } from "@/lib/jobs/worker";
import { registerAllHandlers } from "@/lib/jobs/register";
import * as outbound from "./outbound";
import { runDelivery } from "./deliver";
import contact from "../../templates/contact.json";

const SECRET = "whsec_test_0123456789abcdef";

interface Captured {
  headers: IncomingHttpHeaders;
  body: string;
}

describe("webhook delivery", () => {
  let server: Server | undefined;

  beforeEach(async () => {
    await resetDb();
    registerAllHandlers();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (server) {
      await new Promise((resolve) => server!.close(resolve));
      server = undefined;
    }
  });

  /**
   * Local node:http receiver. The outbound guard refuses loopback by design,
   * so the injectable resolver (`resolveUrl ?? resolveOutboundUrl`) is pinned
   * at module level to hand delivery the receiver's address — exactly the
   * seam deliverWebhook exposes for tests.
   */
  async function startReceiver(respond: (n: number) => { status: number; body: string }): Promise<{ url: string; captured: Captured[] }> {
    const captured: Captured[] = [];
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        captured.push({ headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
        const r = respond(captured.length);
        res.statusCode = r.status;
        res.setHeader("content-type", "application/json");
        res.end(r.body);
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server!.address() as AddressInfo;
    vi.spyOn(outbound, "resolveOutboundUrl").mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    return { url: `http://127.0.0.1:${port}/hook`, captured };
  }

  async function submitThroughWebhook(profile: "den" | "standard", url: string) {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const destId = newId("dst");
    await db.insert(destinations).values({
      id: destId,
      formId,
      type: "webhook",
      config: { type: "webhook", url, events: ["response.submitted"], secretEnc: encryptSecret(SECRET), profile },
    });
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`; // stay clear of the fill_time spam signal
    const r = await submitDraft(d.resumeToken, { answers: { name: "Ada", email: "ada@example.com", reason: "build" } }, { nowDate: "2026-08-20" });
    expect(r.ok).toBe(true);
    return { formId, destId, responseId: d.responseId };
  }

  async function drive(): Promise<void> {
    const jobs = await leaseJobs(db, "test", 10);
    await processBatch(db, jobs);
  }

  it("den profile: signature over the raw body, no timestamp header; attempt row redacted and scrubbed; re-run is a no-op", async () => {
    const { url, captured } = await startReceiver(() => ({ status: 200, body: '{"ok":true,"echo":"ada@example.com"}' }));
    await submitThroughWebhook("den", url);
    await drive();

    expect(captured).toHaveLength(1);
    const req = captured[0];
    // The Corsac recompute pattern: re-derive the HMAC over the raw bytes received.
    const expected = "sha256=" + createHmac("sha256", SECRET).update(req.body, "utf8").digest("hex");
    expect(req.headers["x-codefox-signature"]).toBe(expected);
    expect(req.headers["x-codefox-timestamp"]).toBeUndefined();
    expect(req.headers["content-type"]).toBe("application/json");
    const envelope = JSON.parse(req.body);
    expect(envelope).toMatchObject({ v: 1, source: "pampas", type: "response.submitted" });
    expect(envelope.response.answers).toMatchObject({ name: "Ada", email: "ada@example.com" });

    const [delivery] = await sql`SELECT id, status, attempts, last_status_code FROM deliveries`;
    expect(delivery).toMatchObject({ status: "delivered", attempts: 1, last_status_code: 200 });
    const attempts = await sql`SELECT status_code, request_headers, response_headers, response_body, error FROM delivery_attempts`;
    expect(attempts).toHaveLength(1);
    expect(attempts[0].status_code).toBe(200);
    expect(attempts[0].error).toBeNull();
    // No-oracle discipline: the stored signature is redacted, the response
    // body is scrubbed of anything matching an answer value.
    expect(attempts[0].request_headers["x-codefox-signature"]).toBe("sha256=[redacted]");
    expect(attempts[0].response_headers["content-type"]).toContain("application/json");
    expect(attempts[0].response_body).toContain("[scrubbed]");
    expect(attempts[0].response_body).not.toContain("ada@example.com");
    const [job] = await sql`SELECT status FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(job.status).toBe("done");

    // Existing idempotence: a second runDelivery on a delivered delivery is a no-op.
    await runDelivery(delivery.id);
    expect(captured).toHaveLength(1);
    expect((await sql`SELECT count(*)::int AS n FROM delivery_attempts`)[0].n).toBe(1);
  });

  it("standard profile: timestamp header in seconds, signature over `${ts}.${body}`", async () => {
    const { url, captured } = await startReceiver(() => ({ status: 204, body: "" }));
    await submitThroughWebhook("standard", url);
    await drive();

    expect(captured).toHaveLength(1);
    const req = captured[0];
    const ts = req.headers["x-codefox-timestamp"] as string;
    expect(ts).toMatch(/^\d+$/);
    expect(Math.abs(Number(ts) - Math.floor(Date.now() / 1000))).toBeLessThanOrEqual(5);
    const expected = "sha256=" + createHmac("sha256", SECRET).update(`${ts}.${req.body}`, "utf8").digest("hex");
    expect(req.headers["x-codefox-signature"]).toBe(expected);
    expect((await sql`SELECT status FROM deliveries`)[0].status).toBe("delivered");
  });

  it("a 500 leaves the delivery failed with the status on the attempt and reschedules the job ~2 min out", async () => {
    const { url, captured } = await startReceiver(() => ({ status: 500, body: '{"error":"boom"}' }));
    await submitThroughWebhook("den", url);
    await drive();

    expect(captured).toHaveLength(1);
    const [delivery] = await sql`SELECT status, attempts, last_error FROM deliveries`;
    expect(delivery.status).toBe("failed");
    expect(delivery.attempts).toBe(1);
    expect(delivery.last_error).toContain("webhook returned 500");
    const attempts = await sql`SELECT status_code, response_body, error FROM delivery_attempts`;
    expect(attempts).toHaveLength(1);
    expect(attempts[0].status_code).toBe(500);
    expect(attempts[0].error).toContain("webhook returned 500");
    // Corsac's failJob backoff: attempts=1 → 2^1 minutes out, not dead.
    const [job] = await sql`SELECT status, attempts, run_at FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(job.status).toBe("failed");
    expect(job.attempts).toBe(1);
    const delayMs = new Date(job.run_at).getTime() - Date.now();
    expect(delayMs).toBeGreaterThan(60_000);
    expect(delayMs).toBeLessThan(240_000);
  });

  it("a worker that dies during the final attempt: the reaper deads the job and the delivery with one delivery.dead audit", async () => {
    await submitThroughWebhook("den", "http://127.0.0.1:9/hook");
    // The worker leased the last attempt and died: running, budget spent, lease gone.
    await sql`UPDATE job_outbox SET status = 'running', attempts = max_attempts, locked_by = 'gone', lease_expires_at = now() - interval '1 minute' WHERE kind = 'delivery.run'`;
    await sql`UPDATE deliveries SET status = 'failed'`;

    expect(await reapStuckJobs(db)).toBe(1);

    const [job] = await sql`SELECT status FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(job.status).toBe("dead");
    const [delivery] = await sql`SELECT id, status FROM deliveries`;
    expect(delivery.status).toBe("dead");
    const audits = await sql`SELECT target_id FROM audit_events WHERE action = 'delivery.dead'`;
    expect(audits.map((a) => a.target_id)).toEqual([delivery.id]);
  });

  it("a 410 auto-disables the destination with one audit; the delivery fails terminally and the job completes", async () => {
    const { url, captured } = await startReceiver(() => ({ status: 410, body: "gone" }));
    const { destId } = await submitThroughWebhook("den", url);
    await drive();

    expect(captured).toHaveLength(1);
    const [dest] = await sql`SELECT enabled, disabled_reason FROM destinations WHERE id = ${destId}`;
    expect(dest.enabled).toBe(false);
    expect(dest.disabled_reason).toBe("receiver_gone");
    const audits = await sql`SELECT actor_type, target_id, meta FROM audit_events WHERE action = 'destination.auto_disable'`;
    expect(audits).toHaveLength(1);
    expect(audits[0].actor_type).toBe("system");
    expect(audits[0].target_id).toBe(destId);
    expect(audits[0].meta).toMatchObject({ statusCode: 410 });
    const [delivery] = await sql`SELECT status, last_status_code FROM deliveries`;
    expect(delivery.status).toBe("failed");
    expect(delivery.last_status_code).toBe(410);
    const [job] = await sql`SELECT status FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(job.status).toBe("done"); // no retry — the receiver said gone
  });
});
