import "server-only";
import { isFeatureEnabled } from "@/lib/feature-schema";

/** Sidecar is absent unless the deployment explicitly opts in with 1/true. */
export function isSidecarEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return isFeatureEnabled("sidecar", env);
}
