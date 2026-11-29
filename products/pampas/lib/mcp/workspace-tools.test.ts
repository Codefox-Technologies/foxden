import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiKeyRow } from "@/lib/api/keys";

/**
 * The workspace-parity tools at their handler boundary, with no database: the db is a fake whose
 * every select answers the next queued rows, and the lib functions each tool calls are mocks, so these tests pin
 * what a tool checks before it acts, which shared function it calls with what, and what it answers. The data rules
 * themselves are the lib functions' (and the dashboard's), tested where they live.
 */

const mocks = vi.hoisted(() => ({
  rows: [] as unknown[][],
  setTestMode: vi.fn(),
  setAiEnabled: vi.fn(),
  setSocialPreview: vi.fn(),
  setCaptchaMode: vi.fn(),
  setFormPassword: vi.fn(),
  setAllowedOrigins: vi.fn(),
  reopenForm: vi.fn(),
  deleteDraftForm: vi.fn(),
  generateIntoForm: vi.fn(),
  storeAsset: vi.fn(),
  recordAsset: vi.fn(),
  clearNotifications: vi.fn(),
  markRead: vi.fn(),
  bugReportDestination: vi.fn(),
  updateInstanceSettings: vi.fn(),
  installFont: vi.fn(),
  attachBriefToFennec: vi.fn(),
}));

/** A select chain that resolves to the next queued rows, whatever it was asked. */
function chain(): unknown {
  const node: Record<string, unknown> = {};
  for (const m of ["from", "where", "limit", "innerJoin", "leftJoin", "orderBy", "for"]) node[m] = () => node;
  node.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(mocks.rows.shift() ?? []).then(resolve, reject);
  return node;
}

vi.mock("@/lib/db/client", () => ({ db: { select: () => chain() }, sql: {} }));
vi.mock("@/lib/forms/share-settings", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  setTestMode: mocks.setTestMode,
  setAiEnabled: mocks.setAiEnabled,
  setSocialPreview: mocks.setSocialPreview,
  setCaptchaMode: mocks.setCaptchaMode,
  setFormPassword: mocks.setFormPassword,
  setAllowedOrigins: mocks.setAllowedOrigins,
}));
vi.mock("@/lib/forms/publish", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), reopenForm: mocks.reopenForm }));
vi.mock("@/lib/forms/service", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), deleteDraftForm: mocks.deleteDraftForm }));
vi.mock("@/lib/forms/generate", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), generateIntoForm: mocks.generateIntoForm }));
vi.mock("@/lib/forms/assets", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), storeAsset: mocks.storeAsset, recordAsset: mocks.recordAsset }));
vi.mock("@/lib/notifications/service", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  clearNotifications: mocks.clearNotifications,
  markRead: mocks.markRead,
}));
vi.mock("@/lib/config/env", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  bugReportDestination: mocks.bugReportDestination,
  env: () => ({ FORMS_ORIGIN: "https://forms.example.test", BASE_URL: "https://pampas.example.test", NODE_ENV: "test" }),
}));
vi.mock("@/lib/settings/instance", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  updateInstanceSettings: mocks.updateInstanceSettings,
}));
vi.mock("@/lib/fonts/service", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), installFont: mocks.installFont }));
vi.mock("@/lib/ai/brief-fennec", () => ({ attachBriefToFennec: mocks.attachBriefToFennec }));

const { callTool, pampasToolset } = await import("./tools");

const key = (createdBy: string): ApiKeyRow => ({
  id: "foxden_gateway",
  label: "gateway",
  digestSha256: "",
  createdBy,
  scope: "readwrite",
  lastUsedAt: null,
  revokedAt: null,
  createdAt: new Date(),
});
/** Each test acts as its own person, so the per-person destructive budget never leaks between tests. */
let n = 0;
let ctx = { key: key("usr_0") };
const mcpActor = () => ({ type: "mcp", id: ctx.key.createdBy });
const text = (r: { content: Array<{ text?: string }> }) => r.content[0]?.text ?? "";
const payload = (r: { content: Array<{ text?: string }> }) => JSON.parse(text(r));
/** formExists' select: the form is there. */
const formThere = () => mocks.rows.push([{ id: "frm_1" }]);

beforeEach(() => {
  mocks.rows = [];
  for (const [name, fn] of Object.entries(mocks)) if (name !== "rows") (fn as ReturnType<typeof vi.fn>).mockReset();
  ctx = { key: key(`usr_${++n}`) };
});

describe("update_share_settings", () => {
  it("saves each field given through its own share-settings writer, origins first", async () => {
    formThere();
    mocks.setAllowedOrigins.mockResolvedValue({ ok: true, origins: ["https://a.example"] });
    mocks.setTestMode.mockResolvedValue("saved");
    mocks.setCaptchaMode.mockResolvedValue("saved");
    const res = await callTool(ctx, "update_share_settings", {
      formId: "frm_1",
      testMode: true,
      captchaMode: "always",
      allowedOrigins: ["https://a.example"],
    });
    expect(payload(res)).toEqual({ ok: true, changed: ["allowedOrigins", "captchaMode", "testMode"] });
    expect(mocks.setAllowedOrigins).toHaveBeenCalledWith("frm_1", mcpActor(), ["https://a.example"], {
      allowHttp: false,
      auditMeta: { keyLabel: "gateway" },
    });
    expect(mocks.setTestMode).toHaveBeenCalledWith("frm_1", mcpActor(), true, { keyLabel: "gateway" });
    expect(mocks.setAiEnabled).not.toHaveBeenCalled();
  });

  it("refuses a wrong-typed flag, an unknown captcha mode, removePassword false, a password, and nothing, before anything is saved", async () => {
    // A password to set is a credential: no tool takes one, so the argument is not part of the tool at all.
    for (const args of [{ testMode: "true" }, { captchaMode: "sometimes" }, { removePassword: false }, { removePassword: "yes" }, { password: "a-secret-pw" }, {}]) {
      formThere();
      const res = await callTool(ctx, "update_share_settings", { formId: "frm_1", ...args });
      expect(res.isError, JSON.stringify(args)).toBe(true);
    }
    for (const fn of [mocks.setTestMode, mocks.setCaptchaMode, mocks.setFormPassword, mocks.setAllowedOrigins]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it("a refused origin list leaves every other field as it was", async () => {
    formThere();
    mocks.setAllowedOrigins.mockResolvedValue({ ok: false, code: "not_origin", index: 1 });
    const res = await callTool(ctx, "update_share_settings", { formId: "frm_1", aiEnabled: false, allowedOrigins: ["https://a.example", "nope"] });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("allowedOrigins[1]");
    expect(mocks.setAiEnabled).not.toHaveBeenCalled();
  });

  it("removePassword: true removes it, and the tool advertises no way to set one", async () => {
    formThere();
    mocks.setFormPassword.mockResolvedValue("saved");
    expect(payload(await callTool(ctx, "update_share_settings", { formId: "frm_1", removePassword: true })).changed).toEqual(["removePassword"]);
    expect(mocks.setFormPassword).toHaveBeenCalledWith("frm_1", mcpActor(), null, { keyLabel: "gateway" });
  });
});

describe("reopen_form and delete_form", () => {
  it("reopen_form answers not_reopenable as a next step", async () => {
    formThere();
    mocks.reopenForm.mockResolvedValue({ ok: false, code: "not_reopenable" });
    const res = await callTool(ctx, "reopen_form", { formId: "frm_1" });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("not_reopenable");
  });

  it("delete_form deletes through deleteDraftForm and hands the budget back when refused", async () => {
    formThere();
    mocks.deleteDraftForm.mockResolvedValue({ ok: true, name: "Draft" });
    expect(payload(await callTool(ctx, "delete_form", { formId: "frm_1" }))).toEqual({ ok: true, name: "Draft" });
    expect(mocks.deleteDraftForm).toHaveBeenCalledWith("frm_1", mcpActor(), { keyLabel: "gateway" });

    // A refused delete costs nothing: 25 refusals in a row stay under the 20-an-hour budget.
    mocks.deleteDraftForm.mockResolvedValue({ ok: false, code: "not_deletable" });
    for (let i = 0; i < 25; i += 1) {
      formThere();
      expect(text(await callTool(ctx, "delete_form", { formId: "frm_1" }))).toContain("not_deletable");
    }
  });

  it("delete_form draws on the shared destructive budget", async () => {
    mocks.deleteDraftForm.mockResolvedValue({ ok: true, name: "Draft" });
    for (let i = 0; i < 20; i += 1) {
      formThere();
      expect((await callTool(ctx, "delete_form", { formId: "frm_1" })).isError).toBeFalsy();
    }
    formThere();
    expect(text(await callTool(ctx, "delete_form", { formId: "frm_1" }))).toContain("destructive_rate_limited");
  });
});

describe("generate_definition", () => {
  it("returns the definition and says nothing was saved", async () => {
    formThere();
    mocks.generateIntoForm.mockResolvedValue({ ok: true, definition: { pages: [] }, notes: ["n"], dropped: 0 });
    const res = payload(await callTool(ctx, "generate_definition", { formId: "frm_1", prompt: "A survey" }));
    expect(res).toMatchObject({ formId: "frm_1", definition: { pages: [] }, saved: false });
    expect(mocks.generateIntoForm).toHaveBeenCalledWith("frm_1", "A survey", { templateId: undefined, externalUserId: ctx.key.createdBy });
  });

  it("refuses an empty prompt without an AI call", async () => {
    formThere();
    expect((await callTool(ctx, "generate_definition", { formId: "frm_1", prompt: " " })).isError).toBe(true);
    expect(mocks.generateIntoForm).not.toHaveBeenCalled();
  });
});

describe("upload_form_asset", () => {
  it("refuses a file that is not base64 before storing anything", async () => {
    formThere();
    const res = await callTool(ctx, "upload_form_asset", { formId: "frm_1", file: "not base64 at all!" });
    expect(res.isError).toBe(true);
    expect(mocks.storeAsset).not.toHaveBeenCalled();
  });

  it("stores and records the image, answering its path", async () => {
    formThere();
    mocks.storeAsset.mockResolvedValue({ ok: true, path: "/api/public/assets/frm_1/a.png", key: "assets/frm_1/a.png" });
    const res = payload(await callTool(ctx, "upload_form_asset", { formId: "frm_1", file: Buffer.from("png bytes").toString("base64") }));
    expect(res).toMatchObject({ url: "/api/public/assets/frm_1/a.png", publicUrl: "https://forms.example.test/api/public/assets/frm_1/a.png" });
    expect(mocks.recordAsset).toHaveBeenCalledWith("frm_1", "assets/frm_1/a.png");
  });
});

describe("notifications", () => {
  it("clear_notifications clears the caller's own, all of them for \"all\"", async () => {
    mocks.clearNotifications.mockResolvedValue(3);
    expect(payload(await callTool(ctx, "clear_notifications", { notificationId: "all" }))).toEqual({ cleared: 3 });
    expect(mocks.clearNotifications).toHaveBeenCalledWith(ctx.key.createdBy, undefined);
    mocks.clearNotifications.mockResolvedValue(1);
    await callTool(ctx, "clear_notifications", { notificationId: "ntf_1" });
    expect(mocks.clearNotifications).toHaveBeenLastCalledWith(ctx.key.createdBy, ["ntf_1"]);
  });

  it("mark_notifications_read refuses ids that are not an array of strings", async () => {
    expect((await callTool(ctx, "mark_notifications_read", { notificationIds: "ntf_1" })).isError).toBe(true);
    mocks.markRead.mockResolvedValue(2);
    expect(payload(await callTool(ctx, "mark_notifications_read", {}))).toEqual({ marked: 2 });
    expect(mocks.markRead).toHaveBeenCalledWith(ctx.key.createdBy, undefined);
  });
});

describe("Settings tools are a manager's", () => {
  it.each([
    ["get_instance_settings", {}],
    ["update_instance_settings", { orgName: "Acme" }],
    ["install_font", { catalogId: "inter" }],
    ["clear_captcha_keys", {}],
    ["get_update_status", {}],
    ["apply_update", { tag: "v1.2.3" }],
  ])("%s refuses a member", async (name, args) => {
    mocks.rows.push([{ role: "member" }]);
    const res = await callTool(ctx, name, args);
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("admin_required");
    expect(mocks.updateInstanceSettings).not.toHaveBeenCalled();
    expect(mocks.installFont).not.toHaveBeenCalled();
  });

  it("update_instance_settings keeps a field left out", async () => {
    mocks.rows.push([{ role: "admin" }], [{ orgName: "Old Org", operatorContact: "dpo@example.test" }]);
    expect(payload(await callTool(ctx, "update_instance_settings", { orgName: "New Org" }))).toEqual({ ok: true });
    expect(mocks.updateInstanceSettings).toHaveBeenCalledWith(mcpActor(), { orgName: "New Org", operatorContact: "dpo@example.test" }, { keyLabel: "gateway" });
  });
});

describe("attach_brief_to_fennec and report_bug", () => {
  it("attach_brief_to_fennec acts through the shared attach as the mcp actor", async () => {
    formThere();
    mocks.attachBriefToFennec.mockResolvedValue({ ok: false, reason: "response_not_submitted" });
    const res = await callTool(ctx, "attach_brief_to_fennec", { formId: "frm_1", responseId: "rsp_1" });
    expect(text(res)).toContain("response_not_submitted");
    expect(mocks.attachBriefToFennec).toHaveBeenCalledWith("frm_1", "rsp_1", mcpActor(), {
      externalUserId: ctx.key.createdBy,
      auditMeta: { keyLabel: "gateway" },
    });
  });

  it("report_bug says so when this install has no bug intake", async () => {
    mocks.bugReportDestination.mockReturnValue(null);
    const res = await callTool(ctx, "report_bug", { kind: "bug", severity: "low", description: "Something broke here." });
    expect(text(res)).toContain("not_configured");
  });
});

describe("no tool takes a credential (packages/shared/src/mcp/AGENTS.md)", () => {
  it("advertises no secret-shaped parameter", () => {
    for (const { def } of pampasToolset) {
      const props = Object.keys((def.inputSchema as { properties?: Record<string, unknown> }).properties ?? {});
      expect(props.filter((p) => /^(secret|password|apiKey|token)$/i.test(p)), def.name).toEqual([]);
    }
    expect(pampasToolset.map((t) => t.def.name)).not.toContain("set_captcha_keys");
  });
});
