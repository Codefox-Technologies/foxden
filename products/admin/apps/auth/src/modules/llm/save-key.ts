import type { Db } from "@/db/client";
import { checkProviderKey, type KeyCheck } from "./check-key";
import { placeProviderKey, ProviderKeyRefused, saveProviderKey, type KeyVia, type PasteableProviderId } from "./keys";
import { PROVIDERS } from "./providers";

/**
 * The console's form and the MCP tool both come here. A key the vendor refuses is not stored; one it could not
 * be asked about is stored and answered `unchecked`. Nothing here returns, logs or audits the key.
 */
export async function checkAndSaveProviderKey(
  db: Db,
  input: { key: string; chosen?: string | null; actorIdentityId: string },
): Promise<{ provider: PasteableProviderId; via: KeyVia; replaced: boolean; check: Exclude<KeyCheck, "refused"> }> {
  const placed = placeProviderKey(input.key, input.chosen);
  if (!placed.ok) throw new ProviderKeyRefused(placed.message);
  const check = await checkProviderKey(placed.provider, input.key.trim());
  if (check === "refused") {
    // A bare sk- key is OpenAI's by its shape, and DeepSeek and Moonshot issue the same one: say so when OpenAI
    // refuses it.
    const sharedShape = placed.via === "key_prefix" && placed.provider === "openai"
      ? " If it is a DeepSeek or Moonshot key (they share the sk- shape), choose the vendor and paste it again."
      : "";
    throw new ProviderKeyRefused(`${PROVIDERS[placed.provider].label} did not accept this key. Check it and paste it again. Nothing was saved.${sharedShape}`);
  }
  const saved = await saveProviderKey(db, { key: input.key, chosen: input.chosen, actorIdentityId: input.actorIdentityId });
  return { ...saved, check };
}
