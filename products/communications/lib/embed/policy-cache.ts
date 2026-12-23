// slug to the frame-ancestors value the proxy sends. On globalThis because Next builds the proxy and each route
// handler as separate bundles: a module-level Map would exist once per bundle, and a save would clear the wrong copy.
// The generation counts saves: a read that began before a save must not be installed after it, or the old row
// would stay for a TTL.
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
