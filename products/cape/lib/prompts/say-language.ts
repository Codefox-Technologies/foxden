/**
 * South Africa gives no language at all, so its tenants' plans stay byte for byte the same and the driver's default
 * voice reads them.
 */
export const SAY_LANGUAGES = ["en-ZA", "en-GB", "en-IE", "en-AU", "en-NZ", "en-IN", "en-US"] as const;
export type SayLanguage = (typeof SAY_LANGUAGES)[number];

const BY_COUNTRY: Record<string, SayLanguage> = { GB: "en-GB", IE: "en-IE", AU: "en-AU", NZ: "en-NZ", IN: "en-IN" };

export function sayLanguageFor(homeCountry: string): SayLanguage | undefined {
  if (homeCountry === "ZA") return undefined;
  return BY_COUNTRY[homeCountry] ?? "en-US";
}

/**
 * Each must be a voice both carriers take: Twilio lists them per language, and Telnyx takes any Polly voice as
 * `Polly.<Voice>-Neural`.
 */
export const POLLY_VOICES: Record<SayLanguage, string> = {
  "en-ZA": "Polly.Ayanda-Neural", "en-GB": "Polly.Amy-Neural", "en-US": "Polly.Joanna-Neural", "en-AU": "Polly.Olivia-Neural",
  "en-NZ": "Polly.Aria-Neural", "en-IN": "Polly.Kajal-Neural", "en-IE": "Polly.Niamh-Neural",
};
