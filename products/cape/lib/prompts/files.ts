import { createHash } from "node:crypto";
import { hmacHex } from "@codefox/shared/contracts/hmac.ts";
import { safeEqual } from "@codefox/shared/crypto/purpose-keys.ts";
import { stat } from "node:fs/promises";
import path from "node:path";

/**
 * Where a prompt's audio lives and the URL a carrier fetches it by (0078) — the light half of `./audio.ts`, imported
 * by the engine when it commits a plan and by the public audio route, neither of which makes or stores audio.
 */

/** The absolute file for a storage key, or null when it would escape STORAGE_DIR. */
export function audioFile(storageDir: string, storageKey: string): string | null {
  const root = path.resolve(storageDir), file = path.resolve(root, storageKey);
  return file.startsWith(root + path.sep) ? file : null;
}

/** Whether a stored file is present — the engine checks before it commits a plan that plays it (never silent). */
export async function audioOnDisk(storageDir: string, storageKey: string): Promise<boolean> {
  const file = audioFile(storageDir, storageKey);
  if (!file) return false;
  return stat(file).then(s => s.isFile() && s.size > 0, () => false);
}

/**
 * `<base>/api/voice/prompt-audio/<pau_id>?s=<sig>` — public, as the carriers' `<Play>` fetcher sends no credentials,
 * so the URL itself is the grant: an HMAC of the audio id under a key derived from APP_SECRET. An id alone plays
 * nothing, and rotating APP_SECRET retires every URL at once.
 */
export const PROMPT_AUDIO_PATH = "/api/voice/prompt-audio";

function signatureOf(secret: string, audioId: string): string {
  return hmacHex(createHash("sha256").update("cape/prompt-audio/v1\0").update(secret).digest(), audioId).slice(0, 32);
}

export function promptAudioUrl(baseUrl: string, secret: string, audioId: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${PROMPT_AUDIO_PATH}/${audioId}?s=${signatureOf(secret, audioId)}`;
}

export function verifyPromptAudioSignature(secret: string, audioId: string, given: string | null): boolean {
  if (!given || !/^[0-9a-f]{32}$/.test(given)) return false;
  return safeEqual(signatureOf(secret, audioId), given);
}
