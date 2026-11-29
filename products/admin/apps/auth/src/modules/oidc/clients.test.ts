import { describe, expect, it, vi } from "vitest";

vi.mock("@/config/env", () => ({ env: () => ({}) }));

const { estateClients } = await import("./clients");

/**
 * The registry is this deployment's topology. A redirect URI naming another
 * deployment's host is `redirect_uri_mismatch` on every login from this one —
 * the failure a hardcoded `*.codefox.ai` list produced on every box but ours.
 */
describe("estateClients", () => {
  it("builds each callback from the product's own origin on this deployment", () => {
    expect(
      estateClients({
        PAMPAS_ORIGIN: "https://forms.acme.io",
        CORSAC_ORIGIN: "https://sign.acme.io/",
        FENNEC_ORIGIN: "https://crm.acme.io",
        RECALL_ORIGIN: "https://meet.acme.io",
      }).map((c) => [c.id, c.redirectUris]),
    ).toEqual([
      ["pampas", ["https://forms.acme.io/api/auth/codefox/callback"]],
      ["corsac", ["https://sign.acme.io/api/auth/codefox/callback"]],
      ["fennec", ["https://crm.acme.io/api/auth/codefox/callback"]],
      ["recall", ["https://meet.acme.io/api/auth/codefox/callback"]],
    ]);
  });

  it("registers nothing for a product with no origin — unknown_client, not a guessed host", () => {
    expect(estateClients({ FENNEC_ORIGIN: "https://crm.acme.io" }).map((c) => c.id)).toEqual(["fennec"]);
    expect(estateClients({})).toEqual([]);
  });

  it("reads Arctic's origin from RECALL_ORIGIN, the registry's key — ARCTIC_ORIGIN is retired", () => {
    const [recall] = estateClients({ RECALL_ORIGIN: "https://meet.acme.io" });
    expect(recall?.redirectUris).toEqual(["https://meet.acme.io/api/auth/codefox/callback"]);
  });

  it("registers pulse on the same callback convention, from its own origin", () => {
    expect(estateClients({ PULSE_ORIGIN: "https://pulse.acme.io/" }).map((c) => [c.id, c.redirectUris])).toEqual([
      ["pulse", ["https://pulse.acme.io/api/auth/codefox/callback"]],
    ]);
  });

  it("registers Culpeo as the communications client, from COMMUNICATIONS_ORIGIN", () => {
    expect(
      estateClients({ COMMUNICATIONS_ORIGIN: "https://help.acme.io/" }).map((c) => [c.id, c.app, c.name, c.redirectUris]),
    ).toEqual([["communications", "communications", "Culpeo", ["https://help.acme.io/api/auth/codefox/callback"]]]);
  });

  it("registers Cape as the cape client, from CAPE_ORIGIN", () => {
    expect(
      estateClients({ CAPE_ORIGIN: "https://calls.acme.io/" }).map((c) => [c.id, c.app, c.name, c.redirectUris]),
    ).toEqual([["cape", "cape", "Cape Calls", ["https://calls.acme.io/api/auth/codefox/callback"]]]);
  });
});
