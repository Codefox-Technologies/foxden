import { getDatabase } from "@/lib/db/client";
import { embedPolicyTtlMs } from "./config";
import { frameAncestors } from "./origins";
import { policyCache, policyGeneration } from "./policy-cache";
import { embedForSlug } from "./settings";

const MAX_ENTRIES = 10_000;
const SELF_ONLY = "frame-ancestors 'self'";
const NONE = "frame-ancestors 'none'";

export { policyCache };

export function embedSlugFromPath(pathname: string): { slug: string; kind: "frame" | "status" | "preview" | "chat" } | null {
  const chat = /^\/chat\/([^/]+)\/?$/.exec(pathname);
  if (chat) return { slug: chat[1]!, kind: "chat" };
  const embed = /^\/embed\/([^/]+)(?:\/(status|preview))?\/?$/.exec(pathname);
  if (!embed) return null;
  return { slug: embed[1]!, kind: (embed[2] as "status" | "preview" | undefined) ?? "frame" };
}

async function loadPolicy(slug: string): Promise<string> {
  const embed = await embedForSlug(getDatabase(), decodeURIComponent(slug));
  return frameAncestors(embed?.settings.allowedOrigins ?? []);
}

// One indexed read per inbox per TTL, whatever the page-view rate; a store failure never opens the frame wider than 'self'.
export async function frameAncestorsForPath(pathname: string, now = Date.now(), load: (slug: string) => Promise<string> = loadPolicy, ttlMs = embedPolicyTtlMs()): Promise<string | null> {
  const match = embedSlugFromPath(pathname);
  if (!match) return null;
  if (match.kind === "chat" || match.kind === "preview") return NONE;
  const cached = policyCache.get(match.slug);
  if (cached && cached.expiresAt > now) return cached.value;
  const generation = policyGeneration();
  let value = SELF_ONLY;
  try {
    value = await load(match.slug);
  } catch {
    return SELF_ONLY;
  }
  // A save landed while this read was out: answer with what was read, but do not cache it over the save.
  if (policyGeneration() !== generation) return value;
  if (!policyCache.has(match.slug) && policyCache.size >= MAX_ENTRIES) policyCache.clear();
  policyCache.set(match.slug, { value, expiresAt: now + ttlMs });
  return value;
}
