import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { config } from "./config.js";
import {
  SHARED_LOCK_PREFIX,
  isSharedAccount,
  renewSharedAccount,
  tryLockSharedAccount,
  unlockSharedAccount,
} from "./sharedAccountLock.js";

const mutable = config as unknown as { masterProfileDir: string };
const original = mutable.masterProfileDir;
let dir = "";
const lease = (account: string) => join(dir, `${SHARED_LOCK_PREFIX}${account}`);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "shared-lock-"));
  mutable.masterProfileDir = dir;
});
afterEach(() => {
  unlockSharedAccount("zoom");
  unlockSharedAccount("teams");
  mutable.masterProfileDir = original;
  rmSync(dir, { recursive: true, force: true });
});

/** Another replica's lease, as it would write it. */
function foreignLease(account: string, until: number): void {
  mkdirSync(lease(account));
  writeFileSync(join(lease(account), "lease"), JSON.stringify({ holder: "otherhost-12-abc", until }));
}

describe("the shared-account lease", () => {
  it("is Zoom's and Teams' only: the Google profile is not on the shared volume", () => {
    expect(isSharedAccount("zoom")).toBe(true);
    expect(isSharedAccount("teams")).toBe(true);
    expect(isSharedAccount("google")).toBe(false);
  });

  it("leases the Google account too, so one replica's keeper re-signs it at a time", () => {
    expect(tryLockSharedAccount("google", 60_000)).toBe(true);
    expect(tryLockSharedAccount("google", 60_000)).toBe(false);
    unlockSharedAccount("google");
    expect(tryLockSharedAccount("google", 60_000)).toBe(true);
    unlockSharedAccount("google");
  });

  it("is taken once, refused while held, and taken again after release", () => {
    expect(tryLockSharedAccount("zoom", 60_000)).toBe(true);
    expect(tryLockSharedAccount("zoom", 60_000)).toBe(false);
    unlockSharedAccount("zoom");
    expect(existsSync(lease("zoom"))).toBe(false);
    expect(tryLockSharedAccount("zoom", 60_000)).toBe(true);
  });

  it("is per account", () => {
    expect(tryLockSharedAccount("zoom", 60_000)).toBe(true);
    expect(tryLockSharedAccount("teams", 60_000)).toBe(true);
  });

  it("is refused while another replica holds an unexpired one, and left untouched", () => {
    const now = Date.now();
    foreignLease("zoom", now + 60_000);
    expect(tryLockSharedAccount("zoom", 60_000, now)).toBe(false);
    expect(JSON.parse(readFileSync(join(lease("zoom"), "lease"), "utf8")).holder).toBe("otherhost-12-abc");
  });

  it("breaks an expired one, so a replica that died holding it blocks the account for its hold only", () => {
    const now = Date.now();
    foreignLease("zoom", now - 1);
    expect(tryLockSharedAccount("zoom", 60_000, now)).toBe(true);
    expect(JSON.parse(readFileSync(join(lease("zoom"), "lease"), "utf8")).holder).not.toBe("otherhost-12-abc");
  });

  it("waits out a lease directory whose holder never got written, then breaks it", () => {
    const now = Date.now();
    mkdirSync(lease("teams"));
    expect(tryLockSharedAccount("teams", 60_000, now)).toBe(false);
    const old = (now - 60_000) / 1000;
    utimesSync(lease("teams"), old, old);
    expect(tryLockSharedAccount("teams", 60_000, now)).toBe(true);
  });

  it("never removes another holder's lease on release", () => {
    const now = Date.now();
    expect(tryLockSharedAccount("zoom", 1_000, now)).toBe(true);
    // Held past its expiry, and another replica took it over.
    rmSync(lease("zoom"), { recursive: true, force: true });
    foreignLease("zoom", now + 60_000);
    unlockSharedAccount("zoom");
    expect(JSON.parse(readFileSync(join(lease("zoom"), "lease"), "utf8")).holder).toBe("otherhost-12-abc");
  });

  it("does nothing on release when this process holds no lease", () => {
    foreignLease("teams", Date.now() + 60_000);
    unlockSharedAccount("teams");
    expect(existsSync(lease("teams"))).toBe(true);
  });
});

describe("renewing the shared-account lease", () => {
  const until = (account: string) =>
    (JSON.parse(readFileSync(join(lease(account), "lease"), "utf8")) as { until: number }).until;

  it("moves a held lease's expiry to the new hold", () => {
    expect(tryLockSharedAccount("zoom", 60_000, 1_000)).toBe(true);
    expect(until("zoom")).toBe(61_000);
    expect(renewSharedAccount("zoom", 660_000, 500_000)).toBe(true);
    expect(until("zoom")).toBe(1_160_000);
    // Renewed, it is still ours: another replica can't break it at the old expiry.
    expect(tryLockSharedAccount("zoom", 60_000, 100_000)).toBe(false);
  });

  it("writes nothing to a lease it does not hold", () => {
    foreignLease("zoom", 5_000);
    expect(renewSharedAccount("zoom", 660_000, 1_000)).toBe(false);
    expect(until("zoom")).toBe(5_000);
  });

  it("refuses once the lease expired and another replica took it over", () => {
    expect(tryLockSharedAccount("teams", 60_000, 1_000)).toBe(true);
    rmSync(lease("teams"), { recursive: true, force: true });
    foreignLease("teams", 900_000);
    expect(renewSharedAccount("teams", 660_000, 70_000)).toBe(false);
    expect(until("teams")).toBe(900_000);
  });
});
