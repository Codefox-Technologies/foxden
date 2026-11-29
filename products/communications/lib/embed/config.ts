import { bounded } from "@/lib/ai/config";

// Origins one inbox may list (the settings UI and the service both read this).
export function embedOriginsMax(env: Record<string, string | undefined> = process.env): number {
  return bounded(env.COMMUNICATIONS_EMBED_ORIGINS_MAX, 1, 100, 20);
}

// New visitor sessions the whole instance accepts per five minutes; sized for one chat page before the widget existed.
export function visitorSessionsPer5Minutes(env: Record<string, string | undefined> = process.env): number {
  return bounded(env.COMMUNICATIONS_VISITOR_SESSIONS_PER_5_MINUTES, 1, 100_000, 100);
}

// How long the proxy keeps an inbox's origin list before reading it again; a settings save clears it in-process.
export function embedPolicyTtlMs(env: Record<string, string | undefined> = process.env): number {
  return bounded(env.COMMUNICATIONS_EMBED_POLICY_TTL_SECONDS, 0, 3600, 60) * 1000;
}
