/** Client-safe. The provider key is never part of this view. */
export type DataChoices = { provider: keyof typeof SOCIAL_OPTIONS; networks?: string[]; listings?: string };
export const NETWORKS = {
  reddit: "Reddit posts", reddit_comments: "Reddit comments", linkedin: "LinkedIn posts", twitter: "X posts", tiktok: "TikTok videos",
};

export const SOCIAL_OPTIONS = {
  socialcrawl: {
    name: "SocialCrawl",
    terms: "https://www.socialcrawl.dev/legal/terms-and-conditions",
    setup: "Create a key in the SocialCrawl dashboard. Select the searches to run for each watch term. Reddit comments count as a separate search.",
    cost: "One credit per search, five for LinkedIn. A pack of 20,000 credits costs £49. Checked 21 December 2026.",
  },
  scrapecreators: {
    name: "ScrapeCreators",
    terms: "https://scrapecreators.com/terms",
    setup: "Create an API key in the ScrapeCreators dashboard. Select the searches to run for each watch term. LinkedIn and X results depend on search indexing.",
    cost: "One credit per search. A pack of 25,000 credits costs US$47. Checked 21 December 2026.",
  },
};

export const REVIEW_OPTION = {
  ...SOCIAL_OPTIONS.socialcrawl,
  setup: "Create a SocialCrawl key. Add up to ten listings, one per line. Use trustpilot and a domain, g2 and a product slug, google and a place ID, play and an Android package name, or apple and a numeric app ID. App stores use the provider’s default region.",
  cost: "Three credits per Google listing, five per other listing per read. A pack of 20,000 credits costs £49. Checked 21 December 2026.",
};

export const SOCIAL_SETUP = "Select a provider and networks, add a key and confirm permission to share terms and keep links.";
export const REVIEW_SETUP = "Add a SocialCrawl key and review listings, then confirm permission to read and keep links.";
export const SOCIAL_PACE = "Hourly, one request per term and selected search, up to 120 requests per UTC day. Watch terms go to the provider.";
export const REVIEW_PACE = "Every six hours, one request per listing, up to 40 requests per UTC day. Only listing IDs go to the provider.";
