import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * FNC-111: the CloudTalk token can be changed without losing a call.
 *
 * CloudTalk cannot sign its requests, so the header token is the whole of its
 * authentication, and a call refused with 401 is never stored — nothing could
 * replay it. Changing the token is two edits in two places (the box and
 * CloudTalk's automation) that cannot land at the same instant. The retiring
 * token is therefore accepted beside the new one until CloudTalk has switched.
 */

const recordWebhookDelivery = vi.fn();
vi.mock("@/db/client", () => ({
  db: { transaction: (fn: (tx: unknown) => unknown) => fn({}) },
}));
vi.mock("@/modules/capture/service", () => ({
  recordWebhookDelivery: (...args: unknown[]) => recordWebhookDelivery(...args),
}));

const CURRENT = "ctwh_current_0123456789abcdef";
const PREVIOUS = "ctwh_previous_0123456789abcdef";

async function post(env: { current?: string; previous?: string }, token: string | null) {
  if (env.current) process.env.CLOUDTALK_WEBHOOK_TOKEN = env.current;
  if (env.previous) process.env.CLOUDTALK_WEBHOOK_TOKEN_PREVIOUS = env.previous;
  vi.resetModules(); // env() caches
  const { POST } = await import("./route");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers["x-cloudtalk-token"] = token;
  const res = await POST(
    new NextRequest("http://localhost/api/webhooks/cloudtalk", {
      method: "POST",
      headers,
      body: JSON.stringify({ call_id: 4242, direction: "incoming" }),
    }),
  );
  return res.status;
}

describe("POST /api/webhooks/cloudtalk", () => {
  beforeEach(() => {
    process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    // Each case sets exactly what it names, whatever the shell exported.
    delete process.env.CLOUDTALK_WEBHOOK_TOKEN;
    delete process.env.CLOUDTALK_WEBHOOK_TOKEN_PREVIOUS;
    recordWebhookDelivery.mockReset().mockResolvedValue("whd_1");
  });

  afterEach(() => {
    delete process.env.CLOUDTALK_WEBHOOK_TOKEN;
    delete process.env.CLOUDTALK_WEBHOOK_TOKEN_PREVIOUS;
  });

  it("takes the current token, and refuses any other or none", async () => {
    expect(await post({ current: CURRENT }, CURRENT)).toBe(202);
    expect(await post({ current: CURRENT }, PREVIOUS)).toBe(401);
    expect(await post({ current: CURRENT }, null)).toBe(401);
    expect(recordWebhookDelivery).toHaveBeenCalledTimes(1);
  });

  it("takes both tokens while a rotation is under way", async () => {
    expect(await post({ current: CURRENT, previous: PREVIOUS }, CURRENT)).toBe(202);
    expect(await post({ current: CURRENT, previous: PREVIOUS }, PREVIOUS)).toBe(202);
    expect(await post({ current: CURRENT, previous: PREVIOUS }, "ctwh_someone_else_0123456789")).toBe(401);
    expect(recordWebhookDelivery).toHaveBeenCalledTimes(2);
  });

  // The retiring token must not turn on an endpoint the operator switched off.
  it("stays off with only the retiring token set", async () => {
    expect(await post({ previous: PREVIOUS }, PREVIOUS)).toBe(503);
    expect(recordWebhookDelivery).not.toHaveBeenCalled();
  });
});
