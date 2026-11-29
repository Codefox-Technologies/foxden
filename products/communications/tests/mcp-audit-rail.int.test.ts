import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as mcpRoute } from "@/app/api/mcp/route";
import { provisionUser } from "@/lib/auth/service";
import { createDatabase, type Database } from "@/lib/db/client";
import { mcpCallOut, mcpDisabledKeys, mcpDisabledTools } from "@/lib/db/schema";
import { SUITE_GATEWAY_KEY_ID } from "@/lib/mcp/suite-auth";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";
import { gatewayToken } from "./helpers/gateway";

vi.mock("@/lib/mcp/suite-auth", async (importOriginal) => (await import("./helpers/gateway")).withTestGateway(await importOriginal()));

/**
 * Culpeo on the fleet's MCP audit rail (`lib/mcp/directives.ts`, migration 0031).
 *
 * What Codefox Admin's console promises an operator is that every MCP call on every product is on its record, and
 * that "disable this key" or "disable this tool" stops it. Before this, Culpeo's server ran on the MCP SDK with no
 * rail at all: a key an administrator disabled in the console kept working here. These name that attack. Every
 * call now arrives through the `foxden` gateway, so the key on the record is the gateway's one keyRef.
 */

const BASE_URL = "https://communications.example.test";

let db: Database;
let close: () => Promise<void>;

beforeAll(async () => {
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.BASE_URL = BASE_URL;
  process.env.ORG_NAME = "Test team";
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
});
beforeEach(async () => resetTestDatabase());
afterAll(async () => close?.());

type ToolAnswer = { isError?: boolean; content: { text: string }[] };

async function call(key: string, name: string, args: Record<string, unknown> = {}): Promise<ToolAnswer> {
  const response = await mcpRoute(new Request(`${BASE_URL}/api/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }));
  expect(response.status).toBe(200);
  return ((await response.json()) as { result: ToolAnswer }).result;
}

/** The outbox insert is fire-and-forget after the answer, so wait for the row rather than racing it. */
async function outboxRows(keyRef: string, want: number) {
  for (let i = 0; i < 50; i++) {
    const rows = await db.select().from(mcpCallOut).where(sql`${mcpCallOut.payload} ->> 'keyRef' = ${keyRef}`);
    if (rows.length >= want) return rows.map((r) => r.payload as Record<string, unknown>);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`expected ${want} outbox rows for ${keyRef}`);
}

async function admin() {
  const user = await provisionUser(db, { email: "admin@example.test", name: "Ada Admin", password: "a-long-test-password", role: "admin" });
  return { user, key: gatewayToken(user.id), keyId: SUITE_GATEWAY_KEY_ID };
}

describe("the MCP audit rail", () => {
  it("records each call under its key and its person", async () => {
    const a = await admin();
    expect((await call(a.key, "get_workspace")).isError).not.toBe(true);
    const [row] = await outboxRows(a.keyId, 1);
    expect(row).toMatchObject({ app: "communications", keyRef: a.keyId, identityRef: a.user.id, tool: "get_workspace", status: "succeeded" });
    // A measurement, never content: the event carries sizes, not the answer.
    expect(JSON.stringify(row)).not.toContain("Ada Admin");
  });

  it("refuses a key Admin's console disabled, and records the refusal", async () => {
    const a = await admin();
    await db.insert(mcpDisabledKeys).values({ keyRef: a.keyId, reason: "test", appliedAt: new Date() });
    const answer = await call(a.key, "get_workspace");
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain("refused");
    const [row] = await outboxRows(a.keyId, 1);
    expect(row).toMatchObject({ tool: "get_workspace", status: "refused" });
  });

  it("refuses a tool Admin's console disabled, for every key", async () => {
    const a = await admin();
    await db.insert(mcpDisabledTools).values({ tool: "list_conversations", reason: "test", appliedAt: new Date() });
    expect((await call(a.key, "list_conversations")).isError).toBe(true);
    expect((await call(a.key, "get_workspace")).isError).not.toBe(true);
    await db.delete(mcpDisabledTools).where(eq(mcpDisabledTools.tool, "list_conversations"));
    expect((await call(a.key, "list_conversations")).isError).not.toBe(true);
  });
});
