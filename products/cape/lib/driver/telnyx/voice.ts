import { POLLY_VOICES, type SayLanguage } from "@/lib/prompts/say-language";

/**
 * A prompt is read in the Polly neural voice of its tenant's home-country language; one with none keeps Ayanda (South African English). TeXML ignores
 * `language` beside a Polly voice, so only `voice` is sent. `CAPE_TELNYX_VOICE` overrides every language. Read directly, not through `env()`, so the
 * renderers stay free of the rest of the configuration.
 */
const DEFAULT_TELNYX_VOICE = POLLY_VOICES["en-ZA"];
const TELNYX_VOICE_PATTERN = /^(man|woman|alice|[A-Za-z]+(\.[A-Za-z0-9_-]+){1,3})$/;

export function telnyxVoice(language?: SayLanguage): string {
  const configured = process.env.CAPE_TELNYX_VOICE;
  if (configured && TELNYX_VOICE_PATTERN.test(configured)) return configured;
  return language ? POLLY_VOICES[language] : DEFAULT_TELNYX_VOICE;
}
