import { beforeEach, describe, expect, it, vi } from "vitest";
import { signBody, SIGNATURE_HEADER } from "@codefox/shared/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";

/**
 * What puts Cape in Codefox Admin's Suite panel. The console signs
 * `<timestamp>.<path>` with Cape's feed secret (`readAppMirror` in
 * products/admin/apps/auth/src/modules/mirror/service.ts); anything else is
 * refused, and an instance with no secret answers nothing at all.
 */

const SECRET = "cape-feed-secret-for-the-mirror-test-0123";
const URL_ = "https://calls.test/api/admin/mirror";

const state = vi.hoisted(() => ({ configured: true }));

vi.mock("@/lib/access/feed", () => ({
  accessFeedConfigured: () => state.configured,
  accessCursor: () => "42",
  enforcementMode: () => "shadow",
}));
vi.mock("@/lib/config/env", () => ({ env: () => ({ CODEFOX_AUTH_FEED_SECRET: SECRET }) }));
vi.mock("@/lib/db/client", () => ({
  db: {
    select: () => ({
      from: async () => [
        { id: "usr_a", role: "admin" },
        { id: "usr_b", role: "member" },
      ],
    }),
  },
}));

import { GET } from "./route";

function signed(secret = SECRET, at = Math.floor(Date.now() / 1000)) {
  const timestamp = String(at);
  return new Request(URL_, {
    headers: { [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: signBody(`${timestamp}./api/admin/mirror`, secret) },
  });
}

beforeEach(() => {
  state.configured = true;
});

describe("GET /api/admin/mirror", () => {
  it("answers the console with Cape's users, cursor, mode and own roles", async () => {
    const res = await GET(signed());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      app: "cape",
      users: 2,
      feedCursor: "42",
      enforcement: "shadow",
      roles: { usr_a: "admin", usr_b: "member" },
      config: { items: expect.any(Array), links: expect.any(Array) },
      // What this process holds and how long it has been up (`mirrorProcess`), for Admin's dashboard.
      process: { memoryBytes: expect.any(Number), upSeconds: expect.any(Number) },
    });
  });

  it("refuses a signature made with any other secret", async () => {
    expect((await GET(signed("not-the-cape-secret-0123456789abcdef"))).status).toBe(401);
  });

  it("refuses an unsigned or stale request", async () => {
    expect((await GET(new Request(URL_))).status).toBe(401);
    expect((await GET(signed(SECRET, Math.floor(Date.now() / 1000) - 3600))).status).toBe(401);
  });

  it("is not there at all when the feed is not configured", async () => {
    state.configured = false;
    expect((await GET(signed())).status).toBe(404);
  });
});
