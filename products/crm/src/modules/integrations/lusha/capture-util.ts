// Pure, DB-free helpers for LinkedIn capture — the untrusted-input trust boundary.
// Everything the extension sends is page-scraped and hostile until proven otherwise:
// caps bound the strings; the decoder parses base64url JSON as DATA (never eval'd)
// under a size cap and only trusts `url` for identity.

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
  // Contact details scraped from the LinkedIn "Contact info" overlay, when the
  // person exposes them (usually absent). Fill-blanks; Lusha still fills the rest.
  email?: string;
  phone?: string;
  website?: string;
  // Typed phones + the hard Do-Not-Call flag, when the extension already enriched
  // the person through its own data providers (Lusha/Apollo keys in the panel).
  directPhone?: string;
  hqPhone?: string;
  doNotCall?: boolean;
  /** Provider ids the extension definitively consulted (hit OR miss). When it
   * includes "lusha" the server skips its own Lusha enrich — same account,
   * same answer, and a second search-and-enrich call would charge again. */
  providers?: string[];
}

/** Trim + collapse control chars/whitespace + hard-cap the length of an untrusted string. */
export function cap(s: string | null | undefined, max: number): string | undefined {
  if (!s) return undefined;
  const t = s.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : undefined;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);

/**
 * Decode the extension's base64url-JSON `d=` param into a captured profile. Parsed
 * as data under a size cap (rejects oversized/garbage), never eval'd. Falls back to
 * the plain `url`/`name` params on any failure. Returns null when there's no URL at all.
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
      /* fall through */
    }
  }
  if (fallbackUrl) return { url: fallbackUrl, name: fallbackName || undefined };
  return null;
}

/** Bare hostname from a company website (`https://www.acme.com/x` → `acme.com`). */
export function domainFromWebsite(website: string | null): string | undefined {
  if (!website) return undefined;
  try {
    const url = website.includes("://") ? website : `https://${website}`;
    return new URL(url).hostname.replace(/^www\./, "") || undefined;
  } catch {
    return undefined;
  }
}
