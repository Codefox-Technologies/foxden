import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { RECORD_HINT } from "@codefox/shared/mcp/contract.ts";
import { checkContractFile } from "@codefox/shared/mcp/contract-file.ts";
import type { ApiKeyRow } from "@/lib/api/keys";

// tools.ts pulls in the document service, which pulls in the db client, which
// parses the full env schema at import time. The definitions we assert on need
// none of that — stub the client rather than demand a Postgres URL to read a
// handful of object literals.
vi.mock("@/lib/db/client", () => ({ db: {}, sql: {} }));

const { corsacToolset } = await import("./tools");
const { handleMcpMessage } = await import("./server");

const key: ApiKeyRow = {
  id: "key_contract",
  label: "contract",
  digestSha256: "0".repeat(64),
  createdBy: "usr_contract",
  scope: "full",
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
};

/**
 * The annotation contract, kept separate from tools.int.test.ts because it
 * needs no database — it reads the definitions, not the handlers.
 *
 * Behavioural hints are advisory in the protocol, but a client uses them to
 * decide what to confirm with the user before calling, and the spec's defaults
 * punish omission: destructiveHint and openWorldHint both default to TRUE, so
 * an unannotated read is advertised as a destructive world-touching call. This
 * test is what stops the next tool from shipping that way.
 */
describe("annotation contract", () => {
  it.each(corsacToolset.map((t) => [t.def.name, t.def] as const))(
    "%s declares a title and explicit hints",
    (_name, def) => {
      expect(def.title?.trim()).toBeTruthy();
      expect(typeof def.annotations?.readOnlyHint).toBe("boolean");
      expect(typeof def.annotations?.openWorldHint).toBe("boolean");
      // A writer must say whether it destroys anything, and whether a repeat
      // is safe (a client decides from idempotentHint whether it may retry);
      // a reader cannot destroy anything.
      if (def.annotations?.readOnlyHint === false) {
        expect(typeof def.annotations?.destructiveHint).toBe("boolean");
        expect(typeof def.annotations?.idempotentHint).toBe("boolean");
      } else {
        expect(def.annotations?.destructiveHint).toBeUndefined();
      }
    },
  );
});

/**
 * The confirmation contract (@codefox/shared mcp/server): a destructive tool
 * names the argument the caller must repeat, and advertises `confirm` in its
 * schema so a client knows to send it. A non-destructive tool declaring one
 * would be silently ignored by the core, so that is refused too.
 */
describe("confirmation contract", () => {
  it.each(corsacToolset.map((t) => [t.def.name, t.def] as const))("%s", (_name, def) => {
    const schema = def.inputSchema as { properties?: Record<string, { description?: string }>; required?: string[] };
    if (def.annotations?.destructiveHint !== true) {
      expect(def.confirm).toBeUndefined();
      return;
    }
    expect(def.confirm).toBeDefined();
    const arg = def.confirm!.arg;
    expect(schema.properties?.[arg]).toBeDefined();
    expect(schema.required).toEqual(expect.arrayContaining([arg, "confirm"]));
    expect(schema.properties?.confirm?.description).toBe(
      `Repeat the ${arg} value to confirm this irreversible action.`,
    );
  });

  it.each(
    corsacToolset.filter((t) => t.def.confirm).map((t) => [t.def.name, t.def.confirm!.arg] as const),
  )("%s answers confirmation_required through the real dispatch, before any handler runs", async (name, arg) => {
    const audit = vi.fn();
    const checkRefusal = vi.fn(async () => null);
    const res = await handleMcpMessage(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { [arg]: "id_1", confirm: "id_2" } } },
      key,
      corsacToolset,
      { audit, checkRefusal },
    );
    expect(res?.result).toEqual({
      content: [{ type: "text", text: 'Confirmation required: call again with confirm set to "id_1".' }],
      isError: true,
    });
    // The db is a stub `{}`: a handler reaching it would have thrown instead.
    expect(checkRefusal).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", errorCode: "confirmation_required" }));
  });

  it("the lifecycle tools are all present", () => {
    const names = corsacToolset.map((t) => t.def.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "delete_document",
        "delete_template",
        "revoke_template_direct_link",
        "remove_recipient",
        "remove_field",
        "revoke_document_link",
        "revoke_invite",
        "set_user_active",
        "revoke_api_key",
        "set_webhook_enabled",
        "delete_webhook",
      ]),
    );
    // The template-authoring half (§8): author, inspect, and reshape
    // templates without leaving MCP.
    expect(names).toEqual(
      expect.arrayContaining([
        "create_template",
        "save_as_template",
        "get_template",
        "set_template_role",
      ]),
    );
    // The reads that give the admin tools their ids.
    expect(names).toEqual(
      expect.arrayContaining(["list_users", "list_invites", "list_api_keys", "list_webhooks"]),
    );
    // Round 2: correct in place, read the evidence, hand out links, configure
    // the send, adjust and detect fields.
    expect(names).toEqual(
      expect.arrayContaining([
        "update_recipient",
        "get_audit_log",
        "create_document_link",
        "create_template_direct_link",
        "update_send_settings",
        "update_field",
        "detect_fields",
      ]),
    );
    expect(names).toContain("download_document");
    // Library phase 4: who a Vulpes room's signed documents go to.
    expect(names).toContain("set_library_room_delivery");
    // The suite's document home: what Corsac files in Vulpes Library.
    expect(names).toContain("set_library_filing");
    // Parity: every remaining screen of the workspace, as a tool (mcp-parity.json names which).
    expect(names).toEqual(
      expect.arrayContaining([
        "archive_document",
        "restore_document",
        "list_archived",
        "set_document_visibility",
        "share_document",
        "unshare_document",
        "list_contacts",
        "forget_contact",
        "redetect_fields",
        "suggest_invite",
        "preview_bulk_send",
        "get_bulk_batch",
        "update_template",
        "verify_pdf",
        "invite_user",
        "set_user_role",
        "create_webhook",
        "get_webhook",
        "list_jobs",
        "retry_job",
        "get_settings",
        "get_sharing_settings",
        "update_settings",
        "get_company_settings",
        "update_branding",
        "get_update_status",
        "apply_update",
        "list_notifications",
        "mark_notifications_read",
        "clear_notifications",
        "get_notification_preferences",
        "update_notification_preferences",
        "get_me",
        "report_bug",
      ]),
    );
    expect(names).toHaveLength(76);
  });
});

// What a connected client may have cached from tools/list: every tool name and
// the parameters it may send. Rules and re-recording: packages/shared/src/mcp/contract.ts.
/**
 * The agent-experience rules a definition can be checked for without a
 * database (round 2): a description short enough to be read, starting with
 * what the tool does, and every id parameter naming the tool that returns it.
 */
describe("agent-facing descriptions", () => {
  it.each(corsacToolset.map((t) => [t.def.name, t.def] as const))("%s", (_name, def) => {
    expect(def.description.length).toBeLessThanOrEqual(600);
    expect(def.description).toMatch(/^[A-Z][a-z-]+ /); // verb-first
    const props = (def.inputSchema as { properties?: Record<string, { description?: string }> }).properties ?? {};
    for (const [param, p] of Object.entries(props)) {
      if (!/_id$/.test(param)) continue;
      // "from list_templates", "from get_document", … — a tool name, so the
      // agent knows where the id comes from instead of guessing one.
      expect(p.description, `${param} should name the tool that returns it`).toMatch(
        /\b(search|get|list|create|add|place|pending|detect)_[a-z_]+/,
      );
    }
  });
});

describe("MCP tool contract", () => {
  it("ships nothing an already-connected client would trip over", () => {
    const file = fileURLToPath(new URL("./mcp-contract.json", import.meta.url));
    const check = checkContractFile(file, corsacToolset.map((t) => t.def), process.env.UPDATE_MCP_CONTRACT === "1");
    expect(check.breaks).toEqual([]);
    expect(check.gaps, RECORD_HINT).toEqual([]);
  });
});
