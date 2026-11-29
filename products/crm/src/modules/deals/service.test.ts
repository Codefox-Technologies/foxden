import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * `wonRefusal` with Pulse configured and without. Only Pulse's won event needs
 * the agreed start date, so an instance with no Pulse must not ask for one;
 * with Pulse, the refusals and their order are what every surface shows.
 *
 * `features.pulseHandoff()` reads `env()`, which is cached, so each case sets
 * the environment and loads the module afresh.
 */
const saved = { ...process.env };

afterEach(() => {
  process.env = { ...saved };
});

async function wonRefusalWith(pulse: boolean) {
  vi.resetModules();
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
  delete process.env.PULSE_HANDOFF_URL;
  delete process.env.PULSE_HANDOFF_SECRET;
  if (pulse) {
    process.env.PULSE_HANDOFF_URL = "https://pulse.test.invalid";
    process.env.PULSE_HANDOFF_SECRET = "unit-suite-pulse-secret-0000";
  }
  return (await import("./service")).wonRefusal;
}

const qualified = {
  pulseDiscoveryChannelId: "chn_1",
  companyId: "cmp_1",
  pulseFennecCompanyId: "cmp_1",
  ownerId: "usr_1",
  agreedStartAt: new Date("2026-10-01T05:00:00Z"),
};

describe("wonRefusal", () => {
  // Each case loads the deals graph afresh, which can outlast the default 5s
  // on a loaded machine.
  it("with Pulse, asks for the agreed start date, after the owner", { timeout: 30_000 }, async () => {
    const wonRefusal = await wonRefusalWith(true);
    expect(wonRefusal(qualified, true)).toBeNull();
    expect(wonRefusal({ ...qualified, agreedStartAt: null }, true)).toBe("Set the agreed start date before marking the opportunity won");
    expect(wonRefusal({ ...qualified, ownerId: null, agreedStartAt: null }, true)).toBe("Assign an owner before marking the opportunity won");
  });

  it("with Pulse, a win brought in as history needs only a company and an owner", { timeout: 30_000 }, async () => {
    const wonRefusal = await wonRefusalWith(true);
    // Delivery is told nothing about history, so the guards that make sure it heard first do not apply.
    const unqualified = { ...qualified, pulseDiscoveryChannelId: null, pulseFennecCompanyId: null, agreedStartAt: null };
    expect(wonRefusal(unqualified, true)).toMatch(/^Pulse qualification has not completed/);
    expect(wonRefusal(unqualified, true, true)).toBeNull();
    expect(wonRefusal({ ...unqualified, companyId: null }, true, true)).toBe("Select a company before marking the opportunity won");
    expect(wonRefusal({ ...unqualified, ownerId: null }, true, true)).toBe("Assign an owner before marking the opportunity won");
  });

  it("without Pulse, wins with no agreed start date but still needs a company and an owner", { timeout: 30_000 }, async () => {
    const wonRefusal = await wonRefusalWith(false);
    const dateless = { ...qualified, pulseDiscoveryChannelId: null, pulseFennecCompanyId: null, agreedStartAt: null };
    expect(wonRefusal(dateless, true)).toBeNull();
    expect(wonRefusal({ ...dateless, companyId: null }, true)).toBe("Select a company before marking the opportunity won");
    expect(wonRefusal({ ...dateless, ownerId: null }, true)).toBe("Assign an owner before marking the opportunity won");
    // The won stage's "Needs a company to win" off (DEAL-16): no company, still an owner.
    expect(wonRefusal({ ...dateless, companyId: null }, false)).toBeNull();
    expect(wonRefusal({ ...dateless, companyId: null, ownerId: null }, false)).toBe("Assign an owner before marking the opportunity won");
  });
});
