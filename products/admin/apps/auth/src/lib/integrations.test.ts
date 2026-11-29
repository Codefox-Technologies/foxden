import { describe, expect, it } from "vitest";
import { STEP_FACTS } from "@codefox/shared/contracts/config-state.ts";
import { PRODUCT_LINKS } from "@codefox/shared/env/links.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { AppMirror } from "@/modules/mirror/service";
import { connectAsk, installedIntegrations, integrationHint, productsToWire } from "./integrations";

// Every link end ready, as a fully wired box reports them; `extra` adds a product's own facts.
function mirror(app: AppId, extra: { id: string; ready: boolean }[] = []): AppMirror {
  return {
    app,
    status: "ok",
    config: { items: [], links: [...PRODUCT_LINKS.map((link) => ({ id: link.id, ready: true })), ...extra] },
  } as unknown as AppMirror;
}

const signatures = (mirrors: AppMirror[]) =>
  installedIntegrations(["fennec", "corsac"], mirrors).find((i) => i.id === "signatures-crm")!.state;

describe("Signatures from a deal", () => {
  it("keeps its step while Fennec has no agreement templates chosen", () => {
    expect(signatures([mirror("fennec"), mirror("corsac")])).toBe("step");
    expect(signatures([mirror("fennec", [{ id: STEP_FACTS.fennecPaperTemplates, ready: false }]), mirror("corsac")])).toBe("step");
  });

  it("works once Fennec reports its templates chosen", () => {
    expect(signatures([mirror("fennec", [{ id: STEP_FACTS.fennecPaperTemplates, ready: true }]), mirror("corsac")])).toBe("working");
  });
});

const down = (app: AppId): AppMirror => ({ app, status: "unreachable", config: null }) as unknown as AppMirror;

describe("a link whose product is not answering", () => {
  it("says that product is not answering and asks for a restart, never a pairing", () => {
    // Pampas stopped on a test server: Website leads read "One step left" and offered Connect the products.
    const row = installedIntegrations(["pampas", "fennec"], [down("pampas"), mirror("fennec")]).find((i) => i.id === "website-leads")!;
    expect(row).toMatchObject({ state: "down", silent: "pampas" });
    const hint = integrationHint(row, (app) => (app === "pampas" ? "Pampas Forms" : app));
    expect(hint).toContain("Pampas Forms is not answering");
    expect(hint).toContain("Restarting");
    expect(hint).not.toMatch(/Connect the products|pair/i);
  });
});

describe("Connect the products", () => {
  it("names the products it restarts: those that report a link end not in place", () => {
    const corsac = mirror("corsac", [{ id: "corsac-webhook->library", ready: false }]);
    expect(productsToWire(["corsac", "library", "fennec"], [corsac, mirror("library"), mirror("fennec")])).toEqual(["corsac"]);
    expect(productsToWire(["corsac", "library"], [corsac, down("library")])).toEqual(["corsac"]);
    expect(connectAsk(["Corsac Sign", "Vulpes Library"])).toBe("Connect your products to each other?\n\nCorsac Sign and Vulpes Library restart, and are back in a minute or two.");
    expect(connectAsk(["Corsac Sign"])).toContain("Corsac Sign restarts, and is back");
  });
});
