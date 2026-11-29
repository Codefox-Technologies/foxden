import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RECORD_HINT } from "@codefox/shared/mcp/contract.ts";
import { checkContractFile } from "@codefox/shared/mcp/contract-file.ts";
import type { McpCaller } from "@/modules/mcp-keys/service";

/**
 * The channel's own rules, tested at the tool boundary: privilege elevation is
 * refused, and arguments the products' contracts would reject never reach a
 * service.
 *
 * The services themselves are mocked — they carry the invariants and have their
 * own tests. What must be proved here is that this layer *reaches* them with
 * parsed input, and refuses before reaching them when it should.
 */

vi.mock("server-only", () => ({}));
vi.mock("@/db/client", () => ({ db: {} }));

// The playground's demo door: on, naming the one demo person, unless a test turns it off.
const demo = vi.hoisted(() => ({ door: "demo@example.com" as string | undefined }));
vi.mock("@/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/env")>()),
  env: () => ({ ADMIN_DEMO_SIGNIN_EMAIL: demo.door, ADMIN_PLAYGROUND: "on" }),
}));
const createOrg = vi.fn();
const updateOrg = vi.fn();
vi.mock("@/modules/orgs/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/orgs/service")>();
  return {
    ...actual,
    createOrg: (...args: unknown[]) => createOrg(...args),
    updateOrg: (...args: unknown[]) => updateOrg(...args),
  };
});

const setAppRole = vi.fn();
const revokeApp = vi.fn();
const createInvitation = vi.fn();
vi.mock("@/modules/grants/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/grants/service")>();
  return {
    ...actual,
    setAppRole: (...args: unknown[]) => setAppRole(...args),
    revokeApp: (...args: unknown[]) => revokeApp(...args),
  };
});
const setIdentityStatus = vi.fn();
const listIdentities = vi.fn();
const revokeMcpKey = vi.fn();
const revokeInstallCode = vi.fn();
const writeAudit = vi.fn();
vi.mock("@/modules/identities/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/identities/service")>();
  return {
    ...actual,
    setIdentityStatus: (...args: unknown[]) => setIdentityStatus(...args),
    listIdentities: (...args: unknown[]) => listIdentities(...args),
  };
});
const listMcpKeys = vi.fn();
const listAllMcpKeys = vi.fn();
vi.mock("@/modules/mcp-keys/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/mcp-keys/service")>();
  return {
    ...actual,
    revokeMcpKey: (...args: unknown[]) => revokeMcpKey(...args),
    listMcpKeys: (...args: unknown[]) => listMcpKeys(...args),
    listAllMcpKeys: (...args: unknown[]) => listAllMcpKeys(...args),
  };
});
vi.mock("@/modules/cli-artifacts/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/cli-artifacts/service")>();
  return { ...actual, revokeInstallCode: (...args: unknown[]) => revokeInstallCode(...args) };
});
vi.mock("@/modules/audit/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/audit/service")>();
  return { ...actual, writeAudit: (...args: unknown[]) => writeAudit(...args) };
});
vi.mock("@/modules/invitations/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/invitations/service")>();
  return { ...actual, createInvitation: (...args: unknown[]) => createInvitation(...args) };
});

const inviteIntoProduct = vi.fn();
vi.mock("@/modules/provision/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/provision/service")>();
  return { ...actual, inviteIntoProduct: (...args: unknown[]) => inviteIntoProduct(...args) };
});

const roleScope = vi.fn();
vi.mock("@/modules/mirror/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/mirror/service")>();
  return { ...actual, roleScope: (...args: unknown[]) => roleScope(...args) };
});
const SEEDS = { follows: false, text: "seeds only" };
const FOLLOWS = { follows: true, text: "Fennec follows this role: a change here applies within a few minutes, or at once when they next sign in." };

const { adminToolset, ELEVATION_REFUSAL } = await import("./tools");
const { IdentityRefused } = await import("@/modules/identities/service");
const { handleMcpMessage } = await import("./protocol");
const { DEMO_KEEPS_OFF } = await import("@/modules/signin/demo-door");

const owner: McpCaller = {
  keyId: "mck_1",
  identityId: "idn_owner",
  email: "ty@codefox.ai",
  orgId: "org_codefox",
  role: "owner",
};

const member: McpCaller = { ...owner, keyId: "mck_2", identityId: "idn_member", role: "member" };

const call = (name: string, args: Record<string, unknown>, as: McpCaller = owner) =>
  handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, as, adminToolset);

const textOf = (res: Awaited<ReturnType<typeof call>>) => JSON.stringify(res?.result);

beforeEach(() => {
  demo.door = "demo@example.com";
  createOrg.mockReset().mockResolvedValue({ id: "org_acme" });
  updateOrg.mockReset().mockResolvedValue({ id: "org_codefox" });
  setAppRole.mockReset().mockResolvedValue({ outcome: "granted", previousRole: null });
  roleScope.mockReset().mockResolvedValue(SEEDS);
  inviteIntoProduct.mockReset().mockResolvedValue({ app: "fennec", status: "invited" });
  revokeApp.mockReset().mockResolvedValue(undefined);
  setIdentityStatus.mockReset().mockResolvedValue({ revokedApps: ["fennec"] });
  listIdentities.mockReset().mockResolvedValue([]);
  revokeMcpKey.mockReset().mockResolvedValue(true);
  listMcpKeys.mockReset().mockResolvedValue([{ id: "mck_2", label: "mine" }]);
  listAllMcpKeys.mockReset().mockResolvedValue([{ id: "mck_1", label: "a" }, { id: "mck_2", label: "b" }]);
  revokeInstallCode.mockReset().mockResolvedValue(true);
  writeAudit.mockReset().mockResolvedValue(undefined);
  createInvitation
    .mockReset()
    .mockResolvedValue({ id: "inv_1", email: "a@b.c", orgId: "org_codefox", expiresAt: new Date(), url: "https://x/invite/t", replaced: [] });
});

describe("list_people", () => {
  // foxden_search sends { query, limit } here: a read, so any management holder reaches it, owner or not.
  it("passes a free-text query to the service, trimmed, for an owner and a member alike", async () => {
    for (const as of [owner, member]) {
      listIdentities.mockClear();
      const res = await call("list_people", { query: "  okafor ", limit: 5 }, as);
      expect((res?.result as { isError?: boolean }).isError).not.toBe(true);
      expect(listIdentities).toHaveBeenCalledWith({}, { orgId: undefined, email: undefined, query: "okafor", limit: 5 });
    }
  });

  it("drops a blank query and refuses one that is not text", async () => {
    await call("list_people", { query: "   " });
    expect(listIdentities).toHaveBeenLastCalledWith({}, expect.objectContaining({ query: undefined }));
    listIdentities.mockClear();
    const res = await call("list_people", { query: 7 });
    expect(textOf(res)).toContain("query must be a string.");
    expect(listIdentities).not.toHaveBeenCalled();
  });
});

describe("service refusals are answers, not crashes", () => {
  it("returns a refusal's code and message as an isError result", async () => {
    setAppRole.mockRejectedValueOnce(
      new (await import("@/modules/grants/service")).GrantRefused(
        "app_not_grantable_to_org",
        "fennec can only be granted to the home organization.",
      ),
    );
    const res = await call("grant_app", { identityId: "idn_x", app: "fennec", role: "member" });
    const result = res?.result as { isError?: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe(
      "app_not_grantable_to_org: fennec can only be granted to the home organization.",
    );
  });

  it("returns a bad argument as a readable refusal", async () => {
    const res = await call("grant_app", { identityId: "idn_x", app: "not-an-app", role: "member" });
    const result = res?.result as { isError?: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/^app must be one of /);
  });

  it("still throws what it does not recognise", async () => {
    setAppRole.mockRejectedValueOnce(new Error("connection terminated"));
    const res = await call("grant_app", { identityId: "idn_x", app: "fennec", role: "member" });
    const result = res?.result as { isError?: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/failed/);
    expect(result.content[0]?.text).not.toMatch(/^app_not/);
  });
});

describe("list_mcp_keys", () => {
  it("shows a member only their own keys, and flags the calling one", async () => {
    const res = await call("list_mcp_keys", {}, member);
    expect(listMcpKeys).toHaveBeenCalledWith(expect.anything(), "idn_member");
    expect(listAllMcpKeys).not.toHaveBeenCalled();
    const rows = JSON.parse((res?.result as { content: Array<{ text: string }> }).content[0]!.text);
    expect(rows).toEqual([{ id: "mck_2", label: "mine", thisConnection: true }]);
  });

  it("shows an owner every live key", async () => {
    const res = await call("list_mcp_keys", {}, owner);
    expect(listAllMcpKeys).toHaveBeenCalled();
    const rows = JSON.parse((res?.result as { content: Array<{ text: string }> }).content[0]!.text);
    expect(rows.map((r: { id: string }) => r.id)).toEqual(["mck_1", "mck_2"]);
  });
});

describe("the elevation guard", () => {
  it("refuses to grant management, the one power that perpetuates itself", async () => {
    const res = await call("grant_app", {
      identityId: "idn_x",
      app: "management",
      role: "owner",
    });

    expect(setAppRole).not.toHaveBeenCalled();
    expect(res?.result).toMatchObject({ isError: true });
    expect(textOf(res)).toContain("management grants cannot be changed over MCP");
    expect(ELEVATION_REFUSAL).toContain("Access page");
  });

  it("refuses to revoke management too — an administrator is not removed from a chat window", async () => {
    const res = await call("revoke_app", { identityId: "idn_x", app: "management", confirm: "idn_x" });
    expect(revokeApp).not.toHaveBeenCalled();
    expect(res?.result).toMatchObject({ isError: true });
  });

  it("refuses an invitation that pre-grants management", async () => {
    const res = await call("invite_person", {
      email: "new@codefox.ai",
      orgId: "org_codefox",
      apps: [{ app: "management", role: "owner" }],
    });

    expect(createInvitation).not.toHaveBeenCalled();
    expect(textOf(res)).toContain("management grants cannot be changed over MCP");
  });

  it("still grants the ordinary products", async () => {
    const res = await call("grant_app", { identityId: "idn_x", app: "fennec", role: "member" });
    expect(setAppRole).toHaveBeenCalledWith({}, expect.objectContaining({ app: "fennec", role: "member" }));
    expect((res?.result as { isError?: boolean }).isError).toBeFalsy();
  });

  it("invites the person into the product after a new grant, and says what happened", async () => {
    const res = await call("grant_app", { identityId: "idn_x", app: "fennec", role: "member" });
    expect(inviteIntoProduct).toHaveBeenCalledWith({}, "idn_x", "fennec");
    expect(textOf(res)).toContain("the product sent them an invitation");
  });

  it("re-invites on a role change, so a pending invitation is replaced at the new role", async () => {
    // Before: the product kept the invitation at the old role, and someone who
    // had not signed in yet got that role on first sign-in.
    setAppRole.mockResolvedValue({ outcome: "role_changed", previousRole: "member" });
    const res = await call("grant_app", { identityId: "idn_x", app: "fennec", role: "admin" });
    expect(inviteIntoProduct).toHaveBeenCalledWith({}, "idn_x", "fennec");
    expect(textOf(res)).toContain("member → admin");
  });

  it("says a role change applies when the product follows this console's roles", async () => {
    setAppRole.mockResolvedValue({ outcome: "role_changed", previousRole: "member" });
    roleScope.mockResolvedValue(FOLLOWS);
    const res = await call("grant_app", { identityId: "idn_x", app: "fennec", role: "manager" });
    expect(roleScope).toHaveBeenCalledWith("fennec");
    expect(textOf(res)).toContain("fennec: member → manager. Fennec follows this role");
    expect(textOf(res)).not.toContain("does not change an existing member");
  });

  it("keeps the first-sign-in wording for a product that only seeds the role", async () => {
    setAppRole.mockResolvedValue({ outcome: "role_changed", previousRole: "member" });
    const res = await call("grant_app", { identityId: "idn_x", app: "fennec", role: "admin" });
    expect(textOf(res)).toContain("does not change an existing member");
  });

  it("grants fennec at each of its three roles", async () => {
    for (const role of ["admin", "manager", "member"]) {
      setAppRole.mockClear();
      const res = await call("grant_app", { identityId: "idn_x", app: "fennec", role });
      expect(setAppRole).toHaveBeenCalledWith({}, expect.objectContaining({ app: "fennec", role }));
      expect((res?.result as { isError?: boolean }).isError).toBeFalsy();
    }
  });

  it("does not invite when nothing changed", async () => {
    setAppRole.mockResolvedValue({ outcome: "unchanged", previousRole: "member" });
    await call("grant_app", { identityId: "idn_x", app: "fennec", role: "member" });
    expect(inviteIntoProduct).not.toHaveBeenCalled();
  });
});

describe("arguments are parsed, never cast", () => {
  it("refuses an app id the products' contract does not know, and says which are valid", async () => {
    const res = await call("grant_app", { identityId: "idn_x", app: "crm", role: "owner" });
    expect(setAppRole).not.toHaveBeenCalled();
    expect(textOf(res)).toContain("fennec");
  });

  it("refuses a revocation reason outside the shared enum", async () => {
    const res = await call("revoke_app", {
      identityId: "idn_x",
      app: "fennec",
      reason: "because I said so",
      confirm: "idn_x",
    });
    expect(revokeApp).not.toHaveBeenCalled();
    expect(res?.result).toMatchObject({ isError: true });
  });

  it("refuses a missing required argument instead of passing undefined to a service", async () => {
    const res = await call("grant_app", { app: "fennec", role: "member" });
    expect(setAppRole).not.toHaveBeenCalled();
    expect(textOf(res)).toContain("identityId");
  });
});

describe("attribution", () => {
  it("writes are attributed to the key's owner, never to a service account", async () => {
    await call("grant_app", { identityId: "idn_x", app: "recall", role: "member" });
    expect(setAppRole).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ actorIdentityId: "idn_owner" }),
    );
  });

  it("an invitation returns its URL, because this service sends no mail", async () => {
    const res = await call("invite_person", { email: "a@b.c", orgId: "org_codefox" });
    expect(textOf(res)).toContain("https://x/invite/t");
  });

  it("says when an invitation replaced an open one to the same address (FL-10)", async () => {
    createInvitation.mockResolvedValueOnce({
      id: "inv_2", email: "a@b.c", orgId: "org_codefox", expiresAt: new Date(), url: "https://x/invite/u",
      replaced: [{ id: "inv_1", createdAt: new Date() }],
    });
    const res = await call("invite_person", { email: "a@b.c", orgId: "org_codefox" });
    expect(textOf(res)).toContain("replaces the earlier open invitation");
  });
});

describe("the toolset's shape", () => {
  it("marks every state-changing tool as a write, so protocol.ts can gate them centrally", () => {
    const writes = adminToolset.filter((t) => t.write).map((t) => t.def.name);
    expect(writes).toEqual(
      expect.arrayContaining([
        "invite_person",
        "grant_app",
        "revoke_app",
        "set_person_status",
        "move_person_to_org",
        "revoke_invitation",
        "create_organization",
        "update_organization",
        "set_organization_status",
        "suspend_people",
        "revoke_mcp_key",
        "revoke_install_code",
        "create_event_subscription",
        "delete_event_subscription",
        "save_person_access",
        "owners_take_products",
        "resend_product_invitation",
        "create_agent",
        "delete_agent_oauth_client",
        "name_workspace",
        "save_company_brand",
        "set_sign_in_providers",
        "sync_directory",
        "disconnect_directory",
        "add_directory_rule",
        "delete_directory_rule",
        "remove_ai_vendor_key",
        "set_ai_routing",
        "reset_ai_routing",
        "set_ai_limits",
        "set_model_evaluated",
        "set_run_without_asking",
        "save_failure_note",
        "set_connection_paused",
        "set_person_assistant_paused",
        "set_tool_offline",
        "set_tool_daily_cap",
        "set_scheduled_call_status",
        "set_event_subscription_enabled",
        "update_product",
        "restart_product",
        "run_server_operation",
        "update_admin",
        "set_my_name",
        "set_my_photo",
        "mark_my_notifications_read",
        "clear_my_notifications",
        "set_my_notification_preferences",
        "report_bug",
      ]),
    );
    // A read tool that mutates would be invisible to the owner gate.
    expect(adminToolset.filter((t) => !t.write).map((t) => t.def.name)).toEqual([
      "list_people",
      "get_person",
      "list_grants",
      "list_invitations",
      "list_organizations",
      "get_organization",
      "list_mcp_keys",
      "list_install_codes",
      "list_event_subscriptions",
      "suite_overview",
      "suite_setup",
      "read_audit",
      "read_product_roles",
      "list_owners_behind",
      "get_company",
      "get_sign_in_settings",
      "list_directory",
      "preview_directory_sync",
      "get_ai_usage",
      "get_ai_limits_and_models",
      "list_ai_vendor_keys",
      "get_assistants_overview",
      "list_assistant_calls",
      "get_assistant_call",
      "list_assistant_failures",
      "list_assistant_controls",
      "list_scheduled_calls",
      "list_event_deliveries",
      "read_activity_log",
      "read_access_feed",
      "get_home",
      "list_products",
      "get_product_server_settings",
      "get_server_job",
      "list_installable_products",
      "check_domain",
      "get_backups",
      "get_server_connections",
      "get_system_health",
      "get_admin_updates",
      "get_my_profile",
      "get_my_access",
      "get_my_activity",
      "get_my_ai_usage",
      "list_my_connections",
      "list_my_notifications",
      "get_my_notification_preferences",
    ]);
  });

  it("every tool declares a description — it is the only thing the model reads", () => {
    for (const tool of adminToolset) {
      expect(tool.def.description.length).toBeGreaterThan(20);
    }
  });
});

/**
 * The annotation contract. The hints are derived by the read/write/
 * destructiveWrite constructors rather than written by hand, so what this
 * really guards is that every tool went through one of them — a raw object
 * literal slipped into the toolset would ship with no hints at all, and the
 * spec's defaults (destructiveHint and openWorldHint both TRUE) would advertise
 * a read as a destructive world-touching call.
 */
const OPEN_WORLD = [
  "grant_app",
  "create_event_subscription",
  "save_person_access",
  "owners_take_products",
  "resend_product_invitation",
  "sync_directory",
  "set_event_subscription_enabled",
  "run_server_operation",
  "report_bug",
];

describe("annotation contract", () => {
  it.each(adminToolset.map((t) => [t.def.name, t] as const))(
    "%s declares hints that agree with its write flag",
    (_name, tool) => {
      expect(tool.def.title?.trim()).toBeTruthy();
      expect(tool.def.annotations?.readOnlyHint).toBe(!tool.write);
      // grant_app reaches past this console (it pushes an invitation into the product), and
      // create_event_subscription points deliveries at a URL outside it. The rest of OPEN_WORLD do the same:
      // a product invitation, a directory asked, the server's control service, Pulse's intake.
      expect(tool.def.annotations?.openWorldHint).toBe(OPEN_WORLD.includes(tool.def.name));
      if (tool.write) {
        expect(typeof tool.def.annotations?.destructiveHint).toBe("boolean");
      } else {
        expect(tool.def.annotations?.destructiveHint).toBeUndefined();
      }
    },
  );

  it("marks exactly the take-away tools destructive", () => {
    const destructive = adminToolset
      .filter((t) => t.def.annotations?.destructiveHint)
      .map((t) => t.def.name)
      .sort();
    expect(destructive).toEqual([
      "clear_my_notifications",
      "delete_agent_oauth_client",
      "delete_directory_rule",
      "delete_event_subscription",
      "disconnect_directory",
      "remove_ai_vendor_key",
      "revoke_app",
      "revoke_install_code",
      "revoke_invitation",
      "revoke_mcp_key",
      "run_server_operation",
      "save_person_access",
      "set_organization_status",
      "set_person_status",
      "set_scheduled_call_status",
      "suspend_people",
    ]);
  });

  it.each(adminToolset.filter((t) => t.def.annotations?.destructiveHint).map((t) => [t.def.name, t] as const))(
    "%s declares a confirm gate and advertises it in its schema",
    (_name, tool) => {
      expect(tool.confirm).toBeDefined();
      const props = (tool.def.inputSchema as { properties: Record<string, { type: string }> }).properties;
      expect(props.confirm?.type).toBe("string");
      expect(props[tool.confirm!.arg]).toBeDefined();
    },
  );
});

describe("the confirm gate", () => {
  it("refuses an unconfirmed revocation and names the value to echo", async () => {
    const res = await call("revoke_app", { identityId: "idn_x", app: "fennec" });
    expect(revokeApp).not.toHaveBeenCalled();
    expect(res?.result).toMatchObject({ isError: true });
    expect(textOf(res)).toContain('Confirmation required: call again with confirm set to \\"idn_x\\".');
  });

  it("refuses a wrong echo too", async () => {
    await call("revoke_invitation", { invitationId: "inv_1", confirm: "inv_2" });
    await call("revoke_app", { identityId: "idn_x", app: "fennec", confirm: "idn_y" });
    expect(revokeApp).not.toHaveBeenCalled();
  });

  it("asks nothing of a reinstatement, which takes nothing away", async () => {
    const res = await call("set_person_status", { identityId: "idn_x", status: "active" });
    expect(setIdentityStatus).toHaveBeenCalled();
    expect((res?.result as { isError?: boolean }).isError).toBeFalsy();
  });

  it("asks for the identity when suspending", async () => {
    const res = await call("set_person_status", { identityId: "idn_x", status: "suspended" });
    expect(setIdentityStatus).not.toHaveBeenCalled();
    expect(textOf(res)).toContain("idn_x");
  });

  it("records the refusal as failed / confirmation_required", async () => {
    const onCallCompleted = vi.fn(async () => {});
    await handleMcpMessage(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "revoke_install_code", arguments: { installCodeId: "ic_1" } } },
      owner,
      adminToolset,
      { onCallCompleted },
    );
    expect(onCallCompleted).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", errorCode: "confirmation_required" }),
    );
    expect(revokeInstallCode).not.toHaveBeenCalled();
  });
});

describe("suspend_people", () => {
  it("suspends each person and reports refusals without stopping", async () => {
    setIdentityStatus
      .mockResolvedValueOnce({ revokedApps: ["fennec", "pulse"] })
      .mockRejectedValueOnce(new IdentityRefused("cannot_suspend_self", "the last owner cannot be suspended"));
    const res = await call("suspend_people", { identityIds: ["idn_a", "idn_b"], confirm: "2 people" });
    expect(setIdentityStatus).toHaveBeenCalledTimes(2);
    expect(setIdentityStatus).toHaveBeenCalledWith({}, "idn_a", "suspended", "idn_owner");
    expect(textOf(res)).toContain("Suspended 1 of 2");
    expect(textOf(res)).toContain("the last owner cannot be suspended");
  });

  it("wants the count, not the ids", async () => {
    const res = await call("suspend_people", { identityIds: ["idn_a", "idn_b", "idn_a"], confirm: "idn_a,idn_b" });
    expect(setIdentityStatus).not.toHaveBeenCalled();
    expect(textOf(res)).toContain("2 people");
  });

  it("is owner-only", async () => {
    const res = await call("suspend_people", { identityIds: ["idn_a"], confirm: "1 people" }, member);
    expect(setIdentityStatus).not.toHaveBeenCalled();
    expect(textOf(res)).toContain("management:owner");
  });
});

describe("revoke_mcp_key", () => {
  it("lets an owner revoke anyone's key", async () => {
    const res = await call("revoke_mcp_key", { keyId: "mck_9", confirm: "mck_9" });
    expect(revokeMcpKey).toHaveBeenCalledWith({}, { id: "mck_9", actorIdentityId: "idn_owner", ownerIdentityId: undefined });
    expect(textOf(res)).toContain("Key revoked");
  });

  it("scopes a member to their own keys, as the console does", async () => {
    revokeMcpKey.mockResolvedValue(false);
    const res = await call("revoke_mcp_key", { keyId: "mck_9", confirm: "mck_9" }, member);
    expect(revokeMcpKey).toHaveBeenCalledWith({}, { id: "mck_9", actorIdentityId: "idn_member", ownerIdentityId: "idn_member" });
    expect(res?.result).toMatchObject({ isError: true });
  });

  it("is listed for a member, unlike every other write", async () => {
    const res = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, member, adminToolset);
    const names = (res?.result as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(names).toContain("revoke_mcp_key");
    expect(names).not.toContain("revoke_install_code");
  });

  it("needs the key id echoed", async () => {
    await call("revoke_mcp_key", { keyId: "mck_9" });
    expect(revokeMcpKey).not.toHaveBeenCalled();
  });
});

describe("revoke_install_code", () => {
  it("revokes and writes the same audit row the console does", async () => {
    const res = await call("revoke_install_code", { installCodeId: "ic_1", confirm: "ic_1" });
    expect(revokeInstallCode).toHaveBeenCalledWith({}, "ic_1");
    expect(writeAudit).toHaveBeenCalledWith({}, expect.objectContaining({ action: "install_code.revoked", entityId: "ic_1" }));
    expect(textOf(res)).toContain("401");
  });

  it("is owner-only", async () => {
    const res = await call("revoke_install_code", { installCodeId: "ic_1", confirm: "ic_1" }, member);
    expect(revokeInstallCode).not.toHaveBeenCalled();
    expect(textOf(res)).toContain("management:owner");
  });

  it("says so when the code is already gone", async () => {
    revokeInstallCode.mockResolvedValue(false);
    const res = await call("revoke_install_code", { installCodeId: "ic_1", confirm: "ic_1" });
    expect(res?.result).toMatchObject({ isError: true });
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe("the playground's demo visitor", () => {
  // An Owner by the seed, signed in by the demo door, in one demo every visitor shares. Every write refuses
  // them unless the tool is marked harmless exploration (`demoMayUse`), as the console's forms refuse them.
  const visitor: McpCaller = { ...owner, keyId: "cfs_demo", identityId: "idn_demo", email: "Demo@Example.com" };
  const KEPT_OFF: Array<[string, Record<string, unknown>]> = [
    ["update_organization", { orgId: "org_codefox", domain: "evil.example", autoProvision: true }],
    ["create_organization", { name: "Acme", slug: "acme", domain: "acme.example", autoProvision: true }],
    ["revoke_install_code", { installCodeId: "ic_1", confirm: "ic_1" }],
    ["set_person_status", { identityId: "idn_x", status: "suspended", confirm: "idn_x" }],
    ["suspend_people", { identityIds: ["idn_x", "idn_y"], confirm: "2 people" }],
    ["revoke_app", { identityId: "idn_x", app: "fennec", confirm: "idn_x" }],
    ["move_person_to_org", { identityId: "idn_x", orgId: "org_acme" }],
    ["revoke_invitation", { invitationId: "inv_1", confirm: "inv_1" }],
    ["set_organization_status", { orgId: "org_acme", status: "suspended", confirm: "org_acme" }],
    ["revoke_mcp_key", { keyId: "mck_1", confirm: "mck_1" }],
    ["create_event_subscription", { name: "hook", url: "https://hook.example/in" }],
    ["delete_event_subscription", { subscriptionId: "esb_1", confirm: "esb_1" }],
  ];
  const SERVICES = [updateOrg, createOrg, revokeInstallCode, setIdentityStatus, revokeApp, revokeMcpKey];

  it.each(KEPT_OFF)("is refused %s with the console's words, before the service or the write hook", async (name, args) => {
    const onWrite = vi.fn().mockResolvedValue(null);
    const onCallCompleted = vi.fn().mockResolvedValue(undefined);
    const res = await handleMcpMessage(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
      visitor,
      adminToolset,
      { onWrite, onCallCompleted },
    );
    expect(res?.result).toMatchObject({ isError: true, content: [{ type: "text", text: DEMO_KEEPS_OFF }] });
    for (const service of SERVICES) expect(service).not.toHaveBeenCalled();
    expect(onWrite).not.toHaveBeenCalled();
    expect(onCallCompleted).toHaveBeenCalledWith(expect.objectContaining({ status: "refused", errorCode: "demo_keeps_off" }));
  });

  it("keeps those tools listed with their parameters: refused at call time, never removed", async () => {
    const res = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, visitor, adminToolset);
    const names = ((res?.result as { tools: Array<{ name: string }> }).tools ?? []).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(KEPT_OFF.map(([name]) => name)));
  });

  it("still does the exploration the workspace demo offers: inviting and product access", async () => {
    const res = await call("grant_app", { identityId: "idn_x", app: "fennec", role: "member" }, visitor);
    expect((res?.result as { isError?: boolean }).isError).not.toBe(true);
    expect(setAppRole).toHaveBeenCalled();
    const invited = await call("invite_person", { email: "a@b.c", orgId: "org_codefox" }, visitor);
    expect((invited?.result as { isError?: boolean }).isError).not.toBe(true);
    expect(createInvitation).toHaveBeenCalled();
  });

  it("still reads everything", async () => {
    const res = await call("list_people", {}, visitor);
    expect((res?.result as { isError?: boolean }).isError).not.toBe(true);
  });

  it("refuses nobody else: an Owner who is not the demo person, and anyone once the door is off", async () => {
    await call("update_organization", { orgId: "org_codefox", autoProvision: true });
    expect(updateOrg).toHaveBeenCalledTimes(1);
    await call("set_person_status", { identityId: "idn_x", status: "suspended", confirm: "idn_x" });
    expect(setIdentityStatus).toHaveBeenCalledTimes(1);
    demo.door = undefined;
    await call("update_organization", { orgId: "org_codefox", autoProvision: true }, visitor);
    expect(updateOrg).toHaveBeenCalledTimes(2);
  });

  it("refuses every write by default: only the tools marked harmless let the visitor through", () => {
    const writes = adminToolset.filter((t) => t.write);
    // A person's own profile, bell and bug report are open to the visitor, as those pages are.
    expect(writes.filter((t) => !t.refuseFor).map((t) => t.def.name).sort()).toEqual([
      "clear_my_notifications",
      "grant_app",
      "invite_person",
      "mark_my_notifications_read",
      "report_bug",
      "set_my_name",
      "set_my_notification_preferences",
      "set_my_photo",
    ]);
    expect(adminToolset.filter((t) => !t.write && t.refuseFor)).toEqual([]);
    expect(writes.filter((t) => t.refuseFor).map((t) => t.def.name)).toEqual(
      expect.arrayContaining(KEPT_OFF.map(([name]) => name)),
    );
  });
});

// What a connected client may have cached from tools/list: every tool name and
// the parameters it may send. Rules and re-recording: packages/shared/src/mcp/contract.ts.
describe("MCP tool contract", () => {
  it("ships nothing an already-connected client would trip over", () => {
    const file = fileURLToPath(new URL("./mcp-contract.json", import.meta.url));
    const check = checkContractFile(file, adminToolset.map((t) => t.def), process.env.UPDATE_MCP_CONTRACT === "1");
    expect(check.breaks).toEqual([]);
    expect(check.gaps, RECORD_HINT).toEqual([]);
  });
});
