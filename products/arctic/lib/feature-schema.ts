import { readFileSync } from "node:fs";
import { join } from "node:path";
import manifest from "@/features/manifest.json";
import { deploymentMode } from "./deployment";

interface FeatureDefinition {
  id: string;
  /**
   * The one-flag-per-feature key `ARCTIC_FEATURES` replaced; still honoured.
   * Absent on features born after the list (agent-assist-jev): list-only.
   */
  legacyEnv?: string;
  /** A capability of another feature: off whenever that one is. */
  requires?: string;
  /** On by default on a managed (Codefox-run) deployment. */
  managed?: boolean;
  schema?: string;
}

const features: readonly FeatureDefinition[] = manifest.extensions;

/**
 * `ARCTIC_FEATURES=sidecar,agent-assist,brand-moment` — one list instead of a
 * flag per feature (issue #1009). Tokens are compared lower-cased; commas or
 * whitespace separate them.
 */
function listedFeatures(env: Readonly<Record<string, string | undefined>>): string[] {
  return (env.ARCTIC_FEATURES ?? "")
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);
}

function legacyFlagOn(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "1" || normalized === "true";
}

/**
 * Feature flags are deliberately fail-closed: a feature is on only when
 * `ARCTIC_FEATURES` names it, its legacy flag is an explicit 1/true, or it is a
 * managed-mode default on a managed deployment — and never while a feature it
 * `requires` is off. Unknown ids are off.
 */
export function isFeatureEnabled(
  id: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const feature = features.find((entry) => entry.id === id);
  if (!feature) return false;
  if (feature.requires && !isFeatureEnabled(feature.requires, env)) return false;
  return (
    listedFeatures(env).includes(feature.id) ||
    (feature.legacyEnv !== undefined && legacyFlagOn(env[feature.legacyEnv])) ||
    (feature.managed === true && deploymentMode(env) === "managed")
  );
}

/**
 * What to say once at boot about the feature configuration: tokens this
 * distribution does not have (ignored, so a typo is not silent), and legacy
 * flags still carrying a feature. Names only.
 */
export function featureConfigWarnings(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string[] {
  const warnings: string[] = [];
  const known = new Set(features.map((feature) => feature.id));
  for (const token of listedFeatures(env)) {
    if (!known.has(token)) warnings.push(`ARCTIC_FEATURES names unknown feature "${token}": ignored`);
  }
  for (const feature of features) {
    if (!feature.legacyEnv) continue;
    if (env[feature.legacyEnv] !== undefined && env[feature.legacyEnv] !== "") {
      warnings.push(
        `${feature.legacyEnv} is retired: list "${feature.id}" in ARCTIC_FEATURES instead (still honoured for now)`,
      );
    }
  }
  return warnings;
}

/**
 * Load only schemas belonging to explicitly enabled distribution features.
 * The base Arctic schema remains ignorant of every private feature table.
 * `scripts/migrate.mjs` `loadSchemaDocuments` must agree with this, and
 * `lib/feature-schema.test.ts` checks that it does.
 */
export function readEnabledFeatureSchemas(
  env: Readonly<Record<string, string | undefined>> = process.env,
  cwd = process.cwd(),
): Array<{ id: string; path: string; sql: string }> {
  return features.flatMap((feature) => {
    if (!feature.schema || !isFeatureEnabled(feature.id, env)) return [];
    const path = join(cwd, feature.schema);
    return [{ id: feature.id, path, sql: readFileSync(path, "utf8") }];
  });
}
