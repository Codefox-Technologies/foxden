import { pampasFennecResponsePath } from "@codefox/shared/contracts/fennec-find.ts";

/**
 * Pampas finds the response by the id it sent (`payload.pampasResponseId`), with the person's own Pampas
 * session. Null without Pampas' origin, and for an id the shared path refuses, so nothing stored is ever
 * an `href` on its own word.
 */
export function pampasResponseLinkFromPayload(payload: unknown, pampasOrigin: string | null): string | null {
  if (!pampasOrigin || typeof payload !== "object" || payload === null) return null;
  const id = (payload as { pampasResponseId?: unknown }).pampasResponseId;
  const path = typeof id === "string" ? pampasFennecResponsePath(id) : null;
  return path ? `${pampasOrigin}${path}` : null;
}
