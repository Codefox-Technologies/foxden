import { describe, expect, it, vi } from "vitest";
import { DEFAULT_TUNABLES, SessionKeeper, type KeeperDeps, type Outcome } from "./sessionKeeper.js";

function keeper(over: Partial<KeeperDeps> & { clock?: { t: number } } = {}) {
  const clock = over.clock ?? { t: 1_000_000 };
  const deps: KeeperDeps = {
    accounts: () => ["google"],
    reserve: () => true,
    release: () => {},
    importMaster: async () => {},
    probe: async () => false,
    hasCreds: () => true,
    reauth: async () => "error" as Outcome,
    now: () => clock.t,
    log: () => {},
    ...over,
  };
  return { k: new SessionKeeper(deps, DEFAULT_TUNABLES, 60_000), deps, clock };
}

describe("SessionKeeper", () => {
  it("types the password once per cooldown: a failed re-sign-in waits for a person, not the short backoff", async () => {
    const reauth = vi.fn(async () => "error" as Outcome);
    const { k, clock } = keeper({ reauth });
    await k.tick();
    expect(k.status().google.outcome).toBe("needs_person");
    expect(k.status().google.nextEligibleAt - clock.t).toBe(DEFAULT_TUNABLES.maxBackoffMs);
    clock.t += DEFAULT_TUNABLES.baseBackoffMs; // the old retry point
    await k.tick();
    expect(reauth).toHaveBeenCalledTimes(1);
  });

  it("keeps a re-sign-in that worked", async () => {
    const { k } = keeper({ reauth: async () => "reauthed" });
    await k.tick();
    expect(k.status().google.outcome).toBe("reauthed");
  });

  it("forget() clears a 'needs a hand' verdict so the next pass judges the new session", async () => {
    let live = false;
    const { k } = keeper({ probe: async () => live, hasCreds: () => false });
    await k.tick();
    expect(k.status().google.outcome).toBe("needs_person");
    k.forget("google");
    expect(k.status().google).toBeUndefined();
    live = true; // a person signed it in
    await k.tick();
    expect(k.status().google.outcome).toBe("fresh");
  });
});
