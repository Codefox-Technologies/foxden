import { and, eq } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { EmbedTier, ImageTier, SpeakTier, TranscribeTier } from "@codefox/shared/ai/core.ts";
import type { DbOrTx } from "@/db/client";
import { llmRoutingPolicy } from "@/db/schema";
import { embeddingProviderFor, imageProviderFor, isRetiredImageModel, speechProviderFor, transcriptionProviderFor } from "./pricing";
import type { ProviderId } from "./providers";

/**
 * Routing for `transcribe`, `speak`, `embed` and `image`, as `policy.ts` routes the chat tiers. Kept apart
 * because each routes only to its own list in `pricing.ts`, never to `MODELS`, and a chat tier never to one of
 * these; `upsertRoutingPolicy` asks {@link audioRoutingCheck} before it writes.
 * A retired image model is never routed: a stored row naming one resolves to the default, and a write naming
 * one is refused.
 */

export type AudioTier = TranscribeTier | SpeakTier | EmbedTier | ImageTier;
export const AUDIO_TIERS: readonly AudioTier[] = ["transcribe", "speak", "embed", "image"];

export function isAudioTier(tier: string): tier is AudioTier {
  return (AUDIO_TIERS as readonly string[]).includes(tier);
}

/**
 * The column is NOT NULL and means nothing to these models (never billed by output tokens): such rows store
 * this, and nothing reads it.
 */
export const AUDIO_ROUTE_MAX_OUTPUT_TOKENS = 1;

/** Pure: no DB, no throw. */
export function defaultAudioRouting(_app: AppId, tier: AudioTier): { model: string } {
  switch (tier) {
    case "transcribe":
      return { model: "whisper-large-v3-turbo" };
    case "speak":
      return { model: "canopylabs/orpheus-v1-english" };
    case "embed":
      // The cheapest priced model that shortens to whatever length a product stores.
      return { model: "text-embedding-3-small" };
    case "image":
      // Not gpt-image-1: OpenAI shut it down.
      return { model: "gpt-image-2.6-flare" };
    default: {
      const exhaustive: never = tier;
      throw new Error(`audio-routing.ts: no default for tier ${String(exhaustive)}`);
    }
  }
}

/** `null` when `model` is not of that tier's kind. */
export function audioModelProvider(tier: AudioTier, model: string): ProviderId | null {
  switch (tier) {
    case "transcribe":
      return transcriptionProviderFor(model);
    case "embed":
      return embeddingProviderFor(model);
    case "image":
      return imageProviderFor(model);
    case "speak":
      return speechProviderFor(model);
  }
}

const KIND: Record<AudioTier, string> = { transcribe: "transcription", speak: "speech", embed: "embedding", image: "picture" };

/**
 * `null` when `tier` is not one of these (the chat checks apply), the vendor when the model is of the tier's
 * kind, else the refusal.
 */
export function audioRoutingCheck(tier: string, model: string): null | { provider: ProviderId } | { refusal: string } {
  if (!isAudioTier(tier)) return null;
  if (tier === "image" && isRetiredImageModel(model)) {
    return { refusal: `${model} is no longer offered by its vendor; the image tier routes to ${defaultAudioRouting("library", "image").model} or another current model.` };
  }
  const provider = audioModelProvider(tier, model);
  return provider ? { provider } : { refusal: `${model} is not a ${KIND[tier]} model; the ${tier} tier routes only to one.` };
}

/** A row naming a model of another kind, possible only by hand, falls back to the default. */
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
