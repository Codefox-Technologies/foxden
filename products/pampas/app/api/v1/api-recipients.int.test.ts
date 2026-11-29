import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { GET as listRecipients, POST as addRecipients } from "./forms/[id]/recipients/route";
import { POST as sendReminders } from "./forms/[id]/reminders/route";
import { GET as listDestinations } from "./forms/[id]/destinations/route";
import { PATCH as patchDestination } from "./forms/[id]/destinations/[did]/route";
import { GET as listDeliveries } from "./forms/[id]/deliveries/route";
import { createApiKey } from "@/lib/api/keys";
import { db } from "@/lib/db/client";
import { auditEvents, deliveries, deliveryAttempts, destinations, recipients, users } from "@/lib/db/schema";
import { createDestination } from "@/lib/destinations/service";
import { importDefinition } from "@/lib/forms/service";
import { resetDb } from "@/lib/test/db";
import contact from "../../../templates/contact.json";

const BASE = "http://localhost:3000";
const USER_ID = "usr_api_recipients_int";
// TEST-NET-3 literal: publicly routable per the outbound guard, no DNS.
const WEBHOOK_URL = "http://203.0.113.9/hook?key=TOPSECRET_QUERY";

function req(method: string, path: string, token: string, body?: unknown): Request {
  return new Request(`${BASE}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function ctx(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

function dctx(id: string, did: string): { params: Promise<{ id: string; did: string }> } {
  return { params: Promise.resolve({ id, did }) };
}

async function mint(scope: "read" | "readwrite") {
  return createApiKey(db, { label: `recipients ${scope}`, createdBy: USER_ID, scope });
}

let seq = 0;
async function makeForm(): Promise<string> {
  const { formId } = await importDefinition(contact, { key: `rcpt${seq++}`, name: "Recipients Form", dev: true });
  return formId;
}

async function seedUser() {
  const [user] = await db
    .insert(users)
    .values({
      id: USER_ID,
      email: "api-recipients@example.test",
      name: "Recipients API",
      passwordHash: "not-used-in-this-test",
      role: "admin",
    })
    .returning();
  return user;
}

async function auditRows(action: string) {
  return db.select().from(auditEvents).where(eq(auditEvents.action, action));
}

describe("/api/v1/forms/{id} recipients · reminders · destinations · deliveries", () => {
  beforeEach(async () => {
    await resetDb();
    await seedUser();
  });

  it("a readwrite key adds recipients — counts, DB rows, audit actor apiKey", async () => {
    const formId = await makeForm();
    const { id: keyId, key } = await mint("readwrite");

    const res = await addRecipients(
      req("POST", `/api/v1/forms/${formId}/recipients`, key, {
        recipients: [{ email: "ada@client.test", name: "Ada" }, { email: "bob@client.test" }, { email: "not-an-email" }],
        auth_mode: "otp",
        single_use: true,
        expires_at: "2027-01-01T00:00:00.000Z",
        prefill: { plan: "SENTINEL_PREFILL_VALUE" },
      }),
      ctx(formId),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("ratelimit-limit")).toBe("120");
    expect(await res.json()).toEqual({ created: 2, invalid: 1, duplicates: 0 });

    const rows = await db.select().from(recipients).where(eq(recipients.formId, formId));
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.email).sort()).toEqual(["ada@client.test", "bob@client.test"]);
    for (const row of rows) {
      expect(row.authMode).toBe("otp");
      expect(row.singleUse).toBe(true);
      expect(row.expiresAt?.toISOString()).toBe("2027-01-01T00:00:00.000Z");
      expect(row.prefill).toEqual({ plan: "SENTINEL_PREFILL_VALUE" });
    }

    const audits = await auditRows("recipient.add");
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorType: "apiKey", actorId: keyId, targetType: "form", targetId: formId });
    expect(audits[0].meta).toEqual({ formId, count: 2 });
  });

  it("an expires_at in the past → 422 problem, nothing added (MCP parity)", async () => {
    const formId = await makeForm();
    const { key } = await mint("readwrite");
    const res = await addRecipients(
      req("POST", `/api/v1/forms/${formId}/recipients`, key, {
        recipients: [{ email: "ada@client.test" }],
        auth_mode: "link",
        expires_at: "2020-01-01T00:00:00.000Z",
      }),
      ctx(formId),
    );
    expect(res.status).toBe(422);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(((await res.json()) as { code: string }).code).toBe("expires_at_past");
    expect(await db.select().from(recipients).where(eq(recipients.formId, formId))).toHaveLength(0);
  });

  it("a read key cannot add recipients — 403 problem", async () => {
    const formId = await makeForm();
    const { key } = await mint("read");
    const res = await addRecipients(
      req("POST", `/api/v1/forms/${formId}/recipients`, key, { recipients: [{ email: "a@b.test" }], auth_mode: "link" }),
      ctx(formId),
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
  });

  it("the recipients list carries prefill KEYS but never tokenHash or prefill VALUES", async () => {
    const formId = await makeForm();
    const { key } = await mint("readwrite");
    await addRecipients(
      req("POST", `/api/v1/forms/${formId}/recipients`, key, {
        recipients: [{ email: "ada@client.test", name: "Ada" }],
        auth_mode: "link",
        prefill: { plan: "SENTINEL_PREFILL_VALUE", seat: "SENTINEL_SEAT_VALUE" },
      }),
      ctx(formId),
    );
    const [stored] = await db.select().from(recipients).where(eq(recipients.formId, formId));

    const res = await listRecipients(req("GET", `/api/v1/forms/${formId}/recipients`, key), ctx(formId));
    expect(res.status).toBe(200);
    const text = await res.text();

    // The leak assertion: grep the serialized body for what must not ride.
    expect(text).not.toContain(stored.tokenHash);
    expect(text).not.toContain("tokenHash");
    expect(text).not.toContain("SENTINEL_PREFILL_VALUE");
    expect(text).not.toContain("SENTINEL_SEAT_VALUE");

    const body = JSON.parse(text) as { data: Array<Record<string, unknown>> };
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).toMatchObject({
      id: stored.id,
      email: "ada@client.test",
      name: "Ada",
      authMode: "link",
      singleUse: false,
      status: "created",
      reminderCount: 0,
      lastRemindedAt: null,
      remindersStopped: false,
      prefillKeys: ["plan", "seat"],
    });
  });

  it("POST reminders invites created and reminds started recipients — recorded on the rows, audited as the apiKey", async () => {
    const formId = await makeForm();
    const { id: keyId, key } = await mint("readwrite");
    await addRecipients(
      req("POST", `/api/v1/forms/${formId}/recipients`, key, {
        recipients: [{ email: "new@client.test" }, { email: "underway@client.test" }],
        auth_mode: "link",
      }),
      ctx(formId),
    );
    const rows = await db.select().from(recipients).where(eq(recipients.formId, formId));
    const underway = rows.find((r) => r.email === "underway@client.test")!;
    await db.update(recipients).set({ status: "started" }).where(eq(recipients.id, underway.id));

    const res = await sendReminders(req("POST", `/api/v1/forms/${formId}/reminders`, key), ctx(formId));
    expect(res.status).toBe(200);
    expect(res.headers.get("ratelimit-limit")).toBe("120");
    expect(await res.json()).toEqual({ invited: 1, reminded: 1, skipped: 0 });

    // EMAIL_BACKEND=none accepts the sends — the record is on the recipient rows.
    const after = await db.select().from(recipients).where(eq(recipients.formId, formId));
    const invited = after.find((r) => r.email === "new@client.test")!;
    const reminded = after.find((r) => r.email === "underway@client.test")!;
    expect(invited.status).toBe("sent");
    expect(reminded.reminderCount).toBe(1);
    expect(reminded.lastRemindedAt).not.toBeNull();

    const audits = await auditRows("recipient.remind_now");
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorType: "apiKey", actorId: keyId, targetId: formId });
    expect(audits[0].meta).toEqual({ formId, invited: 1, reminded: 1, skipped: 0 });
  });

  it("GET destinations redacts: webhook URL host+path only, secret never serialized", async () => {
    const formId = await makeForm();
    const user = (await db.select().from(users).where(eq(users.id, USER_ID)))[0];
    const created = (await createDestination({ type: "user", id: user.id }, formId, {
      type: "webhook",
      url: WEBHOOK_URL,
      events: ["response.submitted"],
      profile: "standard",
    })) as { id: string; secret: string };
    expect(created.secret).toMatch(/^whsec_/);
    await createDestination({ type: "user", id: user.id }, formId, { type: "email_notify", to: ["ops@example.test"], frequency: "daily" });

    const { key } = await mint("read");
    const res = await listDestinations(req("GET", `/api/v1/forms/${formId}/destinations`, key), ctx(formId));
    expect(res.status).toBe(200);
    const text = await res.text();

    expect(text).not.toContain("whsec_");
    expect(text).not.toContain(created.secret);
    expect(text).not.toContain("secretEnc");
    expect(text).not.toContain("TOPSECRET_QUERY");

    const body = JSON.parse(text) as { data: Array<Record<string, unknown>> };
    expect(body.data).toHaveLength(2);
    const webhook = body.data.find((d) => d.type === "webhook");
    expect(webhook).toEqual({
      id: created.id,
      type: "webhook",
      enabled: true,
      frequency: "immediate",
      config: { type: "webhook", url: "203.0.113.9/hook", events: ["response.submitted"], profile: "standard" },
    });
    expect(body.data.find((d) => d.type === "email_notify")).toMatchObject({
      frequency: "daily",
      config: { type: "email_notify", to: ["ops@example.test"] },
    });
  });

  it("PATCH { enabled: false } flips the destination and audits as the apiKey", async () => {
    const formId = await makeForm();
    const user = (await db.select().from(users).where(eq(users.id, USER_ID)))[0];
    const created = (await createDestination({ type: "user", id: user.id }, formId, {
      type: "webhook",
      url: WEBHOOK_URL,
      events: ["response.submitted"],
      profile: "standard",
    })) as { id: string };

    const { id: keyId, key } = await mint("readwrite");
    const res = await patchDestination(
      req("PATCH", `/api/v1/forms/${formId}/destinations/${created.id}`, key, { enabled: false }),
      dctx(formId, created.id),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    const [row] = await db.select().from(destinations).where(eq(destinations.id, created.id));
    expect(row.enabled).toBe(false);

    const audits = await auditRows("destination.enable");
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorType: "apiKey", actorId: keyId, targetId: created.id });
  });

  it("PATCH with { url } → 422 problem naming the rejected key, nothing applied", async () => {
    const formId = await makeForm();
    const user = (await db.select().from(users).where(eq(users.id, USER_ID)))[0];
    const created = (await createDestination({ type: "user", id: user.id }, formId, {
      type: "webhook",
      url: WEBHOOK_URL,
      events: ["response.submitted"],
      profile: "standard",
    })) as { id: string };

    const { key } = await mint("readwrite");
    const res = await patchDestination(
      req("PATCH", `/api/v1/forms/${formId}/destinations/${created.id}`, key, {
        enabled: false,
        url: "https://attacker.example/steal",
      }),
      dctx(formId, created.id),
    );
    expect(res.status).toBe(422);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    const body = (await res.json()) as { detail: string };
    expect(body.detail).toContain("url");

    // Rejected before anything applied: enabled untouched, URL untouched.
    const [row] = await db.select().from(destinations).where(eq(destinations.id, created.id));
    expect(row.enabled).toBe(true);
    expect(row.config).toMatchObject({ url: WEBHOOK_URL });
  });

  it("deliveries list paginates by (created_at, id) keyset, attempts riding as stored", async () => {
    const formId = await makeForm();
    const user = (await db.select().from(users).where(eq(users.id, USER_ID)))[0];
    const created = (await createDestination({ type: "user", id: user.id }, formId, {
      type: "webhook",
      url: WEBHOOK_URL,
      events: ["response.submitted"],
      profile: "standard",
    })) as { id: string };

    const t0 = new Date("2026-08-20T10:00:00.000Z");
    const t1 = new Date("2026-08-20T11:00:00.000Z");
    // Recipient-event rows: the table CHECK wants exactly one of
    // response_id/recipient_id, and recipient_id references recipients.
    await db.insert(recipients).values(
      ["a", "b", "c"].map((s) => ({
        id: `rcp_seed_${s}`,
        formId,
        email: `${s}@client.test`,
        tokenHash: `th_seed_${s}`,
      })),
    );
    await db.insert(deliveries).values([
      { id: "dlv_a", destinationId: created.id, event: "recipient.opened", recipientId: "rcp_seed_a", status: "delivered", createdAt: t0, updatedAt: t0 },
      // b and c share a created_at — the id tiebreaker orders and pages them.
      { id: "dlv_b", destinationId: created.id, event: "recipient.started", recipientId: "rcp_seed_b", status: "failed", lastStatusCode: 500, createdAt: t1, updatedAt: t1 },
      { id: "dlv_c", destinationId: created.id, event: "recipient.opened", recipientId: "rcp_seed_c", status: "delivered", createdAt: t1, updatedAt: t1 },
    ]);
    await db.insert(deliveryAttempts).values([
      { id: "att_1", deliveryId: "dlv_b", at: t1, statusCode: 500, durationMs: 12, responseBody: "[scrubbed]", error: "http_500" },
      { id: "att_2", deliveryId: "dlv_b", at: new Date(t1.getTime() + 1000), statusCode: 200, durationMs: 8 },
    ]);

    const { key } = await mint("read");
    const first = await listDeliveries(req("GET", `/api/v1/forms/${formId}/deliveries?limit=2`, key), ctx(formId));
    expect(first.status).toBe(200);
    const page1 = (await first.json()) as {
      data: Array<{ delivery: { id: string; createdAt: string }; attempts: Array<Record<string, unknown>> }>;
      nextCursor: string | null;
    };
    expect(page1.data.map((r) => r.delivery.id)).toEqual(["dlv_c", "dlv_b"]);
    expect(page1.nextCursor).toBeTruthy();
    expect(page1.data[0].delivery.createdAt).toBe("2026-08-20T11:00:00.000Z");

    // Attempts ride as stored (scrubbed at write) — oldest first.
    const b = page1.data[1];
    expect(b.attempts).toHaveLength(2);
    expect(b.attempts[0]).toMatchObject({ id: "att_1", statusCode: 500, durationMs: 12, responseBody: "[scrubbed]", error: "http_500" });
    expect(b.attempts[1]).toMatchObject({ id: "att_2", statusCode: 200 });

    const second = await listDeliveries(
      req("GET", `/api/v1/forms/${formId}/deliveries?limit=2&cursor=${page1.nextCursor}`, key),
      ctx(formId),
    );
    const page2 = (await second.json()) as { data: Array<{ delivery: { id: string } }>; nextCursor: string | null };
    expect(page2.data.map((r) => r.delivery.id)).toEqual(["dlv_a"]);
    expect(page2.nextCursor).toBeNull();

    // limit=1 walks the cursor boundary THROUGH the same-timestamp pair: the
    // step from dlv_c to its sibling dlv_b is the id-tiebreaker proof — a
    // timestamp-only comparison would drop dlv_b here.
    const one = await listDeliveries(req("GET", `/api/v1/forms/${formId}/deliveries?limit=1`, key), ctx(formId));
    const walk1 = (await one.json()) as { data: Array<{ delivery: { id: string } }>; nextCursor: string | null };
    expect(walk1.data.map((r) => r.delivery.id)).toEqual(["dlv_c"]);
    expect(walk1.nextCursor).toBeTruthy();
    const two = await listDeliveries(
      req("GET", `/api/v1/forms/${formId}/deliveries?limit=1&cursor=${walk1.nextCursor}`, key),
      ctx(formId),
    );
    const walk2 = (await two.json()) as { data: Array<{ delivery: { id: string } }>; nextCursor: string | null };
    expect(walk2.data.map((r) => r.delivery.id)).toEqual(["dlv_b"]);
    expect(walk2.nextCursor).toBeTruthy();
    const three = await listDeliveries(
      req("GET", `/api/v1/forms/${formId}/deliveries?limit=1&cursor=${walk2.nextCursor}`, key),
      ctx(formId),
    );
    const walk3 = (await three.json()) as { data: Array<{ delivery: { id: string } }>; nextCursor: string | null };
    expect(walk3.data.map((r) => r.delivery.id)).toEqual(["dlv_a"]);
    expect(walk3.nextCursor).toBeNull();

    const bad = await listDeliveries(req("GET", `/api/v1/forms/${formId}/deliveries?cursor=%25bad`, key), ctx(formId));
    expect(bad.status).toBe(400);
  });

  it("an unknown form id → one uniform 404 problem across the resource routes", async () => {
    const { key } = await mint("readwrite");
    const missing = "frm_does_not_exist";
    const responses = await Promise.all([
      listRecipients(req("GET", `/api/v1/forms/${missing}/recipients`, key), ctx(missing)),
      addRecipients(
        req("POST", `/api/v1/forms/${missing}/recipients`, key, { recipients: [{ email: "a@b.test" }], auth_mode: "link" }),
        ctx(missing),
      ),
      sendReminders(req("POST", `/api/v1/forms/${missing}/reminders`, key), ctx(missing)),
      listDestinations(req("GET", `/api/v1/forms/${missing}/destinations`, key), ctx(missing)),
      listDeliveries(req("GET", `/api/v1/forms/${missing}/deliveries`, key), ctx(missing)),
    ]);
    const bodies = [];
    for (const res of responses) {
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toBe("application/problem+json");
      bodies.push(await res.json());
    }
    for (const body of bodies) expect(body).toEqual(bodies[0]);

    // A destination miss (unknown did, or a did under a missing form) is its own uniform body.
    const patchMiss = await patchDestination(
      req("PATCH", `/api/v1/forms/${missing}/destinations/dst_nope`, key, { enabled: false }),
      dctx(missing, "dst_nope"),
    );
    expect(patchMiss.status).toBe(404);
    expect(patchMiss.headers.get("content-type")).toBe("application/problem+json");

    // No reminder audit was written for the missing form (the 404 fires first).
    expect(await auditRows("recipient.remind_now")).toHaveLength(0);
  });
});
