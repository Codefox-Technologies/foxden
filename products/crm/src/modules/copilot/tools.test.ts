import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

process.env.DATABASE_URL ??= "postgres://u:p@127.0.0.1:9/db";
process.env.APP_SECRET ??= "test-secret-0123456789abcdef0123456789abcdef";

/** The real tool list for a role, over fakes: registration is all this reads. */
async function listed(role: string) {
  const { buildServer } = await import("@/mcp/server");
  const fake = new Proxy({}, { get: () => async () => null }) as never;
  const server = buildServer(fake, fake, { userId: "usr_1", role });
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return (await client.listTools()).tools;
}

describe("the copilot's tools", () => {
  it("offers every read but the excluded ones, and only the everyday writes", { timeout: 60_000 }, async () => {
    const { COPILOT_WRITES, EXCLUDED_READS, copilotCatalogue } = await import("./tools");
    const all = await listed("admin");
    const tools = copilotCatalogue(all);
    const names = new Set(tools.map((t) => t.name));

    const reads = all.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name);
    expect(reads.filter((n) => !names.has(n)).toSorted()).toEqual([...EXCLUDED_READS].toSorted());
    // No destructive tool, whatever it is called.
    for (const t of all.filter((t) => t.annotations?.destructiveHint === true)) expect(names.has(t.name), t.name).toBe(false);
    // Every write offered is on the list and marked as one.
    const writes = tools.filter((t) => t.write).map((t) => t.name);
    expect(writes.toSorted()).toEqual(COPILOT_WRITES.filter((n) => all.some((t) => t.name === n)).toSorted());
    // The outbound agents' three: their two reads run, their feedback is proposed.
    expect(tools.filter((t) => ["agent_reads", "outbound_agent_posts", "send_agent_feedback"].includes(t.name))).toEqual([
      expect.objectContaining({ name: "outbound_agent_posts", write: false }),
      expect.objectContaining({ name: "agent_reads", write: false }),
      expect.objectContaining({ name: "send_agent_feedback", write: true }),
    ]);
    expect(writes).toEqual(expect.arrayContaining(["add_note", "create_task", "update_lead", "move_deal_stage"]));
    for (const forbidden of ["set_setting", "merge_companies", "delete_lead", "disqualify_lead", "send_deal_paper", "create_automation"]) {
      expect(names.has(forbidden), forbidden).toBe(false);
    }
  });

  it("never offers a member an managers only tool", { timeout: 60_000 }, async () => {
    const { copilotCatalogue } = await import("./tools");
    const admin = new Set(copilotCatalogue(await listed("admin")).map((t) => t.name));
    const member = new Set(copilotCatalogue(await listed("member")).map((t) => t.name));
    expect(admin.has("list_automations")).toBe(true);
    expect(member.has("list_automations")).toBe(false);
    expect([...member].every((n) => admin.has(n))).toBe(true);
  });
});
