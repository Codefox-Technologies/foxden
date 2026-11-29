// slug → the frame-ancestors value the proxy sends. Cleared for a slug when its settings are saved.
// Next builds the proxy and each route handler as separate server bundles, so a module-level Map would exist once per
// bundle and a save would clear the wrong copy; globalThis is the one object every bundle in the process shares.
// The generation counts saves: a read that began before a save must not be installed after it, or the old row would
// sit in the cache for a TTL, so a fill is kept only while the generation it started under is still current.
type PolicyCache = Map<string, { value: string; expiresAt: number }>;
type Shared = { cache: PolicyCache; generation: number };
const g = globalThis as { __culpeoEmbedPolicy?: Shared };
const shared: Shared = (g.__culpeoEmbedPolicy ??= { cache: new Map(), generation: 0 });
export const policyCache: PolicyCache = shared.cache;

export function policyGeneration(): number {
  return shared.generation;
}

// A settings save clears the slug and moves the generation on, so a fill still in flight is dropped.
export function invalidatePolicy(slug: string): void {
  policyCache.delete(slug);
  shared.generation++;
}
