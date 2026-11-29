/** `config set` on a suite origin. Every product reads it, usually from CODEFOX_APEX,
 * so the refusal points at the apex instead of claiming the product would ignore it.
 * The keys `init` writes by name when it pairs Admin are in the contract instead:
 * an explicit origin outranks the apex, so pointing there would change nothing. */
import { describe, expect, test } from "bun:test";
import { refusal } from "../../src/commands/config.ts";
import { loadManifest } from "../../src/manifest/load.ts";

describe("refusal() on a suite origin", () => {
  test("an origin nothing writes by name points at CODEFOX_APEX", () => {
    // Pampas names every peer origin for its switcher (#2580) but never its own:
    // it reads BASE_URL, so PAMPAS_ORIGIN is still a line nothing writes.
    const why = refusal(loadManifest("pampas"), "PAMPAS_ORIGIN");
    expect(why).toMatch(/resolves from CODEFOX_APEX/);
    expect(why).not.toMatch(/would ignore it/);
  });

  test("an origin the Admin pairing writes is the operator's to change, since it outranks the apex", () => {
    expect(refusal(loadManifest("pampas"), "CODEFOX_AUTH_ORIGIN")).toBeNull();
    expect(refusal(loadManifest("management"), "CORSAC_ORIGIN")).toBeNull();
  });

  test("a key that names nothing is still refused as outside the contract", () => {
    expect(refusal(loadManifest("pampas"), "NOT_A_KEY")).toMatch(/would ignore it/);
  });

  test("where the origin is in the contract it stays the operator's to set", () => {
    expect(refusal(loadManifest("recall"), "CODEFOX_AUTH_ORIGIN")).toBeNull();
  });
});
