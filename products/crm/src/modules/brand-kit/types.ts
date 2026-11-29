/**
 * A company's brand kit — the DATA form of its visual identity, scraped from
 * its own website. Built for the Arctic co-branding flow (daily
 * 2026-08-13): Arctic resolves the meeting's company, pulls this over MCP, and
 * feeds logo + palette into its generation pipeline. Deliberately one JSON
 * document (not columns): the consumer wants the whole kit at once.
 */
export interface BrandKit {
  /** The page the kit was scraped from (the company's website, normalized). */
  sourceUrl: string;
  /** Registrable host of sourceUrl, lowercased, no www — the lookup key Arctic
   * has before anything else (attendee email domains). */
  domain: string;
  logo: {
    /** Best logo candidate (absolute URL): a "logo" <img>, else apple-touch-icon, else og:image. */
    url?: string;
    /** Small inline copy of `url` (data: URI, ≤150KB) so a meeting doesn't
     * depend on the client's site being up. Absent when too big / fetch failed. */
    data?: string;
    faviconUrl?: string;
    ogImageUrl?: string;
    /** The square mark shown beside the company's name (data:image/webp, ≤160px),
     * from the site's own declared icons (modules/brand-kit/mark.ts). null: the
     * site was read and nothing usable was found, so the CRM shows initials
     * rather than an unchecked url/data above. Absent on kits read before marks. */
    mark?: string | null;
    /** Where the mark was fetched from. */
    markUrl?: string;
    /** A logo service's image link (Brandfetch or Logo.dev, with this
     * instance's own key), for a browser to load. Display only: those
     * services' terms allow embedding the link, not fetching or copying the
     * image on a server, so nothing here ever reads it. */
    hotlink?: string;
  };
  colors: {
    /** The site's own pick when it declares one (theme-color / manifest), else
     * our best guess from the stylesheet palette. */
    primary?: string;
    background?: string;
    /** Distinct colors by stylesheet frequency, most-used first (≤ 8). */
    palette: string[];
  };
  /** Font families in declaration order (≤ 4, first-party + Google Fonts). */
  fonts: string[];
  siteName?: string;
  description?: string;
  scrapedAt: string; // ISO
}

export type BrandKitScrape =
  | { ok: true; kit: BrandKit }
  | { ok: false; reason: "no_website" | "unsafe_host" | "unreachable" | "error"; detail?: string; status?: number };
