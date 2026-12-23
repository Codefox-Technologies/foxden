import type { AdAccountPlatform } from "@/lib/db/schema";

/**
 * From Zernio's documentation (docs.zernio.com: ad-audiences/add-users-to-ad-audience,
 * ad-audiences/replace-ad-audience-companies, products/ads/audience-compliance). A practice account works within the
 * limits of the platform it stands in for.
 */
export interface PlatformLimits {
  label: string;
  company: string;
  /** People per call: Zernio takes at most 10,000 a request. */
  audienceBatch: number;
  /** Matched people before the platform will use a list, or null. */
  minMatched: number | null;
  matchWait: string;
  listLifeWords: string | null;
  /** More the platform does with a list, in its own words, or null. */
  notes: string | null;
  identifiers: ReadonlyArray<"email" | "name" | "company">;
  /** The platform asks the caller to say the company accepted its customer-list terms (a person ticks it). */
  termsTick: boolean;
  termsWords: string;
}

export const LIMITS: Readonly<Record<AdAccountPlatform, PlatformLimits>> = {
  google: {
    label: "Google Ads",
    company: "Google",
    audienceBatch: 10_000,
    minMatched: 100,
    matchWait: "up to 48 hours",
    listLifeWords: "a person stays up to 540 days unless removed",
    notes: "Google takes first-party data only, and its Customer Match policy decides whether an account may target a list or only exclude and observe with it",
    identifiers: ["email"],
    termsTick: true,
    termsWords: "The company has not yet said it accepted Google's Customer Match terms.",
  },
  meta: {
    label: "Meta",
    company: "Meta",
    audienceBatch: 10_000,
    minMatched: null,
    matchWait: "up to 24 hours",
    listLifeWords: "Meta flags a list unused in a campaign for two years for deletion",
    notes: "the Custom Audience terms are accepted in Meta for each ad account",
    identifiers: ["email"],
    termsTick: false,
    termsWords: "Accept Meta's Custom Audience terms for this ad account in Meta, then press Check.",
  },
  linkedin: {
    label: "LinkedIn",
    company: "LinkedIn",
    audienceBatch: 10_000,
    minMatched: 300,
    matchWait: "up to 48 hours",
    listLifeWords: "a list unused for 30 days is archived, and expires after 90",
    notes: "a list made since 24 November 2026 takes the addresses at once, 5,000 a LinkedIn call; a company list changes only as a whole new list",
    identifiers: ["email", "name", "company"],
    termsTick: false,
    termsWords: "Accept LinkedIn's terms for this ad account in Campaign Manager, then press Check.",
  },
  microsoft: {
    label: "Microsoft Advertising",
    company: "Microsoft",
    audienceBatch: 10_000,
    minMatched: 300,
    matchWait: "about 48 hours",
    listLifeWords: null,
    notes: "Microsoft takes a list only once the ad account accepted its Customer Match terms in Microsoft Advertising (Tools, Audiences); Zernio never accepts them for you",
    identifiers: ["email"],
    termsTick: true,
    termsWords: "The company has not yet said it accepted Microsoft's Customer Match terms, in Microsoft Advertising under Tools, Audiences.",
  },
};

export const PLATFORM_ORDER: readonly AdAccountPlatform[] = ["google", "meta", "linkedin", "microsoft"];

/**
 * From Zernio's events endpoint: at most 1,000 events a request, how old an event may be, how long after its click it
 * may go, and whether a sent event can be restated or taken back (Google only).
 */
export interface ConversionLimits {
  maxEventAgeDays: number;
  minClickAgeHours: number;
  byAddress: boolean;
  clicks: ReadonlyArray<"gclid" | "wbraid" | "gbraid" | "fbc" | "li_fat_id" | "msclkid">;
  corrections: boolean;
  windowWords: string;
}

export const CONVERSION_BATCH = 1_000;

export interface SpendLimits {
  rereadDays: number;
  keepDays: number | null;
  words: string;
}

export const SPEND: Readonly<Record<AdAccountPlatform, SpendLimits>> = {
  google: { rereadDays: 3, keepDays: null, words: "Google: figures for the last 3 days may still change; Google freezes a month's figures at its end." },
  meta: { rereadDays: 28, keepDays: null, words: "Meta: figures can change for 28 days." },
  linkedin: { rereadDays: 7, keepDays: 365, words: "LinkedIn: daily figures carry LinkedIn's rounding of up to 3, are always shown apart, and are kept one year, as LinkedIn's terms ask." },
  microsoft: { rereadDays: 10, keepDays: null, words: "Microsoft: complete about 3 hours after the day ends; credits for invalid clicks can arrive a week later." },
};

export const CONVERSIONS: Readonly<Record<AdAccountPlatform, ConversionLimits>> = {
  google: { maxEventAgeDays: 90, minClickAgeHours: 6, byAddress: false, clicks: ["gclid", "wbraid", "gbraid"], corrections: true, windowWords: "Google 90 days after the click" },
  meta: { maxEventAgeDays: 7, minClickAgeHours: 0, byAddress: true, clicks: ["fbc"], corrections: false, windowWords: "Meta 7 days" },
  linkedin: { maxEventAgeDays: 90, minClickAgeHours: 0, byAddress: true, clicks: ["li_fat_id"], corrections: false, windowWords: "LinkedIn 90 days" },
  microsoft: { maxEventAgeDays: 90, minClickAgeHours: 0, byAddress: true, clicks: ["msclkid"], corrections: false, windowWords: "Microsoft 90 days" },
};
