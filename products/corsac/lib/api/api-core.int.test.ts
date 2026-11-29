import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { apiIdempotency, apiKeys, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { requireApiKey } from "./auth";
import { withIdempotency } from "./idempotency";
import { createApiKey, revokeApiKey, verifyBearer } from "./keys";

let userId: string;

beforeAll(async () => {
  userId = newId("usr");
  await db.insert(users).values({
    id: userId,
    email: `api-core-${userId}@test.local`,
    name: "API Core",
    passwordHash: "x",
  });
});

// Leave `users` the way we found it: the auth suite bootstraps first-boot
// against an empty table, and file order is sequencer-dependent — our api
// key rows would otherwise also FK-block its reset.
afterAll(async () => {
  await db.delete(apiKeys).where(eq(apiKeys.createdBy, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe("api keys", () => {
  it("mints csk_ keys, stores only the digest, verifies and bumps lastUsedAt", async () => {
    const { id, key } = await createApiKey(db, { label: "ci", createdBy: userId });
    expect(key.startsWith("csk_")).toBe(true);
    expect(key.length).toBeGreaterThanOrEqual(36);

    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
    expect(row.lastUsedAt).toBeNull();
    const rowText = JSON.stringify(row);
    expect(rowText).not.toContain(key);
    expect(rowText).not.toContain(key.slice("csk_".length)); // raw token absent too

    const verified = await verifyBearer(db, key);
    expect(verified).toMatchObject({ ok: true, row: { id } });
    const [after] = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
    expect(after.lastUsedAt).not.toBeNull();

    expect(await verifyBearer(db, "csk_wrong")).toEqual({ ok: false, reason: "unknown" });
    expect(await verifyBearer(db, "sk_live_nope")).toEqual({ ok: false, reason: "malformed" });
  });

  it("an expired key reports `expired` and stops bumping lastUsedAt", async () => {
    const { id, key } = await createApiKey(db, {
      label: "stale",
      createdBy: userId,
      expiresAt: new Date(Date.now() - 1000),
    });
    expect(await verifyBearer(db, key)).toEqual({ ok: false, reason: "expired" });
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
    expect(row.lastUsedAt).toBeNull(); // refused keys must not look recently used
  });

  it("revokeApiKey stamps revokedAt, keeps the row, and the key stops authenticating", async () => {
    const { id, key } = await createApiKey(db, { label: "gone", createdBy: userId });
    expect(await revokeApiKey(db, id)).toBe(true);
    expect(await verifyBearer(db, key)).toEqual({ ok: false, reason: "unknown" });
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
    expect(row.revokedAt).toBeInstanceOf(Date);
    expect(row.label).toBe("gone");
    // Idempotent, and the first instant is the one kept.
    expect(await revokeApiKey(db, id)).toBe(false);
    const [again] = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
    expect(again.revokedAt).toEqual(row.revokedAt);
  });
});

describe("requireApiKey", () => {
  it("401 problem + WWW-Authenticate: Bearer with no header", async () => {
    const out = await requireApiKey(new Request("http://localhost/api/v1/documents"));
    expect(out).toBeInstanceOf(Response);
    const res = out as Response;
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
    expect(res.headers.get("content-type")).toBe("application/problem+json");
  });

  it("401 on an unknown key", async () => {
    const out = await requireApiKey(
      new Request("http://localhost/api/v1/documents", {
        headers: { authorization: "Bearer csk_unknown" },
      }),
    );
    expect(out).toBeInstanceOf(Response);
    expect((out as Response).status).toBe(401);
  });

  it("the 401 detail names which of the three refusals happened", async () => {
    const { key } = await createApiKey(db, {
      label: "auth-stale",
      createdBy: userId,
      expiresAt: new Date(Date.now() - 1000),
    });
    const detailFor = async (token?: string) => {
      const out = await requireApiKey(
        new Request("http://localhost/api/v1/documents", {
          headers: token ? { authorization: `Bearer ${token}` } : {},
        }),
      );
      return ((await (out as Response).json()) as { detail: string }).detail;
    };
    expect(await detailFor()).toContain("Provide an API key");
    expect(await detailFor("sk_live_nope")).toContain("not a Corsac API key");
    expect(await detailFor("csk_unknown")).toContain("not recognised");
    expect(await detailFor(key)).toContain("expired");
  });

  it("returns the key row for a valid key", async () => {
    const { id, key } = await createApiKey(db, { label: "auth", createdBy: userId });
    const out = await requireApiKey(
      new Request("http://localhost/api/v1/documents", {
        headers: { authorization: `Bearer ${key}` },
      }),
    );
    expect(out).not.toBeInstanceOf(Response);
    expect((out as { id: string }).id).toBe(id);
  });
});

describe("withIdempotency", () => {
  const post = (key?: string) =>
    new Request("http://localhost/api/v1/documents", {
      method: "POST",
      headers: key ? { "idempotency-key": key } : {},
    });

  it("same key + same body: handler runs once, replay is byte-identical", async () => {
    let calls = 0;
    const handler = async () => {
      calls += 1;
      return Response.json({ ok: true, seq: calls }, { status: 201 });
    };
    const body = Buffer.from(JSON.stringify({ title: "a" }));

    const first = await withIdempotency(post("idem-replay"), body, "key_a", handler);
    expect(first.status).toBe(201);
    const firstText = await first.text();

    const second = await withIdempotency(post("idem-replay"), body, "key_a", handler);
    expect(calls).toBe(1);
    expect(second.status).toBe(201);
    expect(await second.text()).toBe(firstText);
  });

  it("same key + different body → 422 problem", async () => {
    const handler = async () => Response.json({ ok: true });
    await withIdempotency(post("idem-mismatch"), Buffer.from('{"a":1}'), "key_a", handler);
    const res = await withIdempotency(post("idem-mismatch"), Buffer.from('{"a":2}'), "key_a", handler);
    expect(res.status).toBe(422);
    const problemBody = (await res.json()) as { title: string };
    expect(problemBody.title).toBe("Idempotency-Key reused with a different request");
  });

  it("no header → handler runs every time", async () => {
    let calls = 0;
    const handler = async () => {
      calls += 1;
      return Response.json({ calls });
    };
    await withIdempotency(post(), Buffer.from("{}"), "key_a", handler);
    await withIdempotency(post(), Buffer.from("{}"), "key_a", handler);
    expect(calls).toBe(2);
  });

  it("non-2xx responses are not stored; a retry re-runs the handler", async () => {
    let calls = 0;
    const handler = async () => {
      calls += 1;
      return calls === 1
        ? Response.json({ error: "boom" }, { status: 500 })
        : Response.json({ ok: true }, { status: 200 });
    };
    const body = Buffer.from("{}");

    const first = await withIdempotency(post("idem-5xx"), body, "key_a", handler);
    expect(first.status).toBe(500);
    expect(
      await db.select().from(apiIdempotency).where(eq(apiIdempotency.key, "idem-5xx")),
    ).toHaveLength(0);

    const second = await withIdempotency(post("idem-5xx"), body, "key_a", handler);
    expect(second.status).toBe(200);
    expect(calls).toBe(2);
  });

  it("a thrown handler releases the claim", async () => {
    let calls = 0;
    const handler = async () => {
      calls += 1;
      if (calls === 1) throw new Error("handler crashed");
      return Response.json({ ok: true }, { status: 200 });
    };
    const body = Buffer.from("{}");
    await expect(withIdempotency(post("idem-throw"), body, "key_a", handler)).rejects.toThrow("crashed");
    const retry = await withIdempotency(post("idem-throw"), body, "key_a", handler);
    expect(retry.status).toBe(200);
    expect(calls).toBe(2);
  });

  it("a 2xx non-JSON response releases the claim instead of wedging the key", async () => {
    let calls = 0;
    const handler = async () => {
      calls += 1;
      if (calls === 1) return new Response(null, { status: 204 }); // unparseable: no body
      return Response.json({ ok: true }, { status: 200 });
    };
    const body = Buffer.from("{}");
    await expect(withIdempotency(post("idem-204"), body, "key_a", handler)).rejects.toThrow();
    // The claim must be gone — a retry re-runs the handler rather than 409ing forever.
    expect(
      await db.select().from(apiIdempotency).where(eq(apiIdempotency.key, "idem-204")),
    ).toHaveLength(0);
    const retry = await withIdempotency(post("idem-204"), body, "key_a", handler);
    expect(retry.status).toBe(200);
    expect(calls).toBe(2);
  });

  it("duplicate arriving while the original is in flight → 409 problem", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => (signalStarted = resolve));
    const handler = async () => {
      signalStarted();
      await gate;
      return Response.json({ done: true }, { status: 200 });
    };
    const body = Buffer.from("{}");

    const firstP = withIdempotency(post("idem-inflight"), body, "key_a", handler);
    await started; // the claim row exists once the handler is running

    const second = await withIdempotency(post("idem-inflight"), body, "key_a", async () =>
      Response.json({ never: true }),
    );
    expect(second.status).toBe(409);

    release();
    const first = await firstP;
    expect(first.status).toBe(200);

    // and once the original completes, the same request replays it
    const third = await withIdempotency(post("idem-inflight"), body, "key_a", async () =>
      Response.json({ never: true }),
    );
    expect(await third.json()).toEqual({ done: true });
  });
});
