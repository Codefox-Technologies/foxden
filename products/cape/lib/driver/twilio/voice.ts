import type { Attributes } from "@/lib/driver/xml";
import { POLLY_VOICES, type SayLanguage } from "@/lib/prompts/say-language";

/**
 * The voice Cape's TwiML prompts speak in when the carrier reads the words (0078). With no `voice` Twilio uses its
 * basic `man`/`woman` voices, the robotic default Telnyx's was earlier; Ayanda is Amazon Polly's South
 * African English neural voice, the one Telnyx already speaks in (`../telnyx/voice.ts`), so both carriers sound alike.
 * Twilio lists it ("en-ZA, Neural, Female, Polly, Ayanda-Neural",
 * twilio.com/docs/voice/twiml/say/text-speech, read) and warns that a `voice` whose `language` does not
 * match can fail the `<Say>`, so the default sends both: `voice="Polly.Ayanda-Neural" language="en-ZA"`. Unlike the
 * basic voices it is billed, in blocks of 100 characters (Twilio's Voice pricing page has the rate).
 *
 * A prompt carries the language of its tenant's home country (`lib/prompts/say-language.ts`) and is read
 * in that language's Polly neural voice, sent with its `language` (each is on the same Twilio list); a prompt with none
 * (a South African tenant, a plan from before) keeps Ayanda and en-ZA.
 *
 * `CAPE_TWILIO_VOICE` overrides every language per instance:
 *  - a voice (`man`, `woman`, `alice`, `Polly.<Voice>`, `Google.<Voice>` …) is sent as `voice` alone, so Twilio
 *    speaks it in that voice's own language;
 *  - `default` sends no voice attribute at all — Twilio's Console default for the account (its TTS settings page).
 * `lib/config/env.ts` refuses a malformed value at startup; here one is ignored. Read here directly, not through
 * `env()`, so the renderers stay pure of the rest of the configuration — as `telnyxVoice()` is.
 */
export const DEFAULT_TWILIO_VOICE = POLLY_VOICES["en-ZA"];
export const DEFAULT_TWILIO_LANGUAGE = "en-ZA";
/** The override that means "send no voice attribute". */
export const TWILIO_CONSOLE_DEFAULT = "default";
export const TWILIO_VOICE_PATTERN = /^(default|man|woman|alice|[A-Za-z]+(\.[A-Za-z0-9_-]+){1,3})$/;

/** The `<Say>` attributes for the carrier voice: the language's voice with its language, an override's voice alone, or none. */
export function twilioSayAttributes(language?: SayLanguage): Attributes {
  const configured = process.env.CAPE_TWILIO_VOICE;
  if (!configured || !TWILIO_VOICE_PATTERN.test(configured))
    return language ? { voice: POLLY_VOICES[language], language } : { voice: DEFAULT_TWILIO_VOICE, language: DEFAULT_TWILIO_LANGUAGE };
  return configured === TWILIO_CONSOLE_DEFAULT ? {} : { voice: configured };
}
