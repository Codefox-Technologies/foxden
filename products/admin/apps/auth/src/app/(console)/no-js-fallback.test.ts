import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * ADMIN-9: the console's essential mutations must still be reachable, and
 * still confirmed, in a browser that runs no scripts (PRODUCT.md, principle 5).
 *
 * These pin the three things that made that true, on the server-rendered HTML
 * a script-less browser actually receives — which is the only HTML it ever
 * gets. The full click-through (Playwright, `javaScriptEnabled: false`) is in
 * the PR that added this file; what can regress silently is here.
 */

const setAppRole = vi.fn(async () => ({ outcome: "granted" as const, previousRole: null }));
const revokeApp = vi.fn(async () => undefined);

vi.mock("server-only", () => ({}));
vi.mock("@/db/client", () => ({ db: {}, sql: {} }));
vi.mock("@/lib/session", () => ({
  requireOwner: async () => ({ identityId: "idt_owner", role: "owner" }),
  requireAdmin: async () => ({ identityId: "idt_owner", role: "owner" }),
}));
// No demo door in this environment: nobody here is the demo's visitor.
vi.mock("@/modules/signin/demo-door", () => ({ isDemoVisitor: () => false, DEMO_KEEPS_OFF: "" }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));
vi.mock("@/modules/grants/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/grants/service")>()),
  setAppRole,
  revokeApp,
  grantsForIdentity: async () => [{ app: "recall", role: "member" }],
}));
vi.mock("@/modules/mirror/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/mirror/service")>();
  // No product to probe here: every product reads as one that only seeds the role.
  return { ...actual, roleScope: async () => ({ follows: false, text: actual.ROLE_SCOPE }) };
});
vi.mock("@/modules/provision/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/provision/service")>()),
  inviteIntoProduct: async () => ({ app: "recall", status: "not_configured" }),
}));

describe("a person's access, saved in one go", () => {
  // The first import of the actions module takes over five seconds under a
  // full parallel run, which timed the first test out (on main too).
  beforeAll(async () => {
    await import("./actions");
  }, 30_000);
  beforeEach(() => {
    setAppRole.mockClear();
    revokeApp.mockClear();
  });

  function form(fields: Record<string, string>): FormData {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.set(key, value);
    return data;
  }

  it("writes only the levels that differ from what the person holds", async () => {
    const { savePersonAccessAction } = await import("./actions");
    // They hold recall:member (the mock below). The form posts every row, as it does with scripts off.
    const state = await savePersonAccessAction({}, form({ identityId: "idt_alex", "level:recall": "member", "level:corsac": "admin" }));
    expect(state.error).toBeUndefined();
    expect(setAppRole).toHaveBeenCalledTimes(1);
    expect(setAppRole).toHaveBeenCalledWith({}, expect.objectContaining({ identityId: "idt_alex", app: "corsac", role: "admin" }));
    expect(revokeApp).not.toHaveBeenCalled();
  });

  it("an empty level takes the product away", async () => {
    const { savePersonAccessAction } = await import("./actions");
    await savePersonAccessAction({}, form({ identityId: "idt_alex", "level:recall": "" }));
    expect(revokeApp).toHaveBeenCalledWith({}, expect.objectContaining({ identityId: "idt_alex", app: "recall", reason: "grant_revoked" }));
    expect(setAppRole).not.toHaveBeenCalled();
  });

  it("says so when nothing changed, and writes nothing", async () => {
    const { savePersonAccessAction } = await import("./actions");
    const state = await savePersonAccessAction({}, form({ identityId: "idt_alex", "level:recall": "member" }));
    expect(state.notice ?? state.ok).toBeDefined();
    expect(setAppRole).not.toHaveBeenCalled();
    expect(revokeApp).not.toHaveBeenCalled();
  });

  it("refuses a product id it does not know", async () => {
    const { savePersonAccessAction } = await import("./actions");
    const state = await savePersonAccessAction({}, form({ identityId: "idt_alex", "level:nothing": "admin" }));
    expect(state.error).toBe("That is not a product on this server.");
    expect(setAppRole).not.toHaveBeenCalled();
  });
});

describe("a confirmed action without scripts", () => {
  const action = async () => ({});

  // The first import of the action form, inside this test, loads the console's UI modules: past 5 s on a busy laptop.
  it("renders a required confirmation checkbox inside <noscript>", async () => {
    const { ActionForm } = await import("@/components/action-form");
    const html = renderToString(
      createElement(ActionForm, {
        action,
        submitLabel: "Suspend",
        confirm: "Suspend alex@acme.com?\n\nThis revokes every grant they hold.",
      }),
    );
    const noscript = html.match(/<noscript>([\s\S]*?)<\/noscript>/)?.[1] ?? "";
    const checkbox = noscript.match(/<input[^>]*>/)?.[0] ?? "";
    expect(checkbox).toContain('type="checkbox"');
    expect(checkbox).toContain('name="confirmed"');
    expect(checkbox).toMatch(/\srequired[=\s/>]/);
    expect(noscript).toContain("Suspend alex@acme.com?");
    expect(noscript).toContain("This revokes every grant they hold.");
  }, 30_000);

  it("adds nothing to a form that asks no question", async () => {
    const { ActionForm } = await import("@/components/action-form");
    const html = renderToString(createElement(ActionForm, { action, submitLabel: "Save changes" }));
    expect(html).not.toContain("<noscript>");
  });
});
