import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "@/lib/test/db";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { deleteResponseAsOperator } from "@/lib/responses/admin";
import { db, sql } from "@/lib/db/client";
import { destinations, pairings } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { encryptSecret } from "@/lib/crypto/secretbox";
import { leaseJobs } from "@/lib/jobs/service";
import { processBatch } from "@/lib/jobs/worker";
import { registerAllHandlers } from "@/lib/jobs/register";
import * as outbound from "./outbound";
import contact from "../../templates/contact.json";

const SECRET = "fennec_secret_0123456789abcdef";

interface Captured {
  headers: IncomingHttpHeaders;
  body: string;
}

describe("fennec delivery", () => {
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

  /** Local node:http receiver answering like Fennec's /api/webhooks/website (202 both ways). */
  async function startReceiver(): Promise<{ baseUrl: string; captured: Captured[] }> {
    const captured: Captured[] = [];
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        captured.push({ headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
        res.statusCode = 202;
        res.setHeader("content-type", "application/json");
        res.end('{"accepted":true,"replay":false}');
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server!.address() as AddressInfo;
    vi.spyOn(outbound, "resolveOutboundUrl").mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    return { baseUrl: `http://127.0.0.1:${port}/`, captured };
  }

  async function seedPairing(baseUrl: string): Promise<void> {
    await db.insert(pairings).values({ id: newId("par"), kind: "fennec", baseUrl, secretEnc: encryptSecret(SECRET) });
  }

  async function submitThroughFennec(mapping: Record<string, string>) {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const destId = newId("dst");
    await db.insert(destinations).values({ id: destId, formId, type: "fennec", config: { type: "fennec", mapping } });
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`; // stay clear of the fill_time spam signal
    const r = await submitDraft(d.resumeToken, { answers: { name: "Ada", email: "ada@example.com", reason: "build", message: "How do I pair Corsac?" } }, { nowDate: "2026-08-20" });
    expect(r.ok).toBe(true);
    return { formId, destId, responseId: d.responseId };
  }

  async function drive(): Promise<void> {
    const jobs = await leaseJobs(db, "test", 10);
    await processBatch(db, jobs);
  }

  it("delivers ONE signed POST to the paired receiver and stamps last_ok_at", async () => {
    const { baseUrl, captured } = await startReceiver();
    await seedPairing(baseUrl);
    await submitThroughFennec({ name: "name", email: "email", message: "message" });
    await drive();

    expect(captured).toHaveLength(1);
    const req = captured[0];
    // The den profile: recompute the HMAC over the raw bytes received.
    const expected = "sha256=" + createHmac("sha256", SECRET).update(req.body, "utf8").digest("hex");
    expect(req.headers["x-codefox-signature"]).toBe(expected);
    expect(req.headers["content-type"]).toBe("application/json");
    const lead = JSON.parse(req.body);
    expect(lead).toMatchObject({ name: "Ada", email: "ada@example.com" });
    expect(lead.message).toContain("source: pampas:contact");

    const [delivery] = await sql`SELECT status, attempts, last_status_code FROM deliveries WHERE event = 'response.submitted'`;
    expect(delivery).toMatchObject({ status: "delivered", attempts: 1, last_status_code: 202 });
    const [pairing] = await sql`SELECT last_ok_at FROM pairings WHERE kind = 'fennec'`;
    expect(pairing.last_ok_at).not.toBeNull();
    const [job] = await sql`SELECT status FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(job.status).toBe("done");
  });

  it("missing pairing fails the job retryably (the operator may pair mid-backoff)", async () => {
    await submitThroughFennec({ name: "name", email: "email" });
    await drive();

    const [delivery] = await sql`SELECT status, last_error FROM deliveries WHERE event = 'response.submitted'`;
    expect(delivery.status).toBe("failed");
    expect(delivery.last_error).toContain("fennec pairing missing");
    const [job] = await sql`SELECT status, attempts FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(job.status).toBe("failed"); // retrying — not dead, not done
    expect(job.attempts).toBe(1);
  });

  it("no usable email is TERMINAL: delivery failed fennec_no_email, job done", async () => {
    // TEST-NET-1 base URL: the render throws before any socket is dialed.
    await seedPairing("http://192.0.2.9/");
    await submitThroughFennec({});
    await drive();

    const [delivery] = await sql`SELECT status, last_error FROM deliveries WHERE event = 'response.submitted'`;
    expect(delivery.status).toBe("failed");
    expect(delivery.last_error).toBe("fennec_no_email");
    const attempts = await sql`SELECT error, status_code FROM delivery_attempts`;
    expect(attempts).toHaveLength(1);
    expect(attempts[0].error).toBe("fennec_no_email");
    expect(attempts[0].status_code).toBeNull();
    const [job] = await sql`SELECT status FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(job.status).toBe("done"); // no retry can conjure an address
  });

  it("a deletion note follows a delivered submission: Fennec gets the erasure signal", async () => {
    const { baseUrl, captured } = await startReceiver();
    await seedPairing(baseUrl);
    const { formId, responseId } = await submitThroughFennec({ name: "name", email: "email" });
    await drive();
    expect(captured).toHaveLength(1);

    await deleteResponseAsOperator(formId, responseId, { type: "system" });
    await drive();
    expect(captured).toHaveLength(2);
    expect(JSON.parse(captured[1].body).message).toContain("was deleted in Pampas");
    const [row] = await sql`SELECT status FROM deliveries WHERE event = 'response.deleted'`;
    expect(row.status).toBe("delivered");
  });

  it("a deletion note for a response Fennec never received is not sent: it would create a lead", async () => {
    const { baseUrl, captured } = await startReceiver();
    await seedPairing(baseUrl);
    const { formId, responseId } = await submitThroughFennec({ name: "name", email: "email" });
    // Deleted before the submission ever went out: it is cancelled, so Fennec has no lead to note.
    await deleteResponseAsOperator(formId, responseId, { type: "system" });
    await drive();

    expect(captured).toHaveLength(0);
    const [row] = await sql`SELECT status, last_error FROM deliveries WHERE event = 'response.deleted'`;
    expect(row).toMatchObject({ status: "cancelled", last_error: "fennec_nothing_to_annotate" });
    const [job] = await sql`SELECT status FROM job_outbox WHERE kind = 'delivery.run' AND payload->>'deliveryId' IN (SELECT id FROM deliveries WHERE event = 'response.deleted')`;
    expect(job.status).toBe("done");
  });
});
