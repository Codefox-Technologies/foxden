import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpCaller } from "@/modules/mcp-keys/service";

/**
 * The tools added for MCP parity (console-tools.ts, server-tools.ts, personal-tools.ts), tested at the tool
 * boundary with their services mocked, as tools.test.ts tests the first ones: each reaches the same service the
 * console's action calls, with parsed input and the caller as the actor, and refuses before reaching it when the
 * channel's own rules say so (the elevation guard, the confirm echo, an Owner-only read, a credential never taken).
 */

vi.mock("server-only", () => ({}));
// A select chain that answers `rows` for the directory rule lookup.
const rows = vi.hoisted(() => ({ value: [] as unknown[] }));
vi.mock("@/db/client", () => {
  const chain = { select: () => chain, from: () => chain, where: () => Promise.resolve(rows.value) };
  return { db: chain };
});
vi.mock("@/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/env")>()),
  env: () => ({ APP_ORIGIN: "https://admin.example", AGENT_TOKEN_TTL_SECONDS: 3600 }),
  bugReportDestination: () => ({ origin: "https://pulse.example", secret: "s" }),
}));

const m = vi.hoisted(() => ({
  savePersonAccess: vi.fn(),
  addRule: vi.fn(),
  deleteRule: vi.fn(),
  listRules: vi.fn(),
  applyDirectorySync: vi.fn(),
  tryControlRead: vi.fn(),
  setScheduleStatus: vi.fn(),
  listRecentDirectives: vi.fn(),
  publishDirective: vi.fn(),
  startServerOp: vi.fn(),
  askProductAndRecord: vi.fn(),
  setIdentityName: vi.fn(),
  getIdentity: vi.fn(),
  savePhoto: vi.fn(),
  removePhoto: vi.fn(),
  markRead: vi.fn(),
  clearNotifications: vi.fn(),
  getOrg: vi.fn(),
  getOrgBrand: vi.fn(),
  getHomeLogo: vi.fn(),
  relayBugReport: vi.fn(),
}));

vi.mock("@/modules/grants/person-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/grants/person-access")>()),
  savePersonAccess: m.savePersonAccess,
}));
vi.mock("@/modules/directory/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/directory/service")>()),
  addRule: m.addRule,
  deleteRule: m.deleteRule,
  listRules: m.listRules,
  applyDirectorySync: m.applyDirectorySync,
}));
vi.mock("@/modules/server-control/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/server-control/client")>()),
  tryControlRead: m.tryControlRead,
}));
vi.mock("@/modules/suite-schedules/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/suite-schedules/service")>()),
  setScheduleStatus: m.setScheduleStatus,
}));
vi.mock("@/modules/mcp-events/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/mcp-events/service")>()),
  listRecentDirectives: m.listRecentDirectives,
  publishDirective: m.publishDirective,
}));
vi.mock("@/modules/server-control/start", () => ({
  startServerOp: m.startServerOp,
  checkDomainFor: vi.fn(),
  listInstallable: vi.fn(),
}));
vi.mock("@/modules/updates/ask", () => ({ askProductAndRecord: m.askProductAndRecord }));
vi.mock("@/modules/identities/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/identities/service")>()),
  setIdentityName: m.setIdentityName,
  getIdentity: m.getIdentity,
}));
vi.mock("@/modules/profile/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/profile/service")>()),
  savePhoto: m.savePhoto,
  removePhoto: m.removePhoto,
}));
vi.mock("@/modules/notifications/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/notifications/service")>()),
  markRead: m.markRead,
  clearNotifications: m.clearNotifications,
}));
vi.mock("@/modules/orgs/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/orgs/service")>()),
  getOrg: m.getOrg,
}));
vi.mock("@/modules/brand/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/brand/service")>()),
  getOrgBrand: m.getOrgBrand,
  getHomeLogo: m.getHomeLogo,
}));
vi.mock("@codefox/shared/contracts/bug-report.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@codefox/shared/contracts/bug-report.ts")>()),
  relayBugReport: m.relayBugReport,
}));

const { adminToolset } = await import("./tools");
const { ELEVATION_REFUSAL } = await import("./kit");
const { handleMcpMessage } = await import("./protocol");

const owner: McpCaller = { keyId: "cfs_1", identityId: "idn_owner", email: "owner@example.com", orgId: "org_home", role: "owner" };
const member: McpCaller = { ...owner, keyId: "cfs_2", identityId: "idn_member", email: "member@example.com", role: "member" };

const call = (name: string, args: Record<string, unknown>, as: McpCaller = owner) =>
  handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, as, adminToolset);
type Result = { isError?: boolean; content: Array<{ type: string; text?: string; resource?: { mimeType: string } }> };
const result = async (name: string, args: Record<string, unknown>, as: McpCaller = owner) => (await call(name, args, as))?.result as Result;
const text = (r: Result) => r.content.map((c) => c.text ?? "").join("\n");

beforeEach(() => {
  vi.clearAllMocks();
  rows.value = [];
  m.savePersonAccess.mockResolvedValue([{ app: "fennec", role: "member" }]);
  m.listRules.mockResolvedValue([]);
  m.applyDirectorySync.mockResolvedValue({ actions: [], problems: [], invitations: [], error: null });
  m.deleteRule.mockResolvedValue({ revoked: 0 });
  m.setScheduleStatus.mockResolvedValue({ ok: true });
  m.startServerOp.mockResolvedValue({ ok: true, job: "job1", doing: "Backing up every product." });
  m.askProductAndRecord.mockResolvedValue({ ok: true });
  m.getIdentity.mockResolvedValue({ id: "idn_owner", name: "Ola Owner" });
  m.relayBugReport.mockResolvedValue({ status: 201, body: { ref: "FOX-1" } });
});

describe("save_person_access", () => {
  it("saves each product's level through the shared save, as the caller", async () => {
    const r = await result("save_person_access", { identityId: "idn_x", levels: { fennec: "member", corsac: "admin" } });
    expect(r.isError).not.toBe(true);
    expect(m.savePersonAccess).toHaveBeenCalledWith(expect.anything(), {
      identityId: "idn_x",
      levels: [["fennec", "member"], ["corsac", "admin"]],
      actorIdentityId: "idn_owner",
    });
  });

  it("refuses a level for Admin itself with the elevation guard's words, before anything is saved", async () => {
    const r = await result("save_person_access", { identityId: "idn_x", levels: { management: "owner", fennec: "member" } });
    expect(r).toMatchObject({ isError: true });
    expect(text(r)).toContain(ELEVATION_REFUSAL);
    expect(m.savePersonAccess).not.toHaveBeenCalled();
  });

  it("asks for the identity echoed when a product is taken away, and not otherwise", async () => {
    const r = await result("save_person_access", { identityId: "idn_x", levels: { fennec: "" } });
    expect(r).toMatchObject({ isError: true });
    expect(m.savePersonAccess).not.toHaveBeenCalled();
    await result("save_person_access", { identityId: "idn_x", levels: { fennec: "" }, confirm: "idn_x" });
    expect(m.savePersonAccess).toHaveBeenCalledTimes(1);
  });

  it("is an Owner's", async () => {
    const r = await result("save_person_access", { identityId: "idn_x", levels: { fennec: "member" } }, member);
    expect(r).toMatchObject({ isError: true });
    expect(m.savePersonAccess).not.toHaveBeenCalled();
  });
});

describe("the directory never reaches a management grant", () => {
  it("refuses a rule for Admin itself", async () => {
    const r = await result("add_directory_rule", { connectionId: "dir_1", group: "*", app: "management", role: "owner" });
    expect(text(r)).toContain(ELEVATION_REFUSAL);
    expect(m.addRule).not.toHaveBeenCalled();
  });

  it("refuses to sync a connection that has a rule for Admin, and syncs one that has none", async () => {
    m.listRules.mockResolvedValueOnce([{ id: "r1", app: "management", role: "owner" }]);
    const refused = await result("sync_directory", { connectionId: "dir_1" });
    expect(refused).toMatchObject({ isError: true });
    expect(m.applyDirectorySync).not.toHaveBeenCalled();
    await result("sync_directory", { connectionId: "dir_1" });
    expect(m.applyDirectorySync).toHaveBeenCalledWith(expect.anything(), "dir_1", "idn_owner");
  });

  it("refuses to delete a rule for Admin, and deletes another", async () => {
    rows.value = [{ app: "management" }];
    const refused = await result("delete_directory_rule", { ruleId: "r1", confirm: "r1" });
    expect(text(refused)).toContain(ELEVATION_REFUSAL);
    expect(m.deleteRule).not.toHaveBeenCalled();
    rows.value = [{ app: "fennec" }];
    await result("delete_directory_rule", { ruleId: "r2", confirm: "r2" });
    expect(m.deleteRule).toHaveBeenCalledWith(expect.anything(), "r2", "idn_owner");
  });
});

describe("no tool accepts or returns a credential", () => {
  it("lists no tool that takes a vendor key or mints a key, a client secret or an install code", () => {
    const names = adminToolset.map((t) => t.def.name);
    for (const gone of ["save_ai_vendor_key", "create_agent_key", "create_agent_oauth_client", "create_install_code"]) {
      expect(names).not.toContain(gone);
    }
  });

  it.each([
    ["email-set", { apiKey: "re_0123456789abcdef", from: "hello@example.com" }, "Server, Connections"],
    ["suite-set", { "fact:GOOGLE_CLIENT_ID": "id", "fact:GOOGLE_CLIENT_SECRET": "0123456789abcdef" }, "Server, Connections"],
    ["captcha-set", { product: "pampas", provider: "turnstile", siteKey: "k", secret: "0123456789abcdef" }, "Products"],
    ["backup-offsite-set", { provider: "s3", bucket: "b", accessKeyId: "a", secretAccessKey: "0123456789abcdef" }, "Server, Backups"],
  ])("refuses %s carrying a secret, naming where a person sets it, before the server is asked", async (op, fields, page) => {
    const r = await result("run_server_operation", { op, fields });
    expect(r).toMatchObject({ isError: true });
    expect(text(r)).toContain(page);
    expect(m.startServerOp).not.toHaveBeenCalled();
  });

  it("still sets what is not a secret: the sender's address alone", async () => {
    const r = await result("run_server_operation", { op: "email-set", fields: { from: "hello@example.com" } });
    expect(r.isError).not.toBe(true);
    expect(m.startServerOp).toHaveBeenCalledTimes(1);
  });

  it("refuses a product setting the server marks as a credential, and sets one it does not", async () => {
    m.tryControlRead.mockResolvedValue({ keys: [{ key: "STRIPE_KEY", secret: true, web: true }, { key: "SITE_NAME", secret: false, web: true }] });
    const refused = await result("run_server_operation", { op: "config-set", fields: { product: "pampas", key: "STRIPE_KEY", value: "0123456789abcdef" } });
    expect(text(refused)).toContain("credential");
    expect(m.startServerOp).not.toHaveBeenCalled();
    await result("run_server_operation", { op: "config-set", fields: { product: "pampas", key: "SITE_NAME", value: "Northstar" } });
    expect(m.startServerOp).toHaveBeenCalledTimes(1);
  });
});

describe("Owner-only reads and self-scoped writes", () => {
  it("answers a member's call to an Owner-only read with the refusal, not the rows", async () => {
    m.listRecentDirectives.mockResolvedValue([]);
    const r = await result("list_assistant_controls", {}, member);
    expect(r).toMatchObject({ isError: true });
    expect(m.listRecentDirectives).not.toHaveBeenCalled();
  });

  it("scopes a member's scheduled call change to their own, and asks for the echo only to cancel", async () => {
    await result("set_scheduled_call_status", { scheduleId: "sch_1", action: "pause" }, member);
    expect(m.setScheduleStatus).toHaveBeenCalledWith(expect.anything(), {
      id: "sch_1",
      action: "pause",
      actorIdentityId: "idn_member",
      ownerIdentityId: "idn_member",
    });
    const unconfirmed = await result("set_scheduled_call_status", { scheduleId: "sch_1", action: "cancel" });
    expect(unconfirmed).toMatchObject({ isError: true });
    expect(m.setScheduleStatus).toHaveBeenCalledTimes(1);
  });

  it("pauses a connection with the directive the console publishes", async () => {
    await result("set_connection_paused", { app: "fennec", keyRef: "foxden_gateway", paused: true, reason: "noisy" });
    expect(m.publishDirective).toHaveBeenCalledWith(expect.anything(), {
      kind: "key.disable",
      app: "fennec",
      keyRef: "foxden_gateway",
      reason: "noisy",
      publishedBy: "idn_owner",
    });
  });
});

describe("the server", () => {
  it("hands run_server_operation's fields to the same start the console's buttons use", async () => {
    const r = await result("run_server_operation", { op: "backup-run", fields: { product: "all" } });
    expect(r.isError).not.toBe(true);
    const [, form, actor] = m.startServerOp.mock.calls[0]!;
    expect((form as FormData).get("op")).toBe("backup-run");
    expect((form as FormData).get("product")).toBe("all");
    expect(actor).toBe("idn_owner");
  });

  it("asks for the op echoed before a move to another domain", async () => {
    const r = await result("run_server_operation", { op: "domain-set", fields: { domain: "example.com" } });
    expect(r).toMatchObject({ isError: true });
    expect(m.startServerOp).not.toHaveBeenCalled();
  });

  it("updates a product through the recorded ask", async () => {
    await result("update_product", { app: "fennec" });
    expect(m.askProductAndRecord).toHaveBeenCalledWith(expect.anything(), { app: "fennec", kind: "update", actorIdentityId: "idn_owner" });
  });
});

describe("a person's own corner", () => {
  it("acts on the caller, and is open to a member", async () => {
    await result("set_my_name", { name: "Mia Member" }, member);
    expect(m.setIdentityName).toHaveBeenCalledWith(expect.anything(), "idn_member", "Mia Member", "idn_member");
    await result("set_my_photo", { remove: true }, member);
    expect(m.removePhoto).toHaveBeenCalledWith(expect.anything(), "idn_member", "idn_member");
    await result("mark_my_notifications_read", { ids: ["ntf_1"] }, member);
    expect(m.markRead).toHaveBeenCalledWith(expect.anything(), "idn_member", ["ntf_1"]);
  });

  it("takes a photo as base64", async () => {
    await result("set_my_photo", { photoBase64: Buffer.from("png-bytes").toString("base64") });
    const [, id, bytes] = m.savePhoto.mock.calls[0]!;
    expect(id).toBe("idn_owner");
    expect(Buffer.from(bytes as Uint8Array).toString()).toBe("png-bytes");
  });

  it("clears every notification only when asked with all", async () => {
    const r = await result("clear_my_notifications", {});
    expect(r).toMatchObject({ isError: true });
    await result("clear_my_notifications", { confirm: "all" });
    expect(m.clearNotifications).toHaveBeenCalledWith(expect.anything(), "idn_owner", undefined);
  });

  it("files a bug report with the caller as the reporter, never a reporter from the arguments", async () => {
    await result("report_bug", { kind: "bug", severity: "low", description: "The people table does not sort." });
    expect(m.relayBugReport).toHaveBeenCalledWith(
      expect.objectContaining({ source: "management", orgId: "org_home", reporter: { email: "owner@example.com", name: "Ola Owner" } }),
    );
  });
});

describe("get_company", () => {
  it("attaches the logo as a file when asked", async () => {
    m.getOrg.mockResolvedValue({ id: "org_home", name: "Northstar", domain: "northstar.example" });
    m.getOrgBrand.mockResolvedValue({ accent: "#112233", paper: "a4", supportEmail: null, logo: { type: "image/png", sha256: "abcdef0123" } });
    m.getHomeLogo.mockResolvedValue({ bytes: Buffer.from("logo"), type: "image/png", sha256: "abcdef0123" });
    const r = await result("get_company", { includeLogo: true });
    expect(r.content.some((c) => c.type === "resource" && c.resource?.mimeType === "image/png")).toBe(true);
    expect(text(r)).toContain("Northstar");
  });
});
