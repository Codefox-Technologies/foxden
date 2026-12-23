/**
 * The same story found through two sources is one mention. No scheme, no www, no fragment, no tracking parameters,
 * the query sorted by code unit (the same on every machine, whatever its locale), no trailing slash. Pure.
 */

const TRACKING = /^(utm_[a-z]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|yclid|_hsenc|_hsmi|mkt_tok|ref_src|ref_url|cmpid|ocid)$/i;

/** The address's key, or null when it is not an http(s) address. */
export function urlKeyOf(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\./u, "").replace(/\.$/u, "");
  const byUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const params = [...url.searchParams.entries()].filter(([k]) => !TRACKING.test(k)).sort(([a, av], [b, bv]) => byUnit(a, b) || byUnit(av, bv));
  const query = params.length ? `?${new URLSearchParams(params).toString()}` : "";
  const path = url.pathname.replace(/\/+$/u, "") || "";
  // URL leaves `port` empty for the scheme's own (80, 443).
  const port = url.port ? `:${url.port}` : "";
  return `${host}${port}${path}${query}`;
}
