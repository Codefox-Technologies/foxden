// Everything the extension sends is scraped from a page and hostile until proven otherwise: strings are
// capped, the payload is parsed as data under a size cap, and only `url` is trusted for identity.

export interface CapturedProfile {
  url: string;
  name?: string;
  photoUrl?: string;
  photoSource?: "linkedin" | "apollo";
  firstName?: string;
  lastName?: string;
  jobTitle?: string;
  company?: string;
  location?: string;
  headline?: string;
  about?: string;
  // From LinkedIn's "Contact info", usually absent.
  email?: string;
  phone?: string;
  website?: string;
  // Set when the extension already asked its own data providers.
  directPhone?: string;
  hqPhone?: string;
  doNotCall?: boolean;
  /**
   * Provider ids the extension already asked, hit or miss. With "lusha" here the server skips its own
   * enrich: the same account would be charged again.
   */
  providers?: string[];
}

/** Trim, collapse control characters and whitespace, and cap the length. */
export function cap(s: string | null | undefined, max: number): string | undefined {
  if (!s) return undefined;
  const t = s.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : undefined;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);

/**
 * The `d=` param: parsed as data under a size cap, never eval'd. Falls back to the plain `url`/`name`
 * params on any failure; null when there is no URL.
 */
export function decodeCapturePayload(
  d: string,
  fallbackUrl: string,
  fallbackName: string,
): CapturedProfile | null {
  if (d && d.length < 12000) {
    try {
      const b64 = d.replace(/-/g, "+").replace(/_/g, "/");
      const json = Buffer.from(b64, "base64").toString("utf8");
      if (json.length < 12000) {
        const p = JSON.parse(json) as Record<string, unknown>;
        if (typeof p.url === "string" && p.url) {
          return {
            url: p.url,
            name: str(p.name),
            photoUrl: str(p.photoUrl),
            photoSource: p.photoSource === "apollo" ? "apollo" : "linkedin",
            firstName: str(p.firstName),
            lastName: str(p.lastName),
            jobTitle: str(p.jobTitle),
            company: str(p.company),
            location: str(p.location),
            headline: str(p.headline),
            about: str(p.about),
            email: str(p.email),
            phone: str(p.phone),
            website: str(p.website),
            directPhone: str(p.directPhone),
            hqPhone: str(p.hqPhone),
            doNotCall: p.doNotCall === true || undefined,
            providers: Array.isArray(p.providers)
              ? p.providers.filter((x): x is string => typeof x === "string").slice(0, 8)
              : undefined,
          };
        }
      }
    } catch {
    }
  }
  if (fallbackUrl) return { url: fallbackUrl, name: fallbackName || undefined };
  return null;
}

/** `https://www.acme.com/x` → `acme.com`. */
export function domainFromWebsite(website: string | null): string | undefined {
  if (!website) return undefined;
  try {
    const url = website.includes("://") ? website : `https://${website}`;
    return new URL(url).hostname.replace(/^www\./, "") || undefined;
  } catch {
    return undefined;
  }
}
