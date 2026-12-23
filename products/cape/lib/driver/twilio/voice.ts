import type { Attributes } from "@/lib/driver/xml";
import { POLLY_VOICES, type SayLanguage } from "@/lib/prompts/say-language";

/**
 * The voice a prompt is read in: the Polly neural voice of its tenant's home-country language, else Ayanda (en-ZA). A
 * `voice` whose `language` does not match can fail the `<Say>`, so the two are sent together. `CAPE_TWILIO_VOICE`
 * overrides every language and is sent alone; `default` sends no voice attribute. Read directly, not through `env()`,
 * so the renderers stay free of the rest of the configuration.
 */
const DEFAULT_TWILIO_VOICE = POLLY_VOICES["en-ZA"];
const DEFAULT_TWILIO_LANGUAGE = "en-ZA";
const TWILIO_CONSOLE_DEFAULT = "default";
const TWILIO_VOICE_PATTERN = /^(default|man|woman|alice|[A-Za-z]+(\.[A-Za-z0-9_-]+){1,3})$/;

export function twilioSayAttributes(language?: SayLanguage): Attributes {
  const configured = process.env.CAPE_TWILIO_VOICE;
  if (!configured || !TWILIO_VOICE_PATTERN.test(configured))
    return language ? { voice: POLLY_VOICES[language], language } : { voice: DEFAULT_TWILIO_VOICE, language: DEFAULT_TWILIO_LANGUAGE };
  return configured === TWILIO_CONSOLE_DEFAULT ? {} : { voice: configured };
}
