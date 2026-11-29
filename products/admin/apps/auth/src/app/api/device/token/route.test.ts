import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PollResult } from "@/modules/device/service";

const poll = vi.fn<() => Promise<PollResult>>();
vi.mock("@/modules/device/service", () => ({ poll: () => poll() }));
vi.mock("@/db/client", () => ({ db: {} }));

const { POST } = await import("./route");

let ip = 0;
function post(body: unknown): Promise<Response> {
  ip += 1;
  return POST(
    new Request("https://admin.example.com/api/device/token", {
      method: "POST",
      headers: { "x-forwarded-for": `10.1.0.${ip % 250}` },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

beforeEach(() => poll.mockReset());

/**
 * The vocabulary IS the contract — RFC 8628 §3.5. A client (ours today,
 * somebody's library tomorrow) branches on these exact strings, so each one is
 * pinned rather than assumed.
 */
describe("POST /api/device/token", () => {
  it("maps a pending approval to authorization_pending", async () => {
    poll.mockResolvedValue({ status: "pending" });
    const res = await post({ device_code: "d" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "authorization_pending" });
  });

  it("maps an over-eager poll to slow_down", async () => {
    poll.mockResolvedValue({ status: "slow_down" });
    expect(await (await post({ device_code: "d" })).json()).toEqual({ error: "slow_down" });
  });

  it("maps a denial to access_denied", async () => {
    poll.mockResolvedValue({ status: "denied" });
    expect(await (await post({ device_code: "d" })).json()).toEqual({ error: "access_denied" });
  });

  it("maps an unknown or expired code to expired_token — the same answer for both", async () => {
    poll.mockResolvedValue({ status: "expired" });
    expect(await (await post({ device_code: "d" })).json()).toEqual({ error: "expired_token" });
  });

  it("returns the token, uncached, once issued", async () => {
    const expiresAt = new Date(Date.now() + 30 * 24 * 3600 * 1000);
    poll.mockResolvedValue({
      status: "issued",
      token: "cli-token",
      identityId: "idn_1",
      email: "ty@codefox.ai",
      expiresAt,
    });
    const res = await post({ device_code: "d" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.access_token).toBe("cli-token");
    expect(body.token_type).toBe("Bearer");
    expect(body.expires_in).toBeGreaterThan(0);
    expect(body.identity).toEqual({ id: "idn_1", email: "ty@codefox.ai" });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("rejects malformed bodies before touching the database", async () => {
    expect((await post("not json")).status).toBe(400);
    expect((await post({})).status).toBe(400);
    expect((await post({ device_code: 7 })).status).toBe(400);
    expect(poll).not.toHaveBeenCalled();
  });
});
