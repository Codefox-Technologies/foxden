/**
 * The English a carrier reads a prompt in, from the tenant's home country (Settings → Calling, 0100;).
 * Before this every prompt was read in South African English whatever the tenant's country. Now a plan's prompt
 * carries the language of its tenant's home country, and each driver (its `voice.ts`) picks the voice for it.
 *
 * South Africa gives no language at all, so a South African tenant's plans and documents stay byte for byte what they
 * were, and the driver's default voice (Ayanda) reads them. A country with no English voice of its own gets US English,
 * the neutral default. Pure: the engine reads the home country, this only maps it.
 */
export const SAY_LANGUAGES = ["en-ZA", "en-GB", "en-IE", "en-AU", "en-NZ", "en-IN", "en-US"] as const;
export type SayLanguage = (typeof SAY_LANGUAGES)[number];

const BY_COUNTRY: Record<string, SayLanguage> = { GB: "en-GB", IE: "en-IE", AU: "en-AU", NZ: "en-NZ", IN: "en-IN" };

/** The language for a home country: none for South Africa (the default voice), else its English, else US English. */
export function sayLanguageFor(homeCountry: string): SayLanguage | undefined {
  if (homeCountry === "ZA") return undefined;
  return BY_COUNTRY[homeCountry] ?? "en-US";
}

/**
 * Amazon Polly's neural voice for each language, the same on both carriers. Each is listed for its language by Twilio
 * (twilio.com/docs/voice/twiml/say/text-speech) and by Amazon Polly (docs.aws.amazon.com/polly/latest/dg/available-voices.html),
 * read. Telnyx takes any Polly voice as `Polly.<Voice>-Neural` and publishes no list of its own
 * (developers.telnyx.com, TeXML `<Say>`), so the same names go to it.
 */
export const POLLY_VOICES: Record<SayLanguage, string> = {
  "en-ZA": "Polly.Ayanda-Neural", "en-GB": "Polly.Amy-Neural", "en-US": "Polly.Joanna-Neural", "en-AU": "Polly.Olivia-Neural",
  "en-NZ": "Polly.Aria-Neural", "en-IN": "Polly.Kajal-Neural", "en-IE": "Polly.Niamh-Neural",
};
