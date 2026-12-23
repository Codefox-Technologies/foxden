import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { config } from "./config.js";
import {
  callbackAllowed,
  callerOf,
  claimTenantSlot,
  owns,
  recordingsDirFor,
  tenantCallbackHost,
  tenantKey,
} from "./fleetTenants.js";
import { SHARED_LOCK_PREFIX, unlockSharedAccount } from "./sharedAccountLock.js";

const FLEET = "fleet-key-for-tests-only-0123456789";
const OPERATOR = "operator-secret-for-tests-0123456789";
const opts = { secret: OPERATOR, fleetKey: FLEET, allowInsecure: false };

describe("who is calling a shared fleet", () => {
  const acme = tenantKey(FLEET, "acme", 2);

  it("knows the operator by the fleet's own secret, and a tenant by a key derived for it", () => {
    expect(callerOf(OPERATOR, opts)).toEqual({ tenant: null, secret: OPERATOR });
    expect(callerOf(acme, opts)).toEqual({ tenant: "acme", maxBots: 2, secret: acme });
    expect(acme).toMatch(/^ft1\.acme\.2\.[0-9a-f]{64}$/);
  });

  it("refuses a key whose plan was edited, one for another tenant's name, or one from another fleet", () => {
    const [, , , mac] = acme.split(".");
    expect(callerOf(`ft1.acme.8.${mac}`, opts)).toBeNull();
    expect(callerOf(`ft1.globex.2.${mac}`, opts)).toBeNull();
    expect(callerOf(tenantKey("another-fleet-key-0123456789abcdef", "acme", 2), opts)).toBeNull();
    expect(callerOf(undefined, opts)).toBeNull();
    expect(callerOf("", opts)).toBeNull();
  });

  it("knows no tenant on a fleet of one app (no BOT_FLEET_KEY), so nothing changes there", () => {
    expect(callerOf(acme, { ...opts, fleetKey: "" })).toBeNull();
    expect(callerOf(OPERATOR, { ...opts, fleetKey: "" })).toEqual({ tenant: null, secret: OPERATOR });
  });

  it("is open only in dev, with no secret of any kind set, as before", () => {
    expect(callerOf(undefined, { secret: "", fleetKey: "", allowInsecure: true })).toEqual({ tenant: null, secret: "" });
    expect(callerOf(undefined, { secret: "", fleetKey: "", allowInsecure: false })).toBeNull();
    expect(callerOf(undefined, { secret: "", fleetKey: FLEET, allowInsecure: true })).toBeNull();
  });
});

describe("a bot and its recordings are their app's alone", () => {
  const acme = callerOf(tenantKey(FLEET, "acme", 2), opts)!;
  const globex = callerOf(tenantKey(FLEET, "globex", 2), opts)!;
  const operator = callerOf(OPERATOR, opts)!;

  it("lets only the app that started a bot reach it", () => {
    expect(owns(acme, "acme")).toBe(true);
    expect(owns(globex, "acme")).toBe(false);
    expect(owns(operator, "acme")).toBe(false);
    expect(owns(acme, null)).toBe(false);
    expect(owns(operator, null)).toBe(true);
  });

  it("keeps each tenant's recordings in a directory of its own, and the operator's where they always were", () => {
    expect(recordingsDirFor("/app/recordings", operator)).toBe("/app/recordings");
    expect(recordingsDirFor("/app/recordings", acme)).toBe("/app/recordings/tenants/acme");
    expect(recordingsDirFor("/app/recordings", globex)).not.toBe(recordingsDirFor("/app/recordings", acme));
  });
});

describe("where a tenant's bot may call back", () => {
  const host = tenantCallbackHost("acme", "Foxden.Codefox.AI");

  it("is https to its own Arctic only, on the default port, with no userinfo", () => {
    expect(host).toBe("meet.acme.foxden.codefox.ai");
    expect(callbackAllowed("https://meet.acme.foxden.codefox.ai/api/webhooks/bot", host)).toBe(true);
    expect(callbackAllowed("https://MEET.ACME.foxden.codefox.ai/api/webhooks/bot", host)).toBe(true);
    for (const url of [
      "http://meet.acme.foxden.codefox.ai/api/webhooks/bot",
      "https://meet.globex.foxden.codefox.ai/api/webhooks/bot",
      "https://meet.acme.foxden.codefox.ai:8443/api/webhooks/bot",
      "https://u:p@meet.acme.foxden.codefox.ai/api/webhooks/bot",
      "https://meet.acme.foxden.codefox.ai.evil.test/api/webhooks/bot",
      "https://meet.acme.foxden.codefox.ai./api/webhooks/bot",
      "https://x.meet.acme.foxden.codefox.ai/api/webhooks/bot",
      "http://arctic:3000/api/webhooks/bot",
      "http://169.254.169.254/latest",
      "not a url",
    ]) {
      expect(callbackAllowed(url, host), url).toBe(false);
    }
  });
});

describe("a tenant's concurrent bots, across every replica", () => {
  const mutable = config as unknown as { masterProfileDir: string };
  const original = mutable.masterProfileDir;
  let dir = "";
  const taken: string[] = [];
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tenant-slots-"));
    mutable.masterProfileDir = dir;
  });
  afterEach(() => {
    for (const slot of taken.splice(0)) unlockSharedAccount(slot);
    mutable.masterProfileDir = original;
    rmSync(dir, { recursive: true, force: true });
  });

  const acme = callerOf(tenantKey(FLEET, "acme", 2), opts) as Extract<ReturnType<typeof callerOf>, { tenant: string }>;
  const globex = callerOf(tenantKey(FLEET, "globex", 1), opts) as typeof acme;
  const claim = (caller: typeof acme, now = Date.now()) => {
    const slot = claimTenantSlot(caller, 60_000, now);
    if (slot) taken.push(slot);
    return slot;
  };

  it("gives a tenant as many as its plan and no more, without touching another tenant's", () => {
    expect(claim(acme)).toBe("tenant-acme-0");
    expect(claim(acme)).toBe("tenant-acme-1");
    expect(claim(acme)).toBeNull();
    expect(claim(globex)).toBe("tenant-globex-0");
    unlockSharedAccount(taken.shift()!);
    expect(claim(acme)).toBe("tenant-acme-0");
  });

  it("keeps the transcribe limits apart from the bots and from each other", () => {
    expect(claim(acme)).toBe("tenant-acme-0");
    expect(claim(acme)).toBe("tenant-acme-1");
    const whole = [claimTenantSlot(acme, 60_000, Date.now(), "sttwhole"), claimTenantSlot(acme, 60_000, Date.now(), "sttwhole")];
    taken.push(...(whole.filter(Boolean) as string[]));
    expect(whole).toEqual(["sttwhole-acme-0", "sttwhole-acme-1"]);
    expect(claimTenantSlot(acme, 60_000, Date.now(), "sttwhole")).toBeNull();
    const live = claimTenantSlot(acme, 60_000, Date.now(), "sttlive");
    if (live) taken.push(live);
    expect(live).toBe("sttlive-acme-0");
  });

  it("counts a slot another replica holds, and takes it back only once that replica's hold has run out", () => {
    const foreign = (i: number, until: number) => {
      mkdirSync(join(dir, `${SHARED_LOCK_PREFIX}tenant-acme-${i}`));
      writeFileSync(join(dir, `${SHARED_LOCK_PREFIX}tenant-acme-${i}`, "lease"), JSON.stringify({ holder: "other-1-x", until }));
    };
    const now = Date.now();
    foreign(0, now + 60_000);
    foreign(1, now - 1);
    expect(claim(acme, now)).toBe("tenant-acme-1");
    expect(claim(acme, now)).toBeNull();
  });
});
