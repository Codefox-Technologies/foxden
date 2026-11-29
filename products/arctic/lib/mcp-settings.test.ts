import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpAuthCtx } from "./mcp-suite-token";
import { createTestDatabase } from "../tests/pg";

vi.mock("server-only", () => ({}));

/**
 * The settings tools, against a real Postgres database.
 *
 * What is worth pinning here is the half that is specific to reaching settings
 * through MCP rather than through the settings page:
 *
 *  - the admin gate re-reads membership instead of trusting the token's
 *    180-day-old snapshot;
 *  - an agent can upload an image the only way an agent can (base64 + a mime
 *    type), and the caps that protect a video tile and a favicon still hold;
 *  - a read never hands the image back, because a megabyte of base64 in a tool
 *    result is a megabyte of someone's context.
 *
 * The validators and setters themselves are tested in org-brand.test.ts and
 * app-config.test.ts — this file asserts that these tools go through them.
 */

const testDb = await createTestDatabase();
const previousAuthSecret = process.env.AUTH_SECRET;
process.env.AUTH_SECRET ??= "recall-mcp-settings-test-secret";

const { applySchema, getDb, upsertCalendarConnection } = await import("./db");
const { settingsToolset } = await import("./mcp-settings");
const { configStatus } = await import("./app-config");

await applySchema();

const ORG = "org_acme_test";

const admin: McpAuthCtx = {
  userId: "u_admin",
  orgId: ORG,
  email: "admin@acme.test",
  role: "admin",
  clientName: "Claude",
  tokenId: "mct_admin",
};

/** A token minted while this user WAS an admin — the snapshot the gate must
 *  not trust. The database below says they are a plain member. */
const demoted: McpAuthCtx = {
  ...admin,
  userId: "u_member",
  email: "member@acme.test",
  tokenId: "mct_demoted",
};

function call(ctx: McpAuthCtx, name: string, args: Record<string, unknown> = {}) {
  const tool = settingsToolset.find((t) => t.def.name === name);
  if (!tool) throw new Error(`no such tool: ${name}`);
  return tool.handler(ctx, args);
}

async function run(ctx: McpAuthCtx, name: string, args: Record<string, unknown> = {}) {
  const res = await call(ctx, name, args);
  return { res, json: res.isError ? null : JSON.parse(res.content[0].text) };
}

/** A real 1x1 PNG, so the decode in the validator has something to decode. */
const PNG_1PX_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

beforeEach(async () => {
  const db = getDb()!;
  await db.unsafe(
    `delete from users; delete from organizations; delete from org_branding;
     delete from org_settings; delete from app_secrets; delete from calendar_connections;`,
  );
  await db`insert into organizations (id, domain, name) values (${ORG}, 'acme.test', 'Acme')`;
  await db`
    insert into users (id, email, name, org_id, role, created_at) values
      ('u_admin', 'admin@acme.test', 'Admin', ${ORG}, 'admin', '2026-01-01T00:00:00.000Z'),
      ('u_member', 'member@acme.test', 'Member', ${ORG}, 'member', '2026-02-01T00:00:00.000Z')`;
});

afterAll(async () => {
  if (previousAuthSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previousAuthSecret;
  await testDb.drop();
});

describe("the manager gate re-reads membership", () => {
  it("refuses a write from a token minted before the demotion", async () => {
    const { res } = await run(demoted, "set_workspace_branding", { product_name: "Northwind" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/manager/i);
    const { json } = await run(admin, "get_settings");
    expect(json.workspace.productName).not.toBe("Northwind");
  });

  it("refuses a write from a deactivated admin, by name", async () => {
    await getDb()!`update users set deactivated_at = '2026-09-01T00:00:00.000Z' where id = 'u_admin'`;
    const { res } = await run(admin, "set_install_config", { key: "SUPPORT_EMAIL", value: "x" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/no longer active/i);
  });

  it("lets a current admin through", async () => {
    const { json } = await run(admin, "set_workspace_branding", { product_name: "Northwind" });
    expect(json.workspace.productName).toBe("Northwind");
  });
});

describe("get_settings", () => {
  it("reports every section, with what the caller may edit", async () => {
    const { json } = await run(admin, "get_settings");
    expect(json.you).toMatchObject({ email: "admin@acme.test", role: "admin" });
    expect(json.workspace.canEdit).toBe(true);
    expect(json.notetaker.canEdit).toBe(true);
    expect(json.organization).toMatchObject({ orgId: ORG, domain: "acme.test", defaultSharing: "private" });
    expect(json.myCalendar).toMatchObject({ connected: false, canEdit: true });
    expect(json.install.fields.length).toBe(configStatus().length);
  });

  it("holds install configuration back from a member, and says so", async () => {
    const { json } = await run(demoted, "get_settings");
    expect(json.you.role).toBe("member");
    expect(json.workspace.canEdit).toBe(false);
    expect(json.install.fields).toBeUndefined();
    expect(json.install.note).toMatch(/managers only/i);
  });

  it("describes an uploaded image instead of returning it", async () => {
    await run(admin, "set_workspace_branding", { logo: PNG_1PX_B64, logo_mime_type: "image/png" });
    const { res, json } = await run(admin, "get_settings");
    expect(json.workspace.logo).toMatchObject({ set: true, mimeType: "image/png" });
    expect(json.workspace.logo.bytes).toBeGreaterThan(0);
    expect(res.content[0].text).not.toContain(PNG_1PX_B64.slice(0, 40));
  });
});

describe("uploading images", () => {
  it("takes bare base64 with a mime type, and stores a data: URL", async () => {
    const { json } = await run(admin, "set_notetaker", {
      bot_name: "Acme Notetaker",
      picture: PNG_1PX_B64,
      picture_mime_type: "image/png",
    });
    expect(json.notetaker).toMatchObject({ botName: "Acme Notetaker" });
    expect(json.notetaker.picture).toMatchObject({ set: true, mimeType: "image/png" });
    const [stored] = await getDb()!<{ bot_image: string }[]>`
      select bot_image from org_branding where org_id = ${ORG}`;
    expect(stored.bot_image.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("takes a whole data: URL too, and survives line-wrapped base64", async () => {
    const wrapped = `data:image/png;base64,${PNG_1PX_B64.slice(0, 20)}\n${PNG_1PX_B64.slice(20)}`;
    const { json } = await run(admin, "set_workspace_branding", { logo: wrapped });
    expect(json.workspace.logo.set).toBe(true);
  });

  it("refuses a type the tile cannot draw", async () => {
    const { res } = await run(admin, "set_notetaker", {
      picture: PNG_1PX_B64,
      picture_mime_type: "image/svg+xml",
    });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/image\/png/);
  });

  it("refuses one over the cap, measured on the decoded bytes", async () => {
    const huge = Buffer.alloc(600 * 1024, 7).toString("base64");
    const { res } = await run(admin, "set_notetaker", {
      picture: huge,
      picture_mime_type: "image/png",
    });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/KB/);
  });

  it("clears one back to the install default with null", async () => {
    await run(admin, "set_workspace_branding", { logo: PNG_1PX_B64, logo_mime_type: "image/png" });
    const { json } = await run(admin, "set_workspace_branding", { logo: null });
    expect(json.workspace.logo).toEqual({ set: false });
  });
});

describe("set_install_config", () => {
  it("saves a value, and reports its source as the settings store", async () => {
    const { json } = await run(admin, "set_install_config", {
      key: "SUPPORT_EMAIL",
      value: " help@example.test ",
    });
    expect(json.field).toMatchObject({ key: "SUPPORT_EMAIL", value: "help@example.test", source: "settings" });
  });

  it("refuses a value outside a field's options", async () => {
    const { res } = await run(admin, "set_install_config", { key: "BOT_RECORD_VIDEO", value: "wax cylinder" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/must be one of/);
  });

  it("refuses a key that is not in the registry", async () => {
    const { res } = await run(admin, "set_install_config", { key: "DATABASE_URL", value: "postgres://x" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/Unknown setting/);
  });

  it("never reads a secret back", async () => {
    await run(admin, "set_install_config", { key: "BOT_ZOOM_PASSWORD", value: "pw_secret" });
    const { res, json } = await run(admin, "get_settings");
    const field = json.install.fields.find((f: { key: string }) => f.key === "BOT_ZOOM_PASSWORD");
    expect(field).toMatchObject({ isSet: true, secret: true });
    expect(field.value).toBeUndefined();
    expect(res.content[0].text).not.toContain("pw_secret");
  });

  it("lists no key the server alone decides, and says where one is set when asked to save it", async () => {
    // Sign-in and mail read the server's environment only. A client that still holds the older key list is
    // told where the value lives, in the result, instead of that the key is unknown.
    const def = settingsToolset.find((t) => t.def.name === "set_install_config")!.def;
    const keys = (def.inputSchema.properties as { key: { enum: string[] } }).key.enum;
    const { json } = await run(admin, "get_settings");
    const listed = json.install.fields.map((f: { key: string }) => f.key);
    for (const key of ["RESEND_API_KEY", "RESEND_FROM_EMAIL", "ALLOWED_EMAIL_DOMAINS", "ADMIN_EMAILS", "CODEFOX_AUTH_ISSUER", "AUTH_OIDC_ID", "AUTH_OIDC_SECRET", "AUTH_OIDC_ISSUER"]) {
      expect(keys, key).not.toContain(key);
      expect(listed, key).not.toContain(key);
      const { res } = await run(admin, "set_install_config", { key, value: "x" });
      expect(res.isError, key).toBe(true);
      expect(res.content[0].text, key).toContain("foxden config edit --product recall");
      expect(res.content[0].text, key).toContain("Nothing was saved.");
    }
    expect((await run(admin, "set_install_config", { key: "RESEND_API_KEY", value: "re_x" })).res.content[0].text).toBe(
      "Email is set on the server, not here. Use foxden config edit --product recall, then foxden restart --product recall. Nothing was saved.",
    );
    const [{ n }] = await getDb()!<{ n: number }[]>`select count(*)::int as n from app_secrets`;
    expect(n).toBe(0);
  });

  it("accepts every registry key, and says where each key's help lives, in under 600 characters", async () => {
    const def = settingsToolset.find((t) => t.def.name === "set_install_config")!.def;
    const keys = (def.inputSchema.properties as { key: { enum: string[] } }).key.enum;
    expect(keys.length).toBe(configStatus().length);
    expect(def.description.length).toBeLessThanOrEqual(600);
    expect(def.description).toMatch(/install\.fields/);
    // ...and that is where the help actually is.
    const { json } = await run(admin, "get_settings");
    for (const key of keys) {
      const field = json.install.fields.find((f: { key: string }) => f.key === key);
      expect(field?.help, key).toBeTruthy();
    }
  });

  it("refuses a sign-in field another system manages, and names where to change it", async () => {
    process.env.ARCTIC_SIGN_IN_MANAGED_BY = "Foxden Cloud";
    try {
      const { res } = await run(admin, "set_install_config", { key: "ADMIN_EMAILS", value: "me@x.test" });
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toBe("Sign-in is managed in Foxden Cloud. Change it there. Nothing was saved.");
      const { json } = await run(admin, "get_settings");
      // The server's own sign-in keys are not fields; the one access field still listed names its manager.
      expect(json.install.fields.find((f: { key: string }) => f.key === "ADMIN_EMAILS")).toBeUndefined();
      const field = json.install.fields.find((f: { key: string }) => f.key === "MEMBERSHIP_ADMIN_URL");
      expect(field).toMatchObject({ lockedBy: "Foxden Cloud", source: "unset" });
      // Copy on the sign-in screen is not access, and stays the admin's.
      expect((await run(admin, "set_install_config", { key: "SUPPORT_EMAIL", value: "help@x.test" })).res.isError).toBeFalsy();
    } finally {
      delete process.env.ARCTIC_SIGN_IN_MANAGED_BY;
    }
  });

  it("names the accepted keys when it gets an unknown one", async () => {
    const { res } = await run(admin, "set_install_config", { key: "NOPE", value: "x" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("SUPPORT_EMAIL");
    expect(res.content[0].text).not.toContain("RESEND_FROM_EMAIL");
    expect(res.content[0].text).toMatch(/install\.fields/);
  });
});

describe("set_sharing_default", () => {
  it("writes a level the ladder knows", async () => {
    const { json } = await run(admin, "set_sharing_default", { default_sharing: "private" });
    expect(json.organization.defaultSharing).toBe("private");
  });

  it("refuses one it does not", async () => {
    const { res } = await run(admin, "set_sharing_default", { default_sharing: "everyone" });
    expect(res.isError).toBe(true);
  });
});

describe("get_fleet_health", () => {
  it("is managers only — it reports this install's operational capacity", async () => {
    const { res } = await run(demoted, "get_fleet_health");
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/manager/i);
  });

  it("says there is no fleet rather than probing nothing", async () => {
    // No BOT_SERVICE_URL in the test environment, so activeProvider() is the
    // demo one. The point is that it answers instead of reporting an empty
    // fleet as a fleet that is down.
    const { json } = await run(admin, "get_fleet_health");
    expect(json.provider).toBe("simulated");
    expect(json.note).toMatch(/no fleet/i);
  });
});

describe("set_my_calendar_rules", () => {
  it("says plainly when there is no calendar to configure", async () => {
    const { res } = await run(admin, "set_my_calendar_rules", { auto_join_rule: "none" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/no calendar/i);
  });

  it("sets a member's own rules without any manager role", async () => {
    await upsertCalendarConnection({
      userId: "u_member",
      orgId: ORG,
      provider: "google",
      googleEmail: "member@acme.test",
      refreshToken: "rt",
      accessToken: "at",
      tokenExpiry: "2026-12-01T00:00:00.000Z",
      autoJoin: true,
    });
    const { json } = await run(demoted, "set_my_calendar_rules", {
      auto_join_rule: "organizer_only",
      auto_share_rule: "internal",
    });
    expect(json.myCalendar).toMatchObject({ autoJoinRule: "organizer_only", autoShareRule: "internal" });
    const { json: read } = await run(demoted, "get_settings");
    expect(read.myCalendar).toMatchObject({ connected: true, autoJoinRule: "organizer_only" });
  });
});
