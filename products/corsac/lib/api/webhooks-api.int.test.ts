import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as deliveriesGET } from "@/app/api/v1/webhooks/[id]/deliveries/route";
import { POST as rotatePOST } from "@/app/api/v1/webhooks/[id]/rotate-secret/route";
import { DELETE as webhookDELETE, GET as webhookGET } from "@/app/api/v1/webhooks/[id]/route";
import { GET as webhooksGET, POST as webhooksPOST } from "@/app/api/v1/webhooks/route";
import { createApiKey } from "@/lib/api/keys";
import { db } from "@/lib/db/client";
import { apiKeys, users, webhookDeliveries, webhooks } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

/**
 * /api/v1 webhook management (spec §8) — register (SSRF-guarded), list,
 * get, delete (deliveries cascade), rotate-secret, and the deliveries
 * page. Route handlers called directly against the real service + scratch
 * DB. Every non-mint JSON body lands in `sweepable` so the final leak
 * sweep can prove signing secrets escape ONLY via create/rotate.
 */

const BASE = "http://localhost/api/v1";
// TEST-NET IP literals: publicly-routable per the SSRF guard, and literal
// hosts never touch DNS — tests stay hermetic without a lookup stub.
const PUBLIC_URL = "https://203.0.113.10/hook";

let apiKey: string;
let keyUserId: string;

// Leak-sweep bookkeeping: bodies that may legally carry a secret go through
// jreadSecret (minted secrets recorded); everything else lands in sweepable.
const sweepable: string[] = [];
const mintedSecrets: string[] = [];

async function jread<T = Record<string, unknown>>(res: Response): Promise<T> {
  const text = await res.text();
  sweepable.push(text);
  return JSON.parse(text) as T;
}

async function jreadSecret<T extends { secret?: string }>(res: Response): Promise<T> {
  const body = JSON.parse(await res.text()) as T;
  if (typeof body.secret === "string") mintedSecrets.push(body.secret);
  return body;
}

beforeAll(async () => {
  keyUserId = newId("usr");
  await db.insert(users).values({
    id: keyUserId,
    email: `webhooks-api-${keyUserId}@test.local`,
    name: "Webhooks API",
    passwordHash: "x",
  });
  ({ key: apiKey } = await createApiKey(db, { label: "webhooks-api", createdBy: keyUserId }));
});

// Webhooks are instance-global: leave none behind for later suites
// (deliveries cascade with the webhook rows). Leave `users` as found.
afterAll(async () => {
  await db.delete(webhooks);
  await db.delete(apiKeys).where(eq(apiKeys.createdBy, keyUserId));
  await db.delete(users).where(eq(users.id, keyUserId));
});

const auth = () => ({ authorization: `Bearer ${apiKey}` });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonReq = (path: string, method: string, body: unknown) =>
  new Request(`${BASE}${path}`, {
    method,
    headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** POST /webhooks through the real route; 201-asserted; secret recorded. */
async function createHook(
  events: string[] = ["document.completed"],
  url: string = PUBLIC_URL,
): Promise<{ id: string; secret: string }> {
  const res = await webhooksPOST(jsonReq("/webhooks", "POST", { url, events }));
  expect(res.status).toBe(201);
  return await jreadSecret<{ id: string; secret: string }>(res);
}

/** Seed a delivery row directly (the delivery job is Task 6's, already tested). */
async function seedDelivery(
  webhookId: string,
  opts: { createdAt: Date; statusCode?: number; delivered?: boolean },
): Promise<string> {
  const id = newId("dlv");
  await db.insert(webhookDeliveries).values({
    id,
    webhookId,
    event: "document.completed",
    payload: { event: "document.completed", documentId: "doc_x" },
    attempt: 1,
    statusCode: opts.statusCode ?? 200,
    responseSnippet: "ok",
    deliveredAt: opts.delivered === false ? null : opts.createdAt,
    createdAt: opts.createdAt,
  });
  return id;
}

describe("POST /api/v1/webhooks", () => {
  it("1. registers a webhook: 201 with the one-time secret; stored encrypted", async () => {
    const res = await webhooksPOST(
      jsonReq("/webhooks", "POST", { url: PUBLIC_URL, events: ["document.completed", "document.sealed"] }),
    );
    expect(res.status).toBe(201);
    const body = await jreadSecret<{
      id: string;
      url: string;
      events: string[];
      enabled: boolean;
      createdAt: string;
      secret: string;
    }>(res);
    expect(body.id).toMatch(/^wbh_/);
    expect(body.url).toBe(PUBLIC_URL);
    expect(body.events).toEqual(["document.completed", "document.sealed"]);
    expect(body.enabled).toBe(true);
    expect(Date.parse(body.createdAt)).not.toBeNaN();
    expect(body.secret).toMatch(/^whsec_/);

    // At rest the secret is encrypted — the plaintext appears nowhere in the row.
    const [row] = await db.select().from(webhooks).where(eq(webhooks.id, body.id));
    expect(row.secret).not.toContain(body.secret);
    expect(row.secret).not.toContain("whsec_");
  });

  const REJECTED_URLS = ["http://203.0.113.10/hook", "http://127.0.0.1/hook", "http://169.254.169.254/latest", "ftp://example.com/x", "not a url"];

  it("2. SSRF-invalid URLs → 422 problem, nothing created", async () => {
    for (const url of REJECTED_URLS) {
      const res = await webhooksPOST(jsonReq("/webhooks", "POST", { url, events: ["document.sent"] }));
      expect(res.status, url).toBe(422);
      expect(res.headers.get("content-type"), url).toBe("application/problem+json");
      expect((await jread<{ title: string }>(res)).title).toBe("Validation failed");
    }
    // Scoped to the URLs this case actually attempted. A global select asserts
    // exclusive ownership of a shared table, and the integration suite runs every
    // file against one scratch database — any other file's webhook lands here.
    const rows = await db.select().from(webhooks);
    expect(rows.filter((w) => REJECTED_URLS.includes(w.url))).toHaveLength(0);
  });

  it("3. unknown event names, empty events, and unknown keys → 422", async () => {
    const unknownEvent = await webhooksPOST(
      jsonReq("/webhooks", "POST", { url: PUBLIC_URL, events: ["document.launched"] }),
    );
    expect(unknownEvent.status).toBe(422);
    expect((await jread<{ detail: string }>(unknownEvent)).detail).toContain("events");

    const empty = await webhooksPOST(jsonReq("/webhooks", "POST", { url: PUBLIC_URL, events: [] }));
    expect(empty.status).toBe(422);

    const strict = await webhooksPOST(
      jsonReq("/webhooks", "POST", { url: PUBLIC_URL, events: ["document.sent"], secret: "mine" }),
    );
    expect(strict.status).toBe(422);
    expect((await jread<{ detail: string }>(strict)).detail).toContain("secret");

    const notJson = await webhooksPOST(
      new Request(`${BASE}/webhooks`, { method: "POST", headers: auth(), body: "nope" }),
    );
    expect(notJson.status).toBe(422);
    await jread(notJson);
  });
});

describe("GET /api/v1/webhooks + GET /api/v1/webhooks/{id}", () => {
  it("4. lists registered webhooks without secrets; detail matches; unknown id → 404", async () => {
    const { id } = await createHook(["recipient.signed"]);
    const list = await webhooksGET(new Request(`${BASE}/webhooks`, { headers: auth() }));
    expect(list.status).toBe(200);
    const page = await jread<{ data: Record<string, unknown>[] }>(list);
    expect(Object.keys(page)).toEqual(["data"]);
    const mine = page.data.find((w) => w.id === id);
    expect(mine).toBeDefined();
    expect(Object.keys(mine!).sort()).toEqual(["createdAt", "enabled", "events", "id", "url"]);

    const detail = await webhookGET(new Request(`${BASE}/webhooks/${id}`, { headers: auth() }), ctx(id));
    expect(detail.status).toBe(200);
    const body = await jread<Record<string, unknown>>(detail);
    expect(body).toEqual(mine);

    const missing = await webhookGET(
      new Request(`${BASE}/webhooks/wbh_missing`, { headers: auth() }),
      ctx("wbh_missing"),
    );
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toBe("application/problem+json");
  });
});

describe("POST /api/v1/webhooks/{id}/rotate-secret", () => {
  it("5. mints a fresh whsec_ (once, in this response only); unknown id → 404", async () => {
    const { id, secret } = await createHook();
    const res = await rotatePOST(
      new Request(`${BASE}/webhooks/${id}/rotate-secret`, { method: "POST", headers: auth() }),
      ctx(id),
    );
    expect(res.status).toBe(200);
    const body = await jreadSecret<{ secret: string }>(res);
    expect(Object.keys(body)).toEqual(["secret"]);
    expect(body.secret).toMatch(/^whsec_/);
    expect(body.secret).not.toBe(secret);

    // The new secret is at rest encrypted like the first.
    const [row] = await db.select().from(webhooks).where(eq(webhooks.id, id));
    expect(row.secret).not.toContain("whsec_");

    const missing = await rotatePOST(
      new Request(`${BASE}/webhooks/wbh_missing/rotate-secret`, { method: "POST", headers: auth() }),
      ctx("wbh_missing"),
    );
    expect(missing.status).toBe(404);
  });
});

describe("DELETE /api/v1/webhooks/{id}", () => {
  it("6. deletes the webhook and cascades its deliveries; unknown id → 404", async () => {
    const { id } = await createHook();
    await seedDelivery(id, { createdAt: new Date() });
    await seedDelivery(id, { createdAt: new Date(), statusCode: 500, delivered: false });

    const res = await webhookDELETE(
      new Request(`${BASE}/webhooks/${id}`, { method: "DELETE", headers: auth() }),
      ctx(id),
    );
    expect(res.status).toBe(204);
    expect(await db.select().from(webhooks).where(eq(webhooks.id, id))).toHaveLength(0);
    expect(
      await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, id)),
    ).toHaveLength(0);

    const missing = await webhookDELETE(
      new Request(`${BASE}/webhooks/${id}`, { method: "DELETE", headers: auth() }),
      ctx(id),
    );
    expect(missing.status).toBe(404);
  });
});

describe("GET /api/v1/webhooks/{id}/deliveries", () => {
  it("7. pages newest-first with the keyset cursor, scoped to the webhook", async () => {
    const { id } = await createHook();
    const { id: otherId } = await createHook();
    const t0 = Date.now();
    const oldest = await seedDelivery(id, { createdAt: new Date(t0 - 3000), statusCode: 500, delivered: false });
    const middle = await seedDelivery(id, { createdAt: new Date(t0 - 2000) });
    const newest = await seedDelivery(id, { createdAt: new Date(t0 - 1000) });
    await seedDelivery(otherId, { createdAt: new Date(t0 - 1500) });

    const url = new URL(`${BASE}/webhooks/${id}/deliveries`);
    url.searchParams.set("limit", "2");
    const first = await deliveriesGET(new Request(url, { headers: auth() }), ctx(id));
    expect(first.status).toBe(200);
    const page1 = await jread<{ data: Record<string, unknown>[]; nextCursor: string | null }>(first);
    expect(Object.keys(page1).sort()).toEqual(["data", "nextCursor"]);
    expect(page1.data.map((d) => d.id)).toEqual([newest, middle]);
    expect(page1.nextCursor).not.toBeNull();

    // The serialized row is exactly the §8 shape — no payload, no webhookId.
    expect(Object.keys(page1.data[0]).sort()).toEqual([
      "attempt", "createdAt", "deliveredAt", "event", "id", "responseSnippet", "statusCode",
    ]);
    expect(page1.data[0]).toMatchObject({ event: "document.completed", attempt: 1, statusCode: 200 });
    expect(typeof page1.data[0].deliveredAt).toBe("string");

    url.searchParams.set("cursor", page1.nextCursor!);
    const second = await deliveriesGET(new Request(url, { headers: auth() }), ctx(id));
    const page2 = await jread<{ data: Record<string, unknown>[]; nextCursor: string | null }>(second);
    expect(page2.data.map((d) => d.id)).toEqual([oldest]);
    expect(page2.nextCursor).toBeNull();
    // The failed attempt serializes honestly: 500, never delivered.
    expect(page2.data[0]).toMatchObject({ statusCode: 500, deliveredAt: null });

    const bad = new URL(`${BASE}/webhooks/${id}/deliveries`);
    bad.searchParams.set("cursor", "not-base64url-json");
    const invalid = await deliveriesGET(new Request(bad, { headers: auth() }), ctx(id));
    expect(invalid.status).toBe(400);

    const missing = await deliveriesGET(
      new Request(`${BASE}/webhooks/wbh_missing/deliveries`, { headers: auth() }),
      ctx("wbh_missing"),
    );
    expect(missing.status).toBe(404);
  });
});

describe("owner scoping", () => {
  it("8a. another key's webhook, and an ownerless one, are 404 on every route and absent from the list", async () => {
    const otherUserId = newId("usr");
    await db.insert(users).values({
      id: otherUserId,
      email: `webhooks-api-other-${otherUserId}@test.local`,
      name: "Other owner",
      passwordHash: "x",
    });
    const { key: otherKey } = await createApiKey(db, { label: "webhooks-api-other", createdBy: otherUserId });
    const otherAuth = { authorization: `Bearer ${otherKey}` };
    try {
      const { id } = await createHook();
      const [row] = await db.select().from(webhooks).where(eq(webhooks.id, id));
      expect(row.createdBy).toBe(keyUserId);
      const ownerless = newId("wbh");
      await db.insert(webhooks).values({ id: ownerless, url: PUBLIC_URL, secret: "x", events: ["document.sent"] });

      for (const target of [id, ownerless]) {
        const headers = target === id ? otherAuth : auth();
        const refusals = [
          await webhookGET(new Request(`${BASE}/webhooks/${target}`, { headers }), ctx(target)),
          await webhookDELETE(new Request(`${BASE}/webhooks/${target}`, { method: "DELETE", headers }), ctx(target)),
          await rotatePOST(new Request(`${BASE}/webhooks/${target}/rotate-secret`, { method: "POST", headers }), ctx(target)),
          await deliveriesGET(new Request(`${BASE}/webhooks/${target}/deliveries`, { headers }), ctx(target)),
        ];
        for (const res of refusals) {
          expect(res.status, target).toBe(404);
          await jread(res);
        }
      }
      // Nothing was deleted or rotated by the refused calls.
      const [after] = await db.select().from(webhooks).where(eq(webhooks.id, id));
      expect(after.secret).toBe(row.secret);

      const list = await jread<{ data: { id: string }[] }>(
        await webhooksGET(new Request(`${BASE}/webhooks`, { headers: otherAuth })),
      );
      expect(list.data.map((w) => w.id)).not.toContain(id);
      const mine = await jread<{ data: { id: string }[] }>(
        await webhooksGET(new Request(`${BASE}/webhooks`, { headers: auth() })),
      );
      expect(mine.data.map((w) => w.id)).toContain(id);
      expect(mine.data.map((w) => w.id)).not.toContain(ownerless);
    } finally {
      await db.delete(apiKeys).where(eq(apiKeys.createdBy, otherUserId));
      await db.delete(users).where(eq(users.id, otherUserId));
    }
  });
});

describe("auth", () => {
  it("8. every webhook endpoint 401s without an API key", async () => {
    const id = "wbh_anon";
    const anon: Array<Promise<Response>> = [
      webhooksPOST(
        new Request(`${BASE}/webhooks`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url: PUBLIC_URL, events: ["document.sent"] }),
        }),
      ),
      webhooksGET(new Request(`${BASE}/webhooks`)),
      webhookGET(new Request(`${BASE}/webhooks/${id}`), ctx(id)),
      webhookDELETE(new Request(`${BASE}/webhooks/${id}`, { method: "DELETE" }), ctx(id)),
      rotatePOST(new Request(`${BASE}/webhooks/${id}/rotate-secret`, { method: "POST" }), ctx(id)),
      deliveriesGET(new Request(`${BASE}/webhooks/${id}/deliveries`), ctx(id)),
    ];
    for (const res of await Promise.all(anon)) {
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toBe("Bearer");
    }
  });
});

describe("leak sweep", () => {
  it("9. secrets appear in NO response outside create/rotate", async () => {
    expect(sweepable.length).toBeGreaterThan(5);
    expect(mintedSecrets.length).toBeGreaterThanOrEqual(5);
    const all = sweepable.join("\n");
    expect(all).not.toContain("whsec_");
    expect(all).not.toContain('"secret"');
    for (const secret of mintedSecrets) expect(all).not.toContain(secret);
  });
});
