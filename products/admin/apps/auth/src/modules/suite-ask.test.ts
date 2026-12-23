import { afterEach, expect, it, vi } from "vitest";
import { chassisAdminRoutes } from "@codefox/shared/http/admin-routes.ts";
import { doNotContactRead, updateInstall } from "@codefox/shared/suite/admin-messages.ts";
import { SUITE_CALL_PATH } from "@codefox/shared/suite/message.ts";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://nobody:nobody@127.0.0.1:9/none_test";
  process.env.APP_SECRET ??= "suite-ask-test-secret-0123456789abcdef";
  process.env.HOME_ORG_ID ??= "org_test";
});
vi.mock("server-only", () => ({}));

const { askProduct } = await import("./suite-ask");
const { readHoldings, askHandOver } = await import("./hand-over/service");
const outside = await import("./outside-shares/service");
const refusals = await import("./do-not-contact/service");
const { sendMemberInvitation } = await import("./provision/service");

const SECRET = "fennec-feed-secret-0123456789abcdef";

/** `asked` is every path Admin called; `session` answers them all for a build from before the door. */
function fennec(origin: string, session?: () => Response) {
  const asked: string[] = [];
  const did: string[] = [];
  const routes = chassisAdminRoutes("fennec", {
    secret: () => SECRET,
    handOver: {
      holdings: async (person) => (person === "u1" ? { person: "on", holdings: [{ kind: "deals", count: 2, private: 0, left: null }] } : null),
      handOver: async ({ to }) => (did.push(`moved to ${to}`), [{ kind: "deals", moved: 2, private: 0, left: 0, reason: null }]),
    },
    outsideShares: { read: async () => ({ entries: [], total: 0 }), stop: async ({ id, by }) => (did.push(`stopped ${id} for ${by.email}`), "stopped") },
    doNotContact: async () => ({ entries: [], total: 0, unlisted: [] }),
    members: async ({ email }) => (did.push(`invited ${email}`), { status: "invited", externalUserId: null }),
  });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const request = new Request(url, init);
    const { pathname } = new URL(url);
    asked.push(pathname);
    return session ? session() : routes.door(request);
  });
  return { peer: { origin, secret: SECRET }, asked, did };
}
afterEach(() => vi.unstubAllGlobals());

const by = { email: "owner@example.com", name: null };
const invitation = { v: 1 as const, app: "fennec" as const, identityId: "idn_1", email: "Ada@example.com", name: null, role: "member" };

it("answers everything Admin asks, through its door alone", async () => {
  const { peer, asked, did } = fennec("https://door.test");
  expect(await readHoldings("fennec", "u1", peer)).toMatchObject({ answer: { person: "on", holdings: [{ count: 2 }] } });
  expect(await readHoldings("fennec", "u9", peer)).toEqual({ app: "fennec", notRead: "no_account" });
  expect(await askHandOver("fennec", { person: "u1", to: "u2", by: null }, peer)).toMatchObject({ moved: [{ moved: 2 }] });
  expect(await askHandOver("fennec", { person: "u1", to: "u1", by: null }, peer)).toEqual({ app: "fennec", notMoved: "unknown_receiver" });
  expect(await outside.readProduct("fennec", peer)).toMatchObject({ answer: { total: 0 } });
  expect(await outside.stopSharedOutside({ app: "fennec", kind: "partner_access", id: "p1", by }, peer)).toBe("stopped");
  expect(await refusals.readProduct("fennec", peer)).toMatchObject({ answer: { total: 0 } });
  expect(await sendMemberInvitation({ ...peer, invitation })).toEqual({ status: "answered", result: { status: "invited", externalUserId: null } });
  expect(did).toEqual(["moved to u2", "stopped p1 for owner@example.com", "invited ada@example.com"]);
  expect(new Set(asked)).toEqual(new Set([SUITE_CALL_PATH]));
});

it.each([
  ["has no such address", () => new Response("<html>", { status: 404 })],
  ["sends it to its sign-in page", () => new Response(null, { status: 307, headers: { location: "/signin" } })],
])("a product from before the door, which %s, is said to be too old, and is only asked elsewhere to update", async (_, session) => {
  const { peer, asked } = fennec("https://older.test", session);
  expect(await readHoldings("fennec", "u1", peer)).toEqual({ app: "fennec", notRead: "too_old" });
  expect(await askHandOver("fennec", { person: "u1", to: "u2", by: null }, peer)).toEqual({ app: "fennec", notMoved: "too_old" });
  expect(await outside.readProduct("fennec", peer)).toEqual({ app: "fennec", notRead: "too_old" });
  expect(await refusals.readProduct("fennec", peer)).toEqual({ app: "fennec", notRead: "too_old" });
  expect(await sendMemberInvitation({ ...peer, invitation })).toEqual({ status: "not_supported" });
  expect(new Set(asked)).toEqual(new Set([SUITE_CALL_PATH]));
  asked.length = 0;
  await askProduct({ app: "fennec", ...peer }, updateInstall, {}, 1_000, { older: () => ({ url: `${peer.origin}/api/admin/update`, init: { method: "POST" } }) });
  expect(asked).toEqual([SUITE_CALL_PATH, "/api/admin/update"]);
});

it("a call that failed on the way is not made again at the older address, since it may have been done", async () => {
  const older = vi.fn(() => ({ url: "https://slow.test/api/admin/update" }));
  const send = vi.fn(async () => new Response("gateway timeout", { status: 504 }));
  const response = await askProduct({ app: "fennec", origin: "https://slow.test", secret: SECRET }, updateInstall, {}, 1_000, { older, fetchImpl: send as typeof fetch });
  expect([response.status, send.mock.calls.length, older.mock.calls.length]).toEqual([504, 1, 0]);
});

it("a product that refuses the secret is not asked again another way", async () => {
  const { peer, asked } = fennec("https://secret.test");
  const response = await askProduct({ app: "fennec", ...peer, secret: "another-secret-0123456789abcdef-0123" }, doNotContactRead, {}, 1_000, { older: () => ({ url: "https://secret.test/api/admin/update" }) });
  expect([response.status, asked]).toEqual([401, [SUITE_CALL_PATH]]);
});
