import { describe, expect, it } from "vitest";

/** Stage 9: with no pair secret, nothing of the Cape link answers — an apex alone switches nothing on. */
delete process.env.CAPE_FENNEC_SECRET;

describe("the Cape link, switched off", () => {
  it("the webhook and the lookup answer 503", async () => {
    const { NextRequest } = await import("next/server");
    const { POST: webhook } = await import("@/app/api/webhooks/cape/route");
    const { POST: lookup } = await import("@/app/api/integrations/cape/lookup/route");
    const req = (path: string) => new NextRequest(`http://localhost${path}`, { method: "POST", body: "{}" });
    expect((await webhook(req("/api/webhooks/cape"))).status).toBe(503);
    expect((await lookup(req("/api/integrations/cape/lookup"))).status).toBe(503);
  });
});
