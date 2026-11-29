import "server-only";
import { isFeatureEnabled } from "@/lib/feature-schema";
import type { ServerExtensionRegistration } from "./server";

/**
 * Private distribution registry. Core Arctic knows only the generic lifecycle
 * contract; optional implementations are loaded here after their fail-closed
 * flag has been evaluated.
 */
export function enabledServerExtensionRegistrations(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ServerExtensionRegistration[] {
  const registrations: ServerExtensionRegistration[] = [];

  if (isFeatureEnabled("sidecar", env)) {
    registrations.push({
      id: "sidecar",
      load: async () => {
        const { sidecarServerExtension } = await import("./sidecar/server");
        return sidecarServerExtension;
      },
    });

    // The brand moment is a capability OF Sidecar, so it is composed inside
    // Sidecar's own branch: its flag is inert on a distribution that does not
    // have the console it appears in (see brand-moment/config.ts, which is the
    // one place that conjunction is written).
    //
    // It registers no lifecycle hooks. Its `load` returns a bare identity and
    // imports nothing, because the point of appearing here at all is the
    // capability ADVERTISEMENT — it is what tells /api/config, and through it
    // the client registry, that this install has the feature. Its server
    // runtime stays behind the route's own lazy import.
    if (isFeatureEnabled("brand-moment", env)) {
      registrations.push({ id: "brand-moment", load: async () => ({ id: "brand-moment" }) });
    }

    // Agent Assist follows the same shape for the same reasons: a capability
    // OF Sidecar, advertisement-only registration, server runtime behind its
    // route's own fail-closed lazy import.
    if (isFeatureEnabled("agent-assist", env)) {
      registrations.push({ id: "agent-assist", load: async () => ({ id: "agent-assist" }) });
    }
  }

  return registrations;
}

/** Public distribution capability list; callers need not know feature names. */
export function enabledServerFeatureIds(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string[] {
  return enabledServerExtensionRegistrations(env).map(({ id }) => id);
}
