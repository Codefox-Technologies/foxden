import { and, eq } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { EmbedTier, SpeakTier, TranscribeTier } from "@codefox/shared/ai/core.ts";
import type { DbOrTx } from "@/db/client";
import { llmRoutingPolicy } from "@/db/schema";
import { embeddingProviderFor, speechProviderFor, transcriptionProviderFor } from "./pricing";
import type { ProviderId } from "./providers";

/**
 * Routing for the two audio tiers — `transcribe` (speech to text) and `speak`
 * (text to speech) — the way `policy.ts` routes the chat tiers: per
 * `(app, tier)` in `llm_routing_policy`, edited in the console's Usage page,
 * with a compile-time default when no row says otherwise. a
 * product asks for the tier and never names the model (product owner:
 * "everything is done in Admin").
 *
 * Kept apart from `policy.ts` because the allowlists are different tables:
 * an audio tier routes only to a model in `pricing.ts`'s
 * `TRANSCRIPTION_MODELS` or `SPEECH_MODELS`, never `MODELS`, and a chat or
 * classifier tier never to one of these. `upsertRoutingPolicy` asks
 * {@link audioRoutingCheck} before it writes, so the refusal is the same for
 * every writer.
 *
 * `embed` (hybrid search) is routed here too: it is not audio, but
 * it is the same kind of tier (a table of its own, `EMBEDDING_MODELS`, no
 * output ceiling, billed by input alone), so the console's select and the
 * routing write need nothing new for it.
 */

export type AudioTier = TranscribeTier | SpeakTier | EmbedTier;
export const AUDIO_TIERS: readonly AudioTier[] = ["transcribe", "speak", "embed"];

export function isAudioTier(tier: string): tier is AudioTier {
  return (AUDIO_TIERS as readonly string[]).includes(tier);
}

/**
 * `llm_routing_policy.max_output_tokens` is NOT NULL and means nothing to an
 * audio model (billed by audio length or characters, never tokens): an audio
 * row stores this, the seeds (0032) included, and nothing reads it.
 */
export const AUDIO_ROUTE_MAX_OUTPUT_TOKENS = 1;

/**
 * The built-in default for an audio tier, for every app — the same purity as
 * `defaultRouting`: no DB, no throw. Each is the one model of its kind this
 * deployment prices today, and what Cape pinned before it stopped naming
 * models, so an app with no row behaves exactly as it did.
 */
export function defaultAudioRouting(_app: AppId, tier: AudioTier): { model: string } {
  switch (tier) {
    case "transcribe":
      return { model: "whisper-large-v3-turbo" };
    case "speak":
      return { model: "canopylabs/orpheus-v1-english" };
    case "embed":
      // The cheapest priced model that shortens to whatever length a product stores.
      return { model: "text-embedding-3-small" };
    default: {
      const exhaustive: never = tier;
      throw new Error(`audio-routing.ts: no default for tier ${String(exhaustive)}`);
    }
  }
}

/** The vendor that serves `model` for `tier`, or `null` when `model` is not of that tier's kind. */
export function audioModelProvider(tier: AudioTier, model: string): ProviderId | null {
  return tier === "transcribe" ? transcriptionProviderFor(model) : tier === "embed" ? embeddingProviderFor(model) : speechProviderFor(model);
}

const KIND: Record<AudioTier, string> = { transcribe: "transcription", speak: "speech", embed: "embedding" };

/**
 * What a routing write for `tier` → `model` needs to know: `null` when `tier`
 * is not an audio tier (the chat checks apply), its vendor when the model is
 * of that tier's kind, or the refusal when it is not — a chat model, a
 * classifier, the other audio kind, or a model nobody priced.
 */
export function audioRoutingCheck(tier: string, model: string): null | { provider: ProviderId } | { refusal: string } {
  if (!isAudioTier(tier)) return null;
  const provider = audioModelProvider(tier, model);
  return provider ? { provider } : { refusal: `${model} is not a ${KIND[tier]} model; the ${tier} tier routes only to one.` };
}

/**
 * The operator's `(app, tier)` row when it names a model of that tier's kind,
 * {@link defaultAudioRouting} otherwise. A row naming anything else — possible
 * only by hand, since `upsertRoutingPolicy` refuses it — falls back rather than
 * sending audio to a vendor that cannot take it.
 */
export async function resolveAudioRouting(db: DbOrTx, app: AppId, tier: AudioTier): Promise<{ model: string }> {
  const rows = await db
    .select({ model: llmRoutingPolicy.model })
    .from(llmRoutingPolicy)
    .where(and(eq(llmRoutingPolicy.app, app), eq(llmRoutingPolicy.tier, tier)))
    .limit(1);
  const model = rows[0]?.model;
  if (typeof model === "string" && audioModelProvider(tier, model)) return { model };
  return defaultAudioRouting(app, tier);
}
