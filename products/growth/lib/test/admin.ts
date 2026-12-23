/**
 * Foxden Admin, as Growth sees it, for the integration tests of a connected Growth, with Admin's rule that linking an
 * identity which holds a live grant re-emits the grant against Growth's user id before it answers.
 */
import type { AssertionClient } from "@codefox/shared/assertions/types.ts";
import { answers, refuse } from "@codefox/shared/suite/door.ts";
import { SUITE_CALL_PATH } from "@codefox/shared/suite/message.ts";
import { accessChanges, peopleRead, workspaceRead } from "@codefox/shared/suite/to-admin-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";

export const ADMIN_ORIGIN = "https://admin.growth.test";
export const FEED_SECRET = "growth-connected-feed-secret-0123456789abcdef";

type Entry = Record<string, unknown> & { cursor: string; identityId: string; externalUserId: string };
const cursor = (n: number) => String(n).padStart(20, "0");

export const admin = {
  feed: [] as Entry[],
  live: new Map<string, string>(),
  links: new Map<string, string>(),
  next: 70,
  signingIn: { sub: "", email: "", role: "member" },
  /** What the workspace profile answers, or null for an Admin with nothing to say (404). */
  workspace: null as Record<string, unknown> | null,
  /** Who may open Growth, or null for an Admin that does not say. */
  people: null as Record<string, unknown> | null,
  reset() {
    this.workspace = null;
    this.people = null;
    this.feed = [];
    this.live = new Map();
    this.links = new Map();
    this.next = 70;
  },
  grant(identityId: string, role = "member") {
    this.live.set(identityId, role);
    this.feed.push(granted(identityId, this.links.get(identityId) ?? `unlinked:${identityId}`, role));
  },
};

function granted(identityId: string, externalUserId: string, role: string): Entry {
  return {
    kind: "granted",
    id: `grt_${admin.next}`,
    cursor: cursor(admin.next++),
    orgId: "org_growth_test",
    identityId,
    app: "growth",
    externalUserId,
    grantedAt: "2026-11-30T09:00:00.000Z",
    role,
    expiresAt: null,
  };
}

export function fakeAssertionClient(): AssertionClient {
  return {
    redeem: async () => ({
      ok: true,
      expiresIn: 60,
      claims: {
        iss: ADMIN_ORIGIN,
        aud: "growth",
        sub: admin.signingIn.sub,
        exp: Math.floor(Date.now() / 1000) + 60,
        iat: Math.floor(Date.now() / 1000),
        jti: `jti-${Math.random()}`,
        email: admin.signingIn.email,
        name: null,
        orgId: "org_growth_test",
        app_user_id: null,
        app_role: admin.signingIn.role,
        grants: [],
        sid: `sid-${admin.signingIn.sub}`,
      },
    }),
    verify: async () => ({ ok: false, code: "malformed" }),
    reportLink: async ({ identityId, externalUserId }: { identityId: string; externalUserId: string }) => {
      if (!admin.links.has(identityId)) {
        admin.links.set(identityId, externalUserId);
        const role = admin.live.get(identityId);
        if (role) admin.feed.push(granted(identityId, externalUserId, role));
      }
      return { ok: true };
    },
  } as AssertionClient;
}

const door = standInDoor("management", FEED_SECRET, [
  answers(accessChanges, ({ since }) => {
    const entries = admin.feed.filter((e) => e.cursor > since);
    return { entries, nextCursor: entries.at(-1)?.cursor ?? since, servedAt: new Date().toISOString() } as never;
  }),
  answers(workspaceRead, () => (admin.workspace as never) ?? refuse("no_workspace", 404)),
  answers(peopleRead, () => (admin.people as never) ?? refuse("not_here", 404)),
]);

export async function adminFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.origin !== ADMIN_ORIGIN) throw new Error(`unexpected fetch ${url}`);
  if (url.pathname === SUITE_CALL_PATH) return door(input, init);
  if (url.pathname === "/api/health") return Response.json({ ok: true });
  return new Response("not here", { status: 404 });
}
