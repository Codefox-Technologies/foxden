import { adminAiRefusal, type AdminAiRefusal } from "@codefox/shared/ai/admin-refusal.ts";
import { originFor } from "@codefox/shared/apps/registry.ts";

// What Culpeo says when AI does not run, and where to fix it. Server-side
// (the worker classifies a failure into a run reason; the policy view carries
// the link); the words themselves live in reasons.ts, which the UI reads too.

/** Admin's refusals as run and handoff reasons. Each is said in words, linked to Admin → AI, and never retried. */
export type GatewayRefusal = AdminAiRefusal;

export function gatewayRefusal(error: unknown): GatewayRefusal | null {
  return adminAiRefusal(error);
}

/** Codefox Admin's Usage page (its routing, limits and evaluated models), or null when no Admin origin is known. */
export function adminUsageUrl(env: Record<string, string | undefined> = process.env): string | null {
  const origin = originFor("management", env);
  return origin ? `${origin}/usage` : null;
}
