import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acceptConsent,
  completeCeremony,
  declineCeremony,
  insertField,
  loadCeremony,
  recordViewed,
} from "@/lib/ceremony/actions";
import { env } from "@/lib/config/env";
import { decryptSecret, encryptSecret } from "@/lib/crypto/secretbox";
import { db } from "@/lib/db/client";
import { documents, jobOutbox, users, webhookDeliveries, webhooks } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient, type RecipientRow } from "@/lib/documents/recipients";
import { createDocument, sendDocument, voidDocument } from "@/lib/documents/service";
import { newId } from "@/lib/ids";
import { runTerminalSeal } from "@/lib/seal/pipeline";
import { pinnedPost, runWebhookDelivery } from "./deliver";
import { emitWebhookEvent } from "./emit";
import {
  createWebhook,
  type LookupFn,
  resolveDeliverableUrl,
  rotateWebhookSecret,
  setWebhookEnabled,
  SsrfError,
} from "./service";

/**
 * Webhook machinery against real documents: registration (SSRF-guarded,
 * secret encrypted at rest), lifecycle emission through the REAL ceremony
 * and document services, and HMAC delivery against a local capture server.
 * The delivery seam is the injectable resolver: production always runs
 * resolveDeliverableUrl and dials ONLY its vetted addresses; tests inject
 * a resolver pinning `hook.example` (NXDOMAIN in real DNS) to 127.0.0.1 —
 * a capture hit therefore PROVES the connection dialed the resolver's
 * address, not an independent lookup.
 */

const meta = { ip: "203.0.113.5", userAgent: "vitest" };

/** 1×1 red PNG — insertField stores signature images for real. */
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const publicLookup: LookupFn = async () => [{ address: "203.0.113.10", family: 4 }];
const privateLookup: LookupFn = async () => [{ address: "192.168.1.9", family: 4 }];

/**
 * A plain-http hook on the local capture server, written straight to the table: registration refuses plain http to
 * a public host (lib/webhooks/service.ts), and what these tests check is delivery, which they pin to 127.0.0.1.
 */
async function captureHook(url: string, events: string[]): Promise<{ id: string; secret: string }> {
  const id = newId("wbh");
  const secret = `whsec_capture_${id}`;
  await db.insert(webhooks).values({ id, url, secret: encryptSecret(secret), events });
  return { id, secret };
}

// Webhooks are instance-global: clean up so tests never hear each other's
// events (deliveries cascade with the webhook rows).
afterEach(async () => {
  await db.delete(webhooks);
});

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

async function makeDoc(opts: { testMode?: boolean } = {}): Promise<string> {
  const { id } = await createDocument(db, {
    ownerId: null,
    title: "Webhook NDA",
    testMode: opts.testMode,
    pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
  });
  return id;
}

let fieldSlot = 0;
async function addSignerWithField(docId: string, name: string): Promise<RecipientRow> {
  const r = await addRecipient(db, docId, { name, email: `${name.toLowerCase()}-${docId}@x.com`, role: "signer" });
  const y = 0.05 + 0.06 * (fieldSlot++ % 15);
  await addField(db, docId, { recipientId: r.id, type: "signature", page: 1, x: 0.1, y, w: 0.25, h: 0.05, required: true });
  return r;
}

/** Full real ceremony for one signer: view, consent, sign, complete. */
async function signThrough(r: RecipientRow): Promise<void> {
  const token = r.signingToken!;
  const state = await loadCeremony(db, token);
  await recordViewed(db, token, meta);
  await acceptConsent(db, token, meta);
  const own = state.kind === "active" ? state.fields.filter((f) => f.recipientId === r.id) : [];
  for (const f of own) await insertField(db, token, { fieldId: f.id, signaturePng: PNG_1PX, signatureMode: "type" }, meta);
  await completeCeremony(db, token, meta);
}

async function deliverJobs(webhookId: string) {
  const rows = await db.select().from(jobOutbox).where(eq(jobOutbox.kind, "webhook.deliver"));
  return rows
    .filter((j) => j.payload.webhookId === webhookId)
    .sort((a, b) => a.id.localeCompare(b.id));
}

type EventPayload = Record<string, unknown>;
const payloadOf = (j: { payload: Record<string, unknown> }): EventPayload =>
  j.payload.payload as EventPayload;

interface Captured {
  headers: IncomingHttpHeaders;
  body: string;
}

/** Local capture server; listens on an ephemeral port on all interfaces. */
async function startCapture() {
  const captured: Captured[] = [];
  let status = 200;
  let responseBody = "ok";
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      captured.push({ headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
      res.statusCode = status;
      res.end(responseBody);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    captured,
    setResponse(s: number, body: string) {
      status = s;
      responseBody = body;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("webhooks", () => {
  it("1. createWebhook guards the URL, stores the secret encrypted, returns it once; rotation replaces it", async () => {
    // SSRF reject at registration (IP literal — no DNS involved).
    await expect(
      createWebhook(db, { url: "http://10.0.0.5/hook", events: ["document.completed"] }),
    ).rejects.toThrow(SsrfError);
    expect(await db.select().from(webhooks)).toHaveLength(0);

    const { id, secret } = await createWebhook(
      db,
      { url: "https://hooks.example/x", events: ["document.completed"] },
      publicLookup,
    );
    expect(secret).toMatch(/^whsec_/);
    const [row] = await db.select().from(webhooks).where(eq(webhooks.id, id));
    expect(row.secret).toMatch(/^v1:/); // secretbox at rest, like seal keys
    expect(row.secret).not.toContain(secret);
    expect(decryptSecret(row.secret)).toBe(secret);

    const { secret: rotated } = await rotateWebhookSecret(db, id);
    expect(rotated).toMatch(/^whsec_/);
    expect(rotated).not.toBe(secret);
    const [after] = await db.select().from(webhooks).where(eq(webhooks.id, id));
    expect(decryptSecret(after.secret)).toBe(rotated);
    // A signature minted under the old secret no longer matches what the
    // rotated secret produces over the same body.
    const body = JSON.stringify({ event: "document.completed" });
    expect(createHmac("sha256", secret).update(body).digest("hex")).not.toBe(
      createHmac("sha256", rotated).update(body).digest("hex"),
    );

    await expect(rotateWebhookSecret(db, "wbh_missing")).rejects.toThrow(/not found/);
  });

  it("2. lifecycle emission fans out only to subscribed webhooks, exactly once, keys exact", async () => {
    const a = await createWebhook(
      db,
      { url: "https://hooks.example/a", events: ["document.completed"] },
      publicLookup,
    );
    const b = await createWebhook(
      db,
      { url: "https://hooks.example/b", events: ["document.sent", "recipient.viewed", "recipient.signed"] },
      publicLookup,
    );

    const docId = await makeDoc();
    const ada = await addSignerWithField(docId, "Ada");
    const bob = await addSignerWithField(docId, "Bob");
    await sendDocument(db, docId);
    await signThrough(ada);
    await signThrough(bob);

    // Hook A: exactly one document.completed — nothing else in the flow.
    const aJobs = await deliverJobs(a.id);
    expect(aJobs).toHaveLength(1);
    expect(aJobs[0].idempotencyKey).toBe(`wh:${a.id}:document.completed:${docId}:`);
    expect(aJobs[0].maxAttempts).toBe(8);
    const completedPayload = payloadOf(aJobs[0]);
    expect(completedPayload.event).toBe("document.completed");
    expect(completedPayload.documentId).toBe(docId);
    expect(completedPayload.title).toBe("Webhook NDA");
    expect(completedPayload.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // Hook B: document.sent once, recipient.viewed and recipient.signed per
    // signer — the recipientId discriminator keeps the two signers distinct.
    const bJobs = await deliverJobs(b.id);
    const keys = new Set(bJobs.map((j) => j.idempotencyKey));
    expect(keys).toEqual(
      new Set([
        `wh:${b.id}:document.sent:${docId}:`,
        `wh:${b.id}:recipient.viewed:${docId}:${ada.id}`,
        `wh:${b.id}:recipient.viewed:${docId}:${bob.id}`,
        `wh:${b.id}:recipient.signed:${docId}:${ada.id}`,
        `wh:${b.id}:recipient.signed:${docId}:${bob.id}`,
      ]),
    );
    const signedAda = bJobs.find((j) => j.idempotencyKey!.endsWith(`recipient.signed:${docId}:${ada.id}`))!;
    expect(payloadOf(signedAda)).toMatchObject({
      event: "recipient.signed",
      documentId: docId,
      recipientId: ada.id,
      name: "Ada",
      email: ada.email,
    });

    // Re-running the transition duplicates nothing (uniform idempotency)...
    expect((await completeCeremony(db, bob.signingToken!, meta)).already).toBe(true);
    // ...and a raw re-emission dedupes on the idempotency key itself.
    const [docRow] = await db.select().from(documents).where(eq(documents.id, docId));
    await emitWebhookEvent(db, "document.completed", docRow);
    expect(await deliverJobs(a.id)).toHaveLength(1);
    expect(await deliverJobs(b.id)).toHaveLength(5);
  });

  it("3. delivery POSTs HMAC-signed JSON dialed via the PINNED address; deliveries record 200s and 500s", async () => {
    const capture = await startCapture();
    try {
      // hook.example is NXDOMAIN in real DNS: the capture server receiving
      // this request proves the socket dialed the resolver's vetted address
      // (127.0.0.1), not an independent lookup by the HTTP client.
      const url = `http://hook.example:${capture.port}/hook`;
      const { id, secret } = await captureHook(url, ["document.completed"]);
      const pinned = async () => [{ address: "127.0.0.1", family: 4 }];
      const payload = {
        event: "document.completed",
        timestamp: "2026-08-18T00:00:00.000Z",
        documentId: "doc_webhooktest0000",
        title: "Webhook NDA",
      };

      await runWebhookDelivery(db, { webhookId: id, event: "document.completed", payload }, {
        resolveUrl: pinned,
      });

      expect(capture.captured).toHaveLength(1);
      const req = capture.captured[0];
      expect(req.headers.host).toBe(`hook.example:${capture.port}`); // Host preserved across the pin
      expect(JSON.parse(req.body)).toEqual(payload);
      expect(req.headers["content-type"]).toBe("application/json");
      expect(req.headers["x-corsac-event"]).toBe("document.completed");
      expect(req.headers["x-corsac-delivery"]).toMatch(/^dlv_/);
      // Recompute the HMAC over the raw body with the registration secret.
      const expected = createHmac("sha256", secret).update(req.body).digest("hex");
      expect(req.headers["x-corsac-signature"]).toBe(`sha256=${expected}`);

      const okRows = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, id));
      expect(okRows).toHaveLength(1);
      expect(okRows[0].id).toBe(req.headers["x-corsac-delivery"]);
      expect(okRows[0].event).toBe("document.completed");
      expect(okRows[0].payload).toEqual(payload);
      expect(okRows[0].attempt).toBe(1);
      expect(okRows[0].statusCode).toBe(200);
      expect(okRows[0].responseSnippet).toBe("ok");
      expect(okRows[0].deliveredAt).not.toBeNull();

      // A 500 throws (the outbox retries) and records the failed attempt.
      capture.setResponse(500, "boom".repeat(200)); // 800 chars — over the snippet cap
      await expect(
        runWebhookDelivery(db, { webhookId: id, event: "document.completed", payload }, {
          attempt: 2,
          resolveUrl: pinned,
        }),
      ).rejects.toThrow(/500/);
      const rows = (await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, id)))
        .sort((a, b) => a.attempt - b.attempt);
      expect(rows).toHaveLength(2);
      expect(rows[1].attempt).toBe(2);
      expect(rows[1].statusCode).toBe(500);
      expect(rows[1].responseSnippet).toHaveLength(500); // capped
      expect(rows[1].responseSnippet).toMatch(/^boom/);
      expect(rows[1].deliveredAt).toBeNull();
    } finally {
      await capture.close();
    }
  });

  it("4. delivery re-runs the SSRF guard at send time — no request, no delivery row", async () => {
    const capture = await startCapture();
    try {
      // Registered while resolving public; by delivery time the hostname
      // resolves private (DNS rebinding) — the production resolver (with
      // only its DNS injected) throws before any request goes out.
      const { id } = await createWebhook(
        db,
        { url: `https://hook.example:${capture.port}/hook`, events: ["document.completed"] },
        publicLookup,
      );
      await expect(
        runWebhookDelivery(
          db,
          { webhookId: id, event: "document.completed", payload: { event: "document.completed" } },
          { resolveUrl: (u) => resolveDeliverableUrl(u, privateLookup) },
        ),
      ).rejects.toThrow(SsrfError);
      expect(capture.captured).toHaveLength(0); // no request was made
      expect(await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, id))).toHaveLength(0);
    } finally {
      await capture.close();
    }
  });

  it("5. document.sealed carries working vtoken URLs (+ test_mode); document.completed carries none", async () => {
    const { id } = await createWebhook(
      db,
      { url: "https://hooks.example/sealed", events: ["document.completed", "document.sealed"] },
      publicLookup,
    );
    const docId = await makeDoc({ testMode: true });
    const ada = await addSignerWithField(docId, "Ada");
    await sendDocument(db, docId);
    await signThrough(ada);
    await runTerminalSeal(db, docId);

    const jobs = await deliverJobs(id);
    expect(jobs.map((j) => j.payload.event).sort()).toEqual(["document.completed", "document.sealed"]);

    // At completion the vtoken does not exist yet — the completed payload
    // carries no URLs (never fabricated); sealed is the artifact event.
    const completed = payloadOf(jobs.find((j) => j.payload.event === "document.completed")!);
    expect(completed.test_mode).toBe(true);
    expect(completed).not.toHaveProperty("signedPdfUrl");
    expect(completed).not.toHaveProperty("certificateUrl");

    const [row] = await db.select().from(documents).where(eq(documents.id, docId));
    expect(row.verificationToken).toBeTruthy(); // minted by the seal pipeline
    const sealed = payloadOf(jobs.find((j) => j.payload.event === "document.sealed")!);
    expect(sealed.status).toBe("completed"); // sealed fires for every terminal outcome — status says which
    expect(sealed.test_mode).toBe(true);
    expect(sealed.signedPdfUrl).toBe(`${env().BASE_URL}/verify/${row.verificationToken}/artifact`);
    expect(sealed.certificateUrl).toBe(`${env().BASE_URL}/verify/${row.verificationToken}/certificate`);
  });

  it("6. zero subscribed webhooks: the transition commits and emits nothing", async () => {
    const docId = await makeDoc();
    const ada = await addSignerWithField(docId, "Ada");
    await sendDocument(db, docId);
    await signThrough(ada); // no webhooks registered at all

    const [row] = await db.select().from(documents).where(eq(documents.id, docId));
    expect(row.completedAt).not.toBeNull(); // the transition committed
    const jobs = await db.select().from(jobOutbox).where(eq(jobOutbox.kind, "webhook.deliver"));
    expect(jobs.filter((j) => payloadOf(j)?.documentId === docId)).toHaveLength(0);
  });

  it("7. decline and void emission sites fire in their transactions; their seals carry status", async () => {
    const hook = await createWebhook(
      db,
      {
        url: "https://hooks.example/d",
        events: ["recipient.declined", "document.declined", "document.voided", "document.sealed"],
      },
      publicLookup,
    );

    const declined = await makeDoc();
    const ada = await addSignerWithField(declined, "Ada");
    await sendDocument(db, declined);
    await declineCeremony(db, ada.signingToken!, { reason: "no thanks" }, meta);

    const voided = await makeDoc();
    await addSignerWithField(voided, "Bob");
    await sendDocument(db, voided);
    await voidDocument(db, voided, { reason: "obsolete" });

    await runTerminalSeal(db, declined);
    await runTerminalSeal(db, voided);

    const jobs = await deliverJobs(hook.id);
    expect(new Set(jobs.map((j) => j.idempotencyKey))).toEqual(
      new Set([
        `wh:${hook.id}:recipient.declined:${declined}:${ada.id}`,
        `wh:${hook.id}:document.declined:${declined}:`,
        `wh:${hook.id}:document.voided:${voided}:`,
        `wh:${hook.id}:document.sealed:${declined}:`,
        `wh:${hook.id}:document.sealed:${voided}:`,
      ]),
    );
    const rd = payloadOf(jobs.find((j) => j.payload.event === "recipient.declined")!);
    expect(rd).toMatchObject({ recipientId: ada.id, name: "Ada", email: ada.email });

    // A consumer can tell a declined/voided artifact from a completed one
    // without joining other events.
    const sealedOf = (docId: string) =>
      payloadOf(jobs.find((j) => j.payload.event === "document.sealed" && payloadOf(j).documentId === docId)!);
    expect(sealedOf(declined).status).toBe("declined");
    expect(sealedOf(voided).status).toBe("voided");
  });

  it("8. a hostile endpoint cannot stream unbounded: the response is capped at 64 KiB and destroyed", async () => {
    // 1 MiB of response, dripped — an endpoint that answers 200 and then
    // keeps talking. Only the first 64 KiB may ever be buffered.
    const CHUNK = "x".repeat(16 * 1024);
    const CHUNKS = 64;
    let written = 0;
    let closedEarly: boolean | null = null;
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.on("error", () => {}); // the client hangs up mid-stream, by design
      const drip = setInterval(() => {
        if (written >= CHUNKS) {
          clearInterval(drip);
          res.end();
          return;
        }
        written += 1;
        res.write(CHUNK);
      }, 2);
      res.on("close", () => {
        closedEarly = !res.writableEnded;
        clearInterval(drip);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const res = await pinnedPost({
        url: new URL(`http://127.0.0.1:${port}/hook`),
        address: "127.0.0.1",
        headers: { "content-type": "application/json" },
        body: "{}",
        timeoutMs: 5_000,
      });
      expect(res.status).toBe(200);
      expect(Buffer.byteLength(res.body)).toBe(64 * 1024); // exactly the cap, no more
      expect(written).toBeLessThan(CHUNKS); // the sender never got to finish
      // The cap does not merely stop reading — it hangs up on the endpoint.
      await vi.waitFor(() => expect(closedEarly).toBe(true));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("9. setWebhookEnabled flips delivery off: a disabled hook is skipped at emission", async () => {
    const hook = await createWebhook(
      db,
      { url: "https://hooks.example/toggle", events: ["document.sent", "document.completed"] },
      publicLookup,
    );

    expect(await setWebhookEnabled(db, hook.id, false)).toBe(true);
    const [off] = await db.select().from(webhooks).where(eq(webhooks.id, hook.id));
    expect(off.enabled).toBe(false);

    // A whole real flow while disabled: emission filters on `enabled`, so
    // not one delivery job exists for this hook.
    const docId = await makeDoc();
    const ada = await addSignerWithField(docId, "Ada");
    await sendDocument(db, docId);
    await signThrough(ada);
    expect(await deliverJobs(hook.id)).toHaveLength(0);

    // Re-enabled, the very next event reaches it again.
    expect(await setWebhookEnabled(db, hook.id, true)).toBe(true);
    const [docRow] = await db.select().from(documents).where(eq(documents.id, docId));
    await emitWebhookEvent(db, "document.completed", docRow);
    const jobs = await deliverJobs(hook.id);
    expect(jobs).toHaveLength(1);
    expect(payloadOf(jobs[0]).event).toBe("document.completed");

    expect(await setWebhookEnabled(db, "wbh_missing", false)).toBe(false);
  });
  it("4. a webhook hears only the documents its registrant may see", async () => {
    const person = async (role: "admin" | "member", off = false) => {
      const id = newId("usr");
      await db.insert(users).values({
        id, email: `${id}@test.local`, name: id, role, deactivatedAt: off ? new Date() : null,
      });
      return id;
    };
    const [admin, member, other, gone] = [await person("admin"), await person("member"), await person("member"), await person("admin", true)];
    const hook = async (createdBy: string | null) =>
      (await createWebhook(db, { url: "https://hooks.example/v", events: ["document.sent"], createdBy }, publicLookup)).id;
    const hooks = { admin: await hook(admin), member: await hook(member), gone: await hook(gone), legacy: await hook(null) };
    const doc = async (ownerId: string, visibility: "private" | "admins" | "org") => {
      const id = await makeDoc();
      await db.update(documents).set({ ownerId, visibility }).where(eq(documents.id, id));
      const [row] = await db.select().from(documents).where(eq(documents.id, id));
      await emitWebhookEvent(db, "document.sent", row);
      return id;
    };
    const othersPrivate = await doc(other, "private");
    const othersAdmins = await doc(other, "admins");
    const othersOrg = await doc(other, "org");
    const membersPrivate = await doc(member, "private");
    const heard = async (webhookId: string) =>
      new Set((await deliverJobs(webhookId)).map((j) => payloadOf(j).documentId as string));

    expect(await heard(hooks.admin)).toEqual(new Set([othersAdmins, othersOrg]));
    expect(await heard(hooks.member)).toEqual(new Set([othersOrg, membersPrivate]));
    expect(await heard(hooks.gone)).toEqual(new Set());
    expect(await heard(hooks.legacy)).toEqual(new Set([othersAdmins, othersOrg]));
    expect(await heard(hooks.admin)).not.toContain(othersPrivate);
  });
});
