import { POLLY_VOICES, type SayLanguage } from "@/lib/prompts/say-language";

/**
 * The voice Cape's TeXML prompts speak in. With no `voice` Telnyx uses its
 * basic TTS, which the founder found robotic. Ayanda is Amazon
 * Polly's South African English neural voice, Cape's first market, and Polly
 * voices need no separate provider key on Telnyx
 * (developers.telnyx.com/docs/voice/programmable-voice/texml-verbs/say).
 *
 * A prompt carries the language of its tenant's home country
 * (`lib/prompts/say-language.ts`), and is read in that language's Polly neural
 * voice; a prompt with none (a South African tenant, a plan from before) keeps
 * Ayanda. TeXML ignores `language` beside a Polly voice, so only `voice` is sent.
 * `CAPE_TELNYX_VOICE` still overrides every language per instance;
 * `lib/config/env.ts` refuses a malformed value at startup. Read here directly,
 * not through `env()`, so the renderers stay pure of the rest of the configuration.
 */
export const DEFAULT_TELNYX_VOICE = POLLY_VOICES["en-ZA"];
export const TELNYX_VOICE_PATTERN = /^(man|woman|alice|[A-Za-z]+(\.[A-Za-z0-9_-]+){1,3})$/;

export function telnyxVoice(language?: SayLanguage): string {
  const configured = process.env.CAPE_TELNYX_VOICE;
  if (configured && TELNYX_VOICE_PATTERN.test(configured)) return configured;
  return language ? POLLY_VOICES[language] : DEFAULT_TELNYX_VOICE;
}
