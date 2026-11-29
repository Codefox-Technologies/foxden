import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createApiKey, verifyBearer } from "@/lib/api/keys";
import { db } from "@/lib/db/client";
import { apiKeys, auditEvents, instanceFonts, themePresets, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { putObject } from "@/lib/storage";
import { resetDb } from "@/lib/test/db";
import { handleMcpMessage, type McpKeyCtx, type McpToolResult } from "./server";
import { callTool, pampasToolset } from "./tools";

/**
 * delete_theme_preset, remove_font and revoke_api_key against a scratch
 * database: the happy path, the guard their dashboard action applies (admin
 * for fonts and keys, anyone for presets), and, through the real dispatch,
 * the confirmation refusal. Their three id sources (list_theme_presets,
 * list_fonts, list_api_keys) carry the same guards and never a stored file
 * path or a key digest. The confirm refusal for every destructive
 * tool is also pinned without a database in tools.contract.test.ts.
 */

const text = (r: McpToolResult) => r.content.map((c) => c.text).join("\n");

async function keyFor(role: "admin" | "member") {
  const userId = newId("usr");
  await db.insert(users).values({ id: userId, email: `${userId}@example.test`, name: role, passwordHash: "x", role });
  const { key } = await createApiKey(db, { label: `lifecycle-${role}`, createdBy: userId, scope: "readwrite" });
  const verified = await verifyBearer(db, key);
  if (!verified.ok) throw new Error("fresh key did not verify");
  return { ctx: { key: verified.key } as McpKeyCtx, plaintext: key };
}

let admin: Awaited<ReturnType<typeof keyFor>>;
let member: Awaited<ReturnType<typeof keyFor>>;

beforeEach(async () => {
  await resetDb();
  admin = await keyFor("admin");
  member = await keyFor("member");
});

describe("delete_theme_preset", () => {
  it("deletes a preset for any readwrite key, audited to the key; unknown ids are not found", async () => {
    const id = newId("tpr");
    await db.insert(themePresets).values({ id, name: "Dusk", theme: {}, createdBy: admin.ctx.key.createdBy });

    const ok = await callTool(member.ctx, "delete_theme_preset", { presetId: id });
    expect(ok.isError).toBeUndefined();
    expect(await db.select().from(themePresets).where(eq(themePresets.id, id))).toHaveLength(0);
    const [audit] = await db.select().from(auditEvents).where(eq(auditEvents.action, "theme_preset.delete"));
    expect(audit).toMatchObject({ actorType: "mcp", actorId: member.ctx.key.createdBy, targetId: id });

    expect(text(await callTool(member.ctx, "delete_theme_preset", { presetId: id }))).toContain("Theme preset not found");
    expect(text(await callTool(member.ctx, "delete_theme_preset", { presetId: "../x" }))).toContain("Theme preset not found");
  });
});

describe("remove_font", () => {
  it("is refused for a member; removes the font for a manager", async () => {
    const id = newId("fnt");
    const file = `fonts/${id}/400.woff2`;
    await db.insert(instanceFonts).values({ id, family: `Sora ${id}`, weights: [400], files: [{ weight: 400, file }], license: "OFL" });
    await putObject(file, Buffer.from("wOF2"));

    const refused = await callTool(member.ctx, "remove_font", { fontId: id });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("managers only");
    expect(await db.select().from(instanceFonts).where(eq(instanceFonts.id, id))).toHaveLength(1);

    const ok = await callTool(admin.ctx, "remove_font", { fontId: id });
    expect(JSON.parse(text(ok))).toEqual({ ok: true, family: `Sora ${id}` });
    expect(await db.select().from(instanceFonts).where(eq(instanceFonts.id, id))).toHaveLength(0);
    expect(text(await callTool(admin.ctx, "remove_font", { fontId: id }))).toContain("Font not found");
  });
});

describe("revoke_api_key", () => {
  it("is refused for a member; a manager's revoke stamps revokedAt, audits, and the key stops verifying", async () => {
    const { id, key } = await createApiKey(db, { label: "victim", createdBy: member.ctx.key.createdBy, scope: "read" });

    expect(text(await callTool(member.ctx, "revoke_api_key", { keyId: id }))).toContain("managers only");
    expect((await verifyBearer(db, key)).ok).toBe(true);

    expect((await callTool(admin.ctx, "revoke_api_key", { keyId: id })).isError).toBeUndefined();
    expect(await verifyBearer(db, key)).toEqual({ ok: false, cause: "revoked" });
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
    expect(row!.revokedAt).toBeInstanceOf(Date);
    const [audit] = await db.select().from(auditEvents).where(eq(auditEvents.action, "api_key.revoke"));
    expect(audit).toMatchObject({ actorType: "mcp", actorId: admin.ctx.key.createdBy, targetId: id });

    expect(text(await callTool(admin.ctx, "revoke_api_key", { keyId: id }))).toContain("No live API key");
  });

  it("through the real dispatch: refused until confirm repeats the keyId, then revoked", async () => {
    const { id, key } = await createApiKey(db, { label: "victim", createdBy: member.ctx.key.createdBy, scope: "read" });
    const call = async (args: Record<string, unknown>) => {
      const res = await handleMcpMessage(
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "revoke_api_key", arguments: args } },
        admin.ctx,
        pampasToolset,
      );
      return res?.result as McpToolResult;
    };

    const unconfirmed = await call({ keyId: id });
    expect(unconfirmed.isError).toBe(true);
    expect(text(unconfirmed)).toBe(`Confirmation required: call again with confirm set to "${id}".`);
    expect((await verifyBearer(db, key)).ok).toBe(true);

    expect((await call({ keyId: id, confirm: id })).isError).toBeUndefined();
    expect((await verifyBearer(db, key)).ok).toBe(false);
  });
});

describe("the id sources: list_theme_presets, list_fonts, list_api_keys", () => {
  it("list_theme_presets is any key's; it names the preset and never its creator", async () => {
    const id = newId("tpr");
    await db.insert(themePresets).values({ id, name: "Dusk", theme: { accent: "#112233" }, createdBy: admin.ctx.key.createdBy });
    const res = await callTool(member.ctx, "list_theme_presets", {});
    expect(res.isError).toBeUndefined();
    const { presets } = JSON.parse(text(res)) as { presets: Array<Record<string, unknown>> };
    expect(presets).toEqual([{ id, name: "Dusk", theme: { accent: "#112233" }, createdAt: expect.any(String) }]);
  });

  it("list_fonts is managers only and never serializes the stored files", async () => {
    const id = newId("fnt");
    const file = `fonts/${id}/400.woff2`;
    await db.insert(instanceFonts).values({ id, family: `Sora ${id}`, weights: [400], files: [{ weight: 400, file }], license: "OFL" });

    const refused = await callTool(member.ctx, "list_fonts", {});
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("managers only");

    const ok = await callTool(admin.ctx, "list_fonts", {});
    expect(ok.isError).toBeUndefined();
    const { fonts } = JSON.parse(text(ok)) as { fonts: Array<Record<string, unknown>> };
    expect(fonts).toEqual([{ id, family: `Sora ${id}`, weights: [400], license: "OFL", downloadedAt: expect.any(String) }]);
    expect(JSON.stringify(ok)).not.toContain(file);
  });

  it("list_api_keys is managers only and never carries a key or its digest", async () => {
    expect(text(await callTool(member.ctx, "list_api_keys", {}))).toContain("managers only");

    const res = await callTool(admin.ctx, "list_api_keys", {});
    expect(res.isError).toBeUndefined();
    const { keys } = JSON.parse(text(res)) as { keys: Array<Record<string, unknown>> };
    expect(keys.map((k) => k.id).sort()).toEqual([admin.ctx.key.id, member.ctx.key.id].sort());
    expect(keys.find((k) => k.id === admin.ctx.key.id)).toMatchObject({ scope: "readwrite", revokedAt: null });
    const wire = JSON.stringify(res);
    expect(wire).not.toContain("digest");
    for (const k of [admin, member]) {
      expect(wire).not.toContain(k.ctx.key.digestSha256);
      expect(wire).not.toContain(k.plaintext);
    }
  });
});

describe("the destructive budget counts things destroyed, not attempts", () => {
  it("a run of misses spends nothing — the next real delete still goes through", async () => {
    // 25 misses: more than the whole 20/h bucket, had each drawn a token.
    for (let i = 0; i < 25; i++) {
      expect(text(await callTool(member.ctx, "delete_theme_preset", { presetId: newId("tpr") }))).toContain("Theme preset not found");
    }
    const id = newId("tpr");
    await db.insert(themePresets).values({ id, name: "Kept budget", theme: {}, createdBy: admin.ctx.key.createdBy });
    expect((await callTool(member.ctx, "delete_theme_preset", { presetId: id })).isError).toBeUndefined();
  });
});
