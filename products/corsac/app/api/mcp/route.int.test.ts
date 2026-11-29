import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createApiKey } from "@/lib/api/keys";
import { db } from "@/lib/db/client";
import { apiKeys, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { POST } from "./route";

/**
 * /api/mcp is the codefox gateway's backend only: a live `csk_` REST key opens
 * nothing here, whichever header carries it, and a refusal is a bare `Bearer` challenge with no
 * discovery pointer. Runs against a scratch database.
 */

let userId: string;
let key: string;

beforeAll(async () => {
  userId = newId("usr");
  await db.insert(users).values({
    id: userId,
    email: `mcp-headers-${userId}@test.local`,
    name: "MCP Headers",
    passwordHash: "x",
  });
  ({ key } = await createApiKey(db, { label: "mcp", createdBy: userId }));
});

afterAll(async () => {
  await db.delete(apiKeys).where(eq(apiKeys.createdBy, userId));
  await db.delete(users).where(eq(users.id, userId));
});

const ping = (headers: Record<string, string>) =>
  POST(
    new Request("https://sign.example.com/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    }),
  );

describe("POST /api/mcp refuses a REST key", () => {
  it("in Authorization: Bearer, x-api-key and x-auth-token alike", async () => {
    const variants: Record<string, string>[] = [{ authorization: `Bearer ${key}` }, { "x-api-key": key }, { "x-auth-token": key }];
    for (const headers of variants) {
      const res = await ping(headers);
      expect(res.status).toBe(401);
      expect(res.headers.get("WWW-Authenticate")).toBe("Bearer");
    }
  });

  it("no credential at all is the 401 challenge", async () => {
    expect((await ping({})).status).toBe(401);
  });
});
