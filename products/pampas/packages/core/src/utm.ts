export const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const;

/** Read the five standard utm_* params from a query string (leading "?" optional) or anything with `.search` (e.g. window.location). Values capped at 500 chars. */
export function readUtm(location: string | { search: string }): Record<string, string> {
  const params = new URLSearchParams(typeof location === "string" ? location : location.search);
  const out: Record<string, string> = {};
  for (const k of UTM_KEYS) { const v = params.get(k); if (v) out[k] = v.slice(0, 500); }
  return out;
}
