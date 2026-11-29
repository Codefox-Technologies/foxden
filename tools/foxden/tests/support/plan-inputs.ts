/**
 * `buildPlan` / `buildMultiPlan` inputs for the tests: the box where every
 * blocking check already passes, and the plan options a product takes on it.
 * Nothing here is what a test is about — a test that cares says so by passing
 * the one fact it branches on.
 */
import { loadManifest } from "../../src/manifest/load.ts";
import type { InitFacts, PlanOptions, ProductPlanInput } from "../../src/commands/init/plan.ts";
import type { Manifest } from "../../src/manifest/schema.ts";

/** Docker present, nothing scheduled, no `.env` yet — a box on the smallest
 * supported tier, which is what a plan test wants unless it says otherwise. */
export const BOX_FACTS: InitFacts = {
  dockerPresent: true,
  daemonJsonExists: true,
  journaldCapPresent: true,
  cronMarkersPresent: [],
  envExists: false,
  envValues: {},
  tier: "baseline",
  passphraseFileExists: false,
};

/** The same box sized for the whole suite: `tier` is the one fact the sizing
 * screens and Arctic's own plan read. */
export const FLEET_FACTS: InitFacts = { ...BOX_FACTS, tier: "fleet" };

/** `env: {}` is not incidental: the firewall step reads it for this session's
 * SSH port, so a developer's own `SSH_CONNECTION` must never reach a test. */
export function planOptions(manifest: Manifest): PlanOptions {
  return { installDir: manifest.installDir, force: false, env: {} };
}

export function planInput(product: Manifest | string, facts: Partial<InitFacts> = {}): ProductPlanInput {
  const manifest = typeof product === "string" ? loadManifest(product) : product;
  return { manifest, facts: { ...BOX_FACTS, ...facts }, options: planOptions(manifest) };
}
