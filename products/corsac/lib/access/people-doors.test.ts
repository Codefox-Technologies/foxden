import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiKeyRow } from "@/lib/api/keys";

/**
 * Every People door refuses while Codefox Admin manages people
 * (PEOPLE_MANAGED_BY=admin): the Settings → People server actions and the two
 * MCP tools that change a person. The tools stay listed (the MCP contract); they
 * answer with the refusal and write nothing. Unset, each door reaches its service.
 */

const REFUSAL =
  "People, their roles and their access are managed in Foxden Admin, at https://admin.example.test/people. Make the change there.";
const managed = vi.hoisted(() => ({ refusal: null as string | null }));
vi.mock("@/lib/access/people-from-admin", () => ({ peopleChangeRefusalText: () => managed.refusal }));

// The admin-key check reads the key's owner: always an active admin here.
const owner = [{ role: "admin", deactivatedAt: null }];
const chain = { from: () => chain, where: () => chain, limit: async () => owner };
vi.mock("@/lib/db/client", () => ({ db: { select: () => chain }, sql: {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth/require-page-user", () => ({ requireAdminActionUser: async () => ({ id: "usr_admin", name: "A" }) }));
const services = vi.hoisted(() => ({
  setUserRole: vi.fn(async (_db: unknown, id: string) => ({ id, deactivatedAt: null })),
  setUserActive: vi.fn(async (_db: unknown, id: string) => ({ id, deactivatedAt: null })),
  revokeInvite: vi.fn(async () => {}),
}));
vi.mock("@/lib/auth/roles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/roles")>()),
  setUserRole: services.setUserRole,
  setUserActive: services.setUserActive,
}));
vi.mock("@/lib/auth/invite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/invite")>()),
  revokeInvite: services.revokeInvite,
}));

const { callTool } = await import("@/lib/mcp/tools");
const actions = await import("@/app/(dashboard)/settings/actions");

const key: ApiKeyRow = {
  id: "key_people",
  label: "people",
  digestSha256: "0".repeat(64),
  createdBy: "usr_admin",
  scope: "full",
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
};

const text = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text ?? "").join("");

afterEach(() => {
  managed.refusal = null;
  for (const fn of Object.values(services)) fn.mockClear();
});

describe("while Codefox Admin manages people", () => {
  it("refuses every Settings → People action and writes nothing", async () => {
    managed.refusal = REFUSAL;
    const form = new FormData();
    form.set("email", "new@corsac.test");
    expect(await actions.inviteUserAction({}, form)).toEqual({ error: REFUSAL });
    expect(await actions.revokeInviteAction("inv_1")).toEqual({ error: REFUSAL });
    expect(await actions.setUserRoleAction("usr_1", "admin")).toEqual({ error: REFUSAL });
    expect(await actions.setUserActiveAction("usr_1", false)).toEqual({ error: REFUSAL });
    expect(services.setUserRole).not.toHaveBeenCalled();
    expect(services.setUserActive).not.toHaveBeenCalled();
    expect(services.revokeInvite).not.toHaveBeenCalled();
  });

  it("answers set_user_active and revoke_invite with the refusal and writes nothing", async () => {
    managed.refusal = REFUSAL;
    const active = await callTool(key, "set_user_active", { user_id: "usr_1", active: false });
    expect(active.isError).toBe(true);
    expect(text(active)).toContain(REFUSAL);
    const revoke = await callTool(key, "revoke_invite", { invite_id: "inv_1" });
    expect(revoke.isError).toBe(true);
    expect(text(revoke)).toContain(REFUSAL);
    expect(services.setUserActive).not.toHaveBeenCalled();
    expect(services.revokeInvite).not.toHaveBeenCalled();
  });
});

describe("while Corsac manages its own people", () => {
  it("lets the role and activation doors through to their services", async () => {
    expect(await actions.setUserRoleAction("usr_1", "admin")).toEqual({ ok: true });
    expect(await actions.setUserActiveAction("usr_1", false)).toEqual({ ok: true });
    const active = await callTool(key, "set_user_active", { user_id: "usr_1", active: true });
    expect(active.isError).toBeFalsy();
    expect(services.setUserRole).toHaveBeenCalledOnce();
    expect(services.setUserActive).toHaveBeenCalledTimes(2);
  });
});
