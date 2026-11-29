import { beforeEach, describe, expect, it, vi } from "vitest";

const mirror = vi.hoisted(() => ({ readAppMirror: vi.fn() }));
vi.mock("@/modules/mirror/service", () => mirror);
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/modules/llm/keys", () => ({ loadStoredProviderKeys: async () => new Map() }));
vi.mock("@/config/env", () => ({ configuredProviders: () => [], emailSignInConfig: () => null }));
vi.mock("@/modules/llm/readiness", () => ({ loadSuiteReadiness: async () => [] }));

import { readSetup } from "./service";

beforeEach(() => mirror.readAppMirror.mockReset());

describe("readSetup", () => {
  it("leaves out a row the product does not use, though an older build still reports it (FL-25: Cape's email)", async () => {
    mirror.readAppMirror.mockResolvedValue({
      app: "cape", status: "ok", detail: null,
      config: { items: [{ id: "email", status: "missing" }, { id: "calls", status: "missing" }] },
    });
    const [, cape] = await readSetup({ CODEFOX_SUITE: "cape,management" });
    expect(cape!.lines.map((l) => l.label)).toEqual(["Calls"]);
  });

  it("sends Admin's own gaps to the console's pages, never to a command (FL-25)", async () => {
    const [admin] = await readSetup({ CODEFOX_SUITE: "management" });
    const fixes = admin!.lines.flatMap((l) => [l.fix ?? "", l.turnsOff ?? ""]);
    for (const text of fixes) expect(text).not.toMatch(/foxden |GOOGLE_CLIENT_ID/);
    expect(admin!.lines.find((l) => l.label === "Sign-in")?.fix).toContain("Server › Connections");
    expect(admin!.lines.find((l) => l.label === "AI")?.fix).toContain("AI providers");
  });
});
