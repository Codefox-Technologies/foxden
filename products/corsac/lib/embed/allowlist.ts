import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { getInstanceSettings } from "@/lib/settings";
import { parseOriginList } from "./origins";
import { playgroundOn } from "@/lib/playground";

const TTL_MS = 30_000;
let cached: { at: number; origins: string[] } | undefined;

/** Forget the cached admin setting (settings action, tests). */
export function resetEmbedAllowlistCache(): void {
  cached = undefined;
}

/**
 * The origins allowed to frame the signing page. `EMBED_ALLOWED_ORIGINS`, when
 * set, wins outright (an operator who pins it in the environment is not
 * overridden from the UI); otherwise the admin setting. The setting is read
 * through a 30 second cache because the proxy asks on every `/sign` request;
 * a read failure answers an empty list, which denies framing: failing closed.
 */
export async function embedAllowedOrigins(): Promise<string[]> {
  // The playground frames its signing page for nobody (lib/playground.ts).
  if (playgroundOn()) return [];
  if (env().EMBED_ALLOWED_ORIGINS) return parseOriginList(env().EMBED_ALLOWED_ORIGINS);
  const now = Date.now();
  if (cached && now - cached.at < TTL_MS) return cached.origins;
  try {
    const row = await getInstanceSettings(db);
    const origins = parseOriginList(row.embedAllowedOrigins);
    cached = { at: now, origins };
    return origins;
  } catch {
    return [];
  }
}
