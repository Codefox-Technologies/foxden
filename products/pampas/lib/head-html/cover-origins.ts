import type { FormDefinition } from "@codefoxai/pampas-core";

/**
 * The origins of the published version's cover images. The builder accepts
 * any http(s) URL for one, so the hosted page's img-src has to name its host,
 * or the browser refuses every cover image not served by Pampas itself.
 */
export function coverImageOrigins(definition: FormDefinition): string[] {
  const urls = [
    ...definition.pages.map((page) => page.coverImage),
    ...Object.values(definition.screens ?? {}).map((screen) => screen?.coverImage),
  ];
  const origins = new Set<string>();
  for (const url of urls) {
    if (!url) continue;
    try {
      const { origin, protocol } = new URL(url);
      if (protocol === "https:" || protocol === "http:") origins.add(origin);
    } catch {
      // A relative or malformed URL is either same-origin or never loads.
    }
  }
  return [...origins];
}
