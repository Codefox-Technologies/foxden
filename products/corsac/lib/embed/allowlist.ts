import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { getInstanceSettings } from "@/lib/settings";
import { parseOriginList } from "./origins";
import { playgroundOn } from "@/lib/playground";

const TTL_MS = 30_000;
let cached: { at: number; origins: string[] } | undefined;

export function resetEmbedAllowlistCache(): void {
  cached = undefined;
}

/**
 * `EMBED_ALLOWED_ORIGINS`, when set, wins over the admin setting. The setting is cached for 30 s because the
 * proxy asks on every `/sign` request. A read failure answers an empty list, which denies framing: fail
 * closed.
 */
export async function embedAllowedOrigins(): Promise<string[]> {
  // The playground frames its signing page for nobody.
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
