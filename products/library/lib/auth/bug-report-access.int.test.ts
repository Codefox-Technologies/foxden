import { describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/bug-report/route";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { createSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";

/**
 * Security review: the bug-report relay took its person from the session alone
 * (`currentUser`), so someone Foxden Admin had switched off under `enforce` could still file a
 * report as themselves. Like every other route it now goes through `routeUser`.
 */

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined) }),
}));

// Admin's feed says no for this person (an enforced revocation).
vi.mock("@/lib/access/feed", () => ({ decideAccess: async () => ({ allow: false, wouldDeny: true, reason: "grant_revoked" }) }));

describe("POST /api/bug-report", () => {
  it("refuses a session Admin's enforced decision denies", async () => {
    const org = await seedOrg();
    const person = await seedPerson(org);
    jar.set(SESSION_COOKIE, (await createSession(getDb(), person.id, {})).token);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await POST(new Request("http://localhost/api/bug-report", { method: "POST", body: "{}" }));
    expect(res.status).toBe(401);
  });
});
