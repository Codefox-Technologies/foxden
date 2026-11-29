import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiGate } from "@/lib/api/gate";
import { createApiKey } from "@/lib/api/keys";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { resetDb } from "@/lib/test/db";

const USER_ID = "usr_api_gate_int";

function req(token?: string): Request {
  return new Request("http://localhost:3001/api/v1/forms", {
    headers: token !== undefined ? { authorization: `Bearer ${token}` } : {},
  });
}

async function mint(scope: "read" | "readwrite") {
  return createApiKey(db, { label: `gate ${scope}`, createdBy: USER_ID, scope });
}

describe("apiGate", () => {
  beforeEach(async () => {
    await resetDb();
    await db.insert(users).values({
      id: USER_ID,
      email: "api-gate@example.test",
      name: "Gate Keeper",
      passwordHash: "not-used-in-this-test",
      role: "admin",
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("no Authorization header → 401 problem+json with WWW-Authenticate: Bearer", async () => {
    const gate = await apiGate(req(), "read");
    if (!(gate instanceof Response)) throw new Error("expected a refusal Response");
    expect(gate.status).toBe(401);
    expect(gate.headers.get("content-type")).toBe("application/problem+json");
    expect(gate.headers.get("www-authenticate")).toBe("Bearer");
    expect(await gate.json()).toEqual({
      type: "about:blank",
      title: "Unauthorized",
      status: 401,
      detail: "Missing bearer token",
    });
  });

  it("unknown token → 401 whose detail never echoes the presented token", async () => {
    const token = `pfk_${"a".repeat(32)}`;
    const gate = await apiGate(req(token), "read");
    if (!(gate instanceof Response)) throw new Error("expected a refusal Response");
    expect(gate.status).toBe(401);
    expect(gate.headers.get("www-authenticate")).toBe("Bearer");
    const body = (await gate.json()) as { detail: string };
    expect(body.detail).not.toContain(token);
    expect(body.detail).not.toContain("a".repeat(32));
  });

  it('read-scope key on need "readwrite" → 403 problem naming the scope', async () => {
    const { key } = await mint("read");
    const gate = await apiGate(req(key), "readwrite");
    if (!(gate instanceof Response)) throw new Error("expected a refusal Response");
    expect(gate.status).toBe(403);
    expect(gate.headers.get("content-type")).toBe("application/problem+json");
    const body = (await gate.json()) as { title: string; detail: string };
    expect(body.title).toBe("Forbidden");
    expect(body.detail).toContain("read-only");
    expect(body.detail).toContain("readwrite");
  });

  it("happy path returns the key and RateLimit-* headers for the success response", async () => {
    const { id, key } = await mint("readwrite");
    const gate = await apiGate(req(key), "readwrite");
    if (gate instanceof Response) throw new Error(`expected passage, got ${gate.status}`);
    expect(gate.key.id).toBe(id);
    expect(gate.headers["ratelimit-limit"]).toBe("120");
    expect(Number(gate.headers["ratelimit-remaining"])).toBeLessThanOrEqual(119);
    expect(Number(gate.headers["ratelimit-reset"])).toBeGreaterThanOrEqual(1);
  });

  it("the 121st call inside a minute → 429 with retry-after", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.now()); // freeze refill
    const { key } = await mint("read");
    for (let i = 0; i < 120; i++) {
      const gate = await apiGate(req(key), "read");
      if (gate instanceof Response) throw new Error(`call ${i + 1} refused with ${gate.status}`);
    }
    const gate = await apiGate(req(key), "read");
    if (!(gate instanceof Response)) throw new Error("expected the 121st call to be refused");
    expect(gate.status).toBe(429);
    expect(gate.headers.get("content-type")).toBe("application/problem+json");
    expect(gate.headers.get("ratelimit-remaining")).toBe("0");
    expect(gate.headers.get("retry-after")).toBeTruthy();
  });

  it("the api_destructive bucket trips at 20", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.now()); // freeze refill
    const { key } = await mint("readwrite");
    for (let i = 0; i < 20; i++) {
      const gate = await apiGate(req(key), "readwrite", { bucket: "api_destructive" });
      if (gate instanceof Response) throw new Error(`call ${i + 1} refused with ${gate.status}`);
      expect(gate.headers["ratelimit-limit"]).toBe("20");
    }
    const refused = await apiGate(req(key), "readwrite", { bucket: "api_destructive" });
    if (!(refused instanceof Response)) throw new Error("expected the 21st call to be refused");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBeTruthy();
    // the plain api bucket is untouched by destructive consumption
    const gate = await apiGate(req(key), "read");
    if (gate instanceof Response) throw new Error("expected the api bucket to still admit");
    expect(gate.headers["ratelimit-limit"]).toBe("120");
  });
});
