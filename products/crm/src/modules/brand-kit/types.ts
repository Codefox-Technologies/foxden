/** One JSON document rather than columns: the consumer wants the whole kit at once. */
export interface BrandKit {
  sourceUrl: string;
  /** Host of sourceUrl, lowercased, no www: what Arctic looks a kit up by (attendee email domains). */
  domain: string;
  logo: {
    /** Best logo candidate (absolute URL). Unchecked. */
    url?: string;
    /** A small inline copy of `url` (data: URI, up to 150KB). Absent when too big or the fetch failed. */
    data?: string;
    faviconUrl?: string;
    ogImageUrl?: string;
    /**
     * The square mark shown beside the company's name (data:image/webp, up to 160px). null: the site was read
     * and nothing usable was found, so initials are shown rather than the unchecked url or data above. Absent
     * on kits read before marks.
     */
    mark?: string | null;
    markUrl?: string;
    /**
     * A logo service's image link, for a browser to load. Display only: those services' terms allow embedding
     * the link, not fetching or copying the image on a server, so nothing here may read it.
     */
    hotlink?: string;
  };
  colors: {
    /** The site's own pick when it declares one, else our best guess from the palette. */
    primary?: string;
    background?: string;
    /** By stylesheet frequency, most-used first (up to 8). */
    palette: string[];
  };
  /** In declaration order (up to 4). */
  fonts: string[];
  siteName?: string;
  description?: string;
  scrapedAt: string; // ISO
}

export type BrandKitScrape =
  | { ok: true; kit: BrandKit }
  | { ok: false; reason: "no_website" | "unsafe_host" | "unreachable" | "error"; detail?: string; status?: number };
