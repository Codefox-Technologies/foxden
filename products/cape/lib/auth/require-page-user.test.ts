import { beforeEach, describe, expect, it, vi } from "vitest";
import { signInError } from "@/app/login/errors";

/**
 * A session Codefox Admin's feed refuses is sent to the sign-in screen with the reason, so the person reads that they
 * have no access rather than seeing the form again as if their sign-in had silently done nothing.
 */

const state = vi.hoisted(() => ({ decision: { allow: true, wouldDeny: false, reason: null as string | null } }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`redirect:${path}`); } }));
// The kit consults the MCP actor before any cookie, so it stands in for a live session here.
vi.mock("@/lib/auth/actor", () => ({ actingUser: () => ({ id: "usr_1", role: "member" }) }));
vi.mock("@/lib/auth/bootstrap", () => ({ needsSetup: async () => false }));
vi.mock("@/lib/db/client", () => ({ db: {} }));
vi.mock("@/lib/access/feed", () => ({ decideAccess: async () => state.decision }));

const { requirePageUser } = await import("./require-page-user");

beforeEach(() => {
  state.decision = { allow: true, wouldDeny: false, reason: null };
});

describe("requirePageUser", () => {
  it("lets an allowed session through", async () => {
    await expect(requirePageUser()).resolves.toMatchObject({ id: "usr_1" });
  });

  it("sends a refused session to sign-in with the words for it", async () => {
    state.decision = { allow: false, wouldDeny: true, reason: "no_grant" };
    await expect(requirePageUser()).rejects.toThrow("redirect:/login?error=refused");
    expect(signInError("refused")).toMatch(/doesn't have access to Cape Calls/);
  });
});
