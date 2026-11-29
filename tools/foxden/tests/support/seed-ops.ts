/**
 * `seedOpsFor` inputs for the tests. Only two or three fields of a `SeedInput`
 * ever say anything about the case under test; the rest are the same install
 * answers and the same "no basic auth, no overlay" every time. Spelling them
 * out at each call site hid which field the test was actually about.
 */
import { seedOpsFor, type SeedInput } from "../../src/commands/init/plan.ts";
import type { Answers } from "../../src/commands/init/steps.ts";
import type { Manifest } from "../../src/manifest/schema.ts";
import type { SeedOp } from "../../src/env/seed.ts";

export const ANSWERS: Answers = {
  domain: "crm.example.com",
  adminEmail: "ops@acme.io",
  registryUsername: "codefox-bot",
  registryToken: "tok",
  aiApiKey: "",
};

/** Deterministic stand-ins for the run's generated rows: `0000…`, `1111…`,
 * one per `gen: hex32` row, so a test can name the value it expects. */
export function secretsFor(manifest: Manifest): Record<string, string> {
  const secrets: Record<string, string> = {};
  let n = 0;
  for (const row of manifest.env) {
    if (row.kind === "generated" && row.gen === "hex32") secrets[row.key] = String(n++).repeat(64).slice(0, 64);
  }
  return secrets;
}

/** Defaults: this product's generated secrets, the answers above, no hash, no
 * overlay, nothing in the file, and — as in `seedOpsFor` — no example values. */
export function seedOps(input: { manifest: Manifest } & Partial<SeedInput>): SeedOp[] {
  const current = input.current ?? {};
  return seedOpsFor({
    answers: ANSWERS,
    secrets: secretsFor(input.manifest),
    basicAuthHash: "",
    overlayId: null,
    ...input,
    current,
  });
}

/** `seedOps` as the `key → value` map most assertions read. */
export function seededValues(input: { manifest: Manifest } & Partial<SeedInput>): Record<string, string> {
  return Object.fromEntries(seedOps(input).map((o) => [o.key, o.value]));
}
