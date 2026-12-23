import { createHash } from "node:crypto";
import { hmacHex } from "@codefox/shared/contracts/hmac.ts";
import { safeEqual } from "@codefox/shared/crypto/purpose-keys.ts";
import { stat } from "node:fs/promises";
import path from "node:path";

/** The absolute file for a storage key, or null when it would escape STORAGE_DIR. */
export function audioFile(storageDir: string, storageKey: string): string | null {
  const root = path.resolve(storageDir), file = path.resolve(root, storageKey);
  return file.startsWith(root + path.sep) ? file : null;
}

/** The engine checks this before it commits a plan that plays the file: a caller never hears silence. */
export async function audioOnDisk(storageDir: string, storageKey: string): Promise<boolean> {
  const file = audioFile(storageDir, storageKey);
  if (!file) return false;
  return stat(file).then(s => s.isFile() && s.size > 0, () => false);
}

/**
 * Public, because the carriers' `<Play>` fetcher sends no credentials: the URL itself is the grant, an HMAC of the
 * audio id under a key derived from APP_SECRET. Rotating APP_SECRET retires every URL at once.
 */
const PROMPT_AUDIO_PATH = "/api/voice/prompt-audio";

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
