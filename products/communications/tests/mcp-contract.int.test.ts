import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { checkContractFile } from "@codefox/shared/mcp/contract-file.ts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as mcpRoute } from "@/app/api/mcp/route";
import { provisionUser } from "@/lib/auth/service";
import { createDatabase, type Database } from "@/lib/db/client";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";
import { gatewayToken } from "./helpers/gateway";

vi.mock("@/lib/mcp/suite-auth", async (importOriginal) => (await import("./helpers/gateway")).withTestGateway(await importOriginal()));

/**
 * What a connected client may have cached from `tools/list`: every tool name and the parameters it may send.
 *
 * Culpeo is on the `foxden` gateway, and the gateway's own contract test
 * (`products/admin/apps/auth/src/suite-mcp/names.test.ts`) builds its full name set from the committed
 * `mcp-contract.json` of every product it fronts — so this file is not only Culpeo's own guard against breaking a
 * live client, it is what tells Admin which names exist to prefix.
 *
 * Listed over the real transport rather than from the registry, with **both connectors enabled**, because that is
 * the whole surface the gateway sees and because the parameters are the SDK's own rendering of each zod schema,
 * not a second description of it. Re-record with `UPDATE_MCP_CONTRACT=1`; it writes only when nothing breaks, so
 * re-recording cannot launder a removal into the file.
 */

const BASE_URL = "https://communications.example.test";
const RECORD_HINT = "run with UPDATE_MCP_CONTRACT=1 to re-record lib/mcp/mcp-contract.json";

let db: Database;
let close: () => Promise<void>;

beforeAll(async () => {
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.BASE_URL = BASE_URL;
  process.env.ORG_NAME = "Example team";
  // The gateway lists every tool the product has, so the contract is recorded with both connectors on.
  process.env.COMMUNICATIONS_CONNECTORS = "slack,whatsapp";
  await prepareTestDatabase();
  const connection = createDatabase(TEST_DATABASE_URL);
  db = connection.db;
  close = connection.close;
  await resetTestDatabase();
});

afterAll(async () => {
  delete process.env.COMMUNICATIONS_CONNECTORS;
  await close();
});

async function listed(): Promise<{ name: string; inputSchema?: Record<string, unknown> }[]> {
  const admin = await provisionUser(db, {
    email: `contract-${randomUUID()}@example.test`, name: "Ada Admin", password: "a-long-test-password", role: "admin",
  });
  const key = gatewayToken(admin.id);
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE_URL}/api/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
    fetch: async (input, init) => {
      const source = input instanceof Request ? input : new Request(input, init);
      const headers = new Headers(source.headers);
      if (init?.headers) new Headers(init.headers).forEach((value, header) => headers.set(header, value));
      return mcpRoute(new Request(`${BASE_URL}/api/mcp`, {
        method: source.method, headers, body: source.body, duplex: "half",
      } as RequestInit & { duplex: "half" }));
    },
  });
  const client = new Client({ name: "communications-contract-test", version: "1.0.0" });
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    return tools.tools.map((tool) => ({ name: tool.name, inputSchema: tool.inputSchema as Record<string, unknown> }));
  } finally {
    await client.close();
  }
}

describe("MCP tool contract", () => {
  it("ships nothing an already-connected client would trip over", async () => {
    const file = fileURLToPath(new URL("../lib/mcp/mcp-contract.json", import.meta.url));
    const check = checkContractFile(file, await listed(), process.env.UPDATE_MCP_CONTRACT === "1");
    expect(check.breaks).toEqual([]);
    expect(check.gaps, RECORD_HINT).toEqual([]);
  });

  it("every name survives the gateway's `<prefix>_<tool>` rule, so nothing is dropped from its listing", async () => {
    // The rule is Admin's (`suite-mcp/names.ts`), and a name it cannot carry is left out of the gateway's
    // listing rather than shortened. This asserts it here, in Culpeo's own PR, where a new tool is added.
    const tooLong = (await listed()).map((tool) => `culpeo_${tool.name}`).filter((name) => !/^[a-zA-Z0-9_-]{1,64}$/.test(name));
    expect(tooLong).toEqual([]);
  });
});
