import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { buildServer, type CrmReadLayer, type CrmWriteLayer } from "./server";

/**
 * The tools the parity map added (`bindings/surfaces.ts`): each forwards what it was given to its layer,
 * a manager's are a manager's only, a file comes back attached, a destructive one asks for confirm, and none hands
 * back a credential. The bindings themselves call the same module functions as the screens (their tests are those
 * modules'); this file holds the MCP half.
 */

const calls: Array<{ layer: string; method: string; args: unknown }> = [];

/** A layer whose every method records its call and answers `answer`. */
function layer<T>(name: string, answer: unknown = { ok: true }): T {
  return new Proxy(
    {},
    {
      get: (_t, method) => async (args: unknown) => {
        calls.push({ layer: name, method: String(method), args });
        return typeof answer === "function" ? (answer as (m: string) => unknown)(String(method)) : answer;
      },
    },
  ) as T;
}

const csv = new TextEncoder().encode("Name,Email\nAda,ada@example.test\n");
const write = {
  acquisition: layer("acquisition"),
  people: layer("people"),
  account: layer("account"),
  files: layer("files", { bytes: csv, fileName: "leads-2026-11-25.csv", contentType: "text/csv; charset=utf-8" }),
  mailbox: layer("mailbox"),
  copilot: layer("copilot"),
  recordExtras: layer("recordExtras"),
} as unknown as CrmWriteLayer;
const read = new Proxy({}, { get: () => async () => ({}) }) as CrmReadLayer;

async function connect(role: "admin" | "member", modules?: readonly string[]) {
  const server = buildServer(read, write, { userId: `usr_${role}`, role }, undefined, modules);
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return client;
}

const MANAGERS_ONLY = [
  "assign_campaign_prospect",
  "save_campaign",
  "invite_member",
  "set_user_role",
  "set_user_sees_team",
  "get_update_status",
  "apply_update",
  "list_webhook_deliveries",
  "retract_synced_emails",
];

describe("the parity map's tools", () => {
  it("offers a manager's tools to a manager only, and the rest to everyone", async () => {
    const member = (await (await connect("member")).listTools()).tools.map((t) => t.name);
    const manager = (await (await connect("admin")).listTools()).tools.map((t) => t.name);
    for (const name of MANAGERS_ONLY) {
      expect(member, name).not.toContain(name);
      expect(manager, name).toContain(name);
    }
    for (const name of ["list_campaign_prospects", "get_my_account", "export_records", "list_mailbox_messages", "ask_copilot", "update_deal_winback"]) {
      expect(member, name).toContain(name);
    }
  });

  it("forwards each call's arguments to its layer untouched", async () => {
    const client = await connect("admin");
    calls.length = 0;
    await client.callTool({ name: "accept_campaign_prospect", arguments: { prospectId: "acp_1", ownerId: "usr_2" } });
    await client.callTool({ name: "set_user_role", arguments: { userId: "usr_2", role: "member" } });
    await client.callTool({ name: "set_notification_preferences", arguments: { choices: { task_due: "off" }, inbox: { task_due: true } } });
    await client.callTool({ name: "log_mailbox_message", arguments: { provider: "microsoft", leadId: "lead_1", messageId: "m1" } });
    await client.callTool({ name: "update_deal_winback", arguments: { dealId: "dl_1", competitor: null, suggestedWinbackDate: "2027-01-15" } });
    expect(calls).toEqual([
      { layer: "acquisition", method: "acceptCampaignProspect", args: { prospectId: "acp_1", ownerId: "usr_2" } },
      { layer: "people", method: "setUserRole", args: { userId: "usr_2", role: "member" } },
      { layer: "account", method: "setNotificationPreferences", args: { choices: { task_due: "off" }, inbox: { task_due: true } } },
      { layer: "mailbox", method: "logMailboxMessage", args: { provider: "microsoft", leadId: "lead_1", messageId: "m1" } },
      { layer: "recordExtras", method: "updateDealWinback", args: { dealId: "dl_1", competitor: null, suggestedWinbackDate: "2027-01-15" } },
    ]);
  });

  it("returns an export as an attached CSV file", async () => {
    const client = await connect("member");
    calls.length = 0;
    const result = (await client.callTool({ name: "export_records", arguments: { object: "leads", filters: { status: "new" } } })) as {
      content: Array<{ type: string; resource?: { mimeType?: string; blob?: string } }>;
    };
    expect(calls).toEqual([{ layer: "files", method: "exportRecords", args: { object: "leads", filters: { status: "new" } } }]);
    const attached = result.content.find((c) => c.type === "resource");
    expect(attached?.resource?.mimeType).toBe("text/csv; charset=utf-8");
    expect(Buffer.from(attached?.resource?.blob ?? "", "base64").toString()).toContain("ada@example.test");
  });

  it("asks for confirm before a destructive one runs", async () => {
    const client = await connect("admin");
    calls.length = 0;
    const refused = (await client.callTool({ name: "retract_synced_emails", arguments: { ledgerIds: ["gsi_2", "gsi_1"] } })) as {
      isError?: boolean;
      content: Array<{ text?: string }>;
    };
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toContain('"gsi_1,gsi_2"');
    expect(calls).toEqual([]);
    await client.callTool({ name: "retract_synced_emails", arguments: { ledgerIds: ["gsi_2", "gsi_1"], confirm: "gsi_1,gsi_2" } });
    await client.callTool({ name: "clear_my_notifications", arguments: { confirm: "clear_my_notifications" } });
    expect(calls.map((c) => c.method)).toEqual(["retractSyncedEmails", "clearMyNotifications"]);
  });

  it("goes with its module: the prospects with acquisition, the panel with copilot, the portal with partners", async () => {
    const names = (await (await connect("admin", [])).listTools()).tools.map((t) => t.name);
    for (const gone of ["list_campaign_prospects", "save_campaign", "ask_copilot", "invite_partner_to_portal", "upload_partner_agreement"]) {
      expect(names, gone).not.toContain(gone);
    }
    expect(names).toContain("export_records");
  });

  it("takes and returns no credential", async () => {
    const { tools } = await (await connect("admin")).listTools();
    const added = tools.filter((t) =>
      ["invite_member", "invite_partner_to_portal", "list_webhook_deliveries", "get_my_account"].includes(t.name),
    );
    for (const tool of added) {
      const params = Object.keys(tool.inputSchema.properties ?? {});
      expect(params.filter((p) => /password|secret|token|key$/i.test(p)), tool.name).toEqual([]);
    }
    // The two that would otherwise hand over a one-time link say so, and say where a person gets it.
    expect(tools.find((t) => t.name === "invite_member")?.description).toContain("never returned here");
    expect(tools.find((t) => t.name === "invite_partner_to_portal")?.description).toContain("never returned here");
  });
});
