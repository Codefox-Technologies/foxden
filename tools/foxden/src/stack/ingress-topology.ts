/** The installed edge belongs to the installation, not a release default. */
import { effectiveValue } from "../env/parse.ts";
import type { Manifest } from "../manifest/schema.ts";

export const INGRESS_KEY = "FOXDEN_INGRESS";

/** Project the manifest's opt-in shared layout without changing standalone defaults. */
export function sharedManifest(manifest: Manifest): Manifest {
  if (manifest.ingress.mode === "shared") return manifest;
  const shared = manifest.ingress.coInstall;
  if (!shared) throw new Error(`${manifest.title} has no shared installation layout.`);
  const profiles = manifest.stack.profiles.filter((p) => p !== manifest.portsProfile);
  return {
    ...manifest,
    ports: [],
    portsProfile: undefined,
    ingress: { mode: "shared", ...shared },
    stack: { ...manifest.stack, profiles },
    env: manifest.env.map((row) => row.key === "COMPOSE_PROFILES"
      ? { key: row.key, kind: "fixed", value: profiles.join(",") }
      : row.key === INGRESS_KEY ? { key: row.key, kind: "fixed", value: "shared" } : row),
  };
}

/** Existing standalone installations need a deliberate migration. An absent
 * TLS profile alone is not proof: the customer may run a separate proxy. */
export function assertSharedInstallation(manifest: Manifest, values: Record<string, string>): void {
  const layout = effectiveValue(values[INGRESS_KEY] ?? "");
  if (layout !== "shared") throw new Error(`${manifest.title}: an existing standalone installation cannot be converted by init. Complete a reviewed shared-proxy migration first.`);
  const profiles = effectiveValue(values.COMPOSE_PROFILES ?? "").split(",").map((p) => p.trim());
  if (profiles.includes("*") || profiles.includes(manifest.portsProfile ?? "tls")) {
    throw new Error(`${manifest.title}: the recorded shared layout conflicts with its private TLS profile. Reconcile the proxy configuration before retrying.`);
  }
}

/** Commands that discover an installed product use its saved layout. */
export function installedManifest(manifest: Manifest, values: Record<string, string>): Manifest {
  const mode = effectiveValue(values[INGRESS_KEY] ?? "");
  if (manifest.ingress.mode === "shared" || !mode) return manifest;
  if (mode !== "shared") throw new Error(`${manifest.title}: unknown ${INGRESS_KEY}; refusing to guess the installation layout.`);
  assertSharedInstallation(manifest, values);
  return sharedManifest(manifest);
}
