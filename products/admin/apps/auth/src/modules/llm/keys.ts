import { asc, eq } from "drizzle-orm";
import { AI_PROVIDERS, detectAiProvider, type AiService } from "@codefox/shared/ai/providers.ts";
import { CURRENT_KEY_VERSION, decryptSecret, encryptSecret } from "@/common/crypto";
import type { Db, DbOrTx } from "@/db/client";
import { identities, llmProviderKeys } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import {
  EMBED_SHARED_PROVIDER,
  IMAGE_SHARED_PROVIDER,
  PROVIDERS,
  SHARED_PROVIDER,
  isChatProvider,
  type ChatProviderId,
  type EmbedProviderId,
  type ProviderId,
} from "./providers";

/**
 * A pasted key is read before the vendor's env key; removing it falls back to the env key. A named vendor wins
 * over the key's shape (`detectAiProvider`).
 * A key's value is written once, encrypted, and never read back to anyone: not to the page, the audit log or a
 * log line.
 */

export type KeyVia = "key_prefix" | "chosen";

/** Decrypted, by vendor. Built per request; never cached or logged. */
export type StoredProviderKeys = ReadonlyMap<string, string>;

const NO_STORED_KEYS: StoredProviderKeys = new Map();

export type PasteableProviderId = ChatProviderId | EmbedProviderId;

export const PASTEABLE_PROVIDERS: readonly PasteableProviderId[] = [
  ...(Object.keys(PROVIDERS) as ProviderId[]).filter((id): id is ChatProviderId => isChatProvider(PROVIDERS[id])),
  ...(Object.keys(EMBED_SHARED_PROVIDER) as EmbedProviderId[]),
];

function sharedProviderOf(id: PasteableProviderId) {
  return id in SHARED_PROVIDER ? SHARED_PROVIDER[id as ChatProviderId] : EMBED_SHARED_PROVIDER[id as EmbedProviderId];
}

function isEmbedOnly(id: PasteableProviderId): id is EmbedProviderId {
  return id in EMBED_SHARED_PROVIDER;
}

export class ProviderKeyRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderKeyRefused";
  }
}

const MAX_KEY_LENGTH = 512;

/**
 * Pure, and the refusal words name vendors, never the key. A bare `sk-` key is OpenAI's to the shared table
 * while DeepSeek and Moonshot issue the same shape, so those two are always chosen by name.
 */
export function placeProviderKey(
  key: string,
  chosen?: string | null,
): { ok: true; provider: PasteableProviderId; via: KeyVia } | { ok: false; message: string } {
  const trimmed = key.trim();
  if (!trimmed) return { ok: false, message: "Paste a key." };
  if (trimmed.length > MAX_KEY_LENGTH || /\s/.test(trimmed)) {
    return { ok: false, message: "That is not one key: it has spaces or line breaks in it, or is far too long." };
  }
  if (chosen) {
    if (!(PASTEABLE_PROVIDERS as readonly string[]).includes(chosen)) {
      return { ok: false, message: `${chosen} is not a vendor this gateway calls.` };
    }
    return { ok: true, provider: chosen as PasteableProviderId, via: "chosen" };
  }
  const detected = detectAiProvider({ key: trimmed });
  if (!detected.ok) {
    return { ok: false, message: "This key's shape does not say whose it is. Choose the vendor and paste it again." };
  }
  const provider = PASTEABLE_PROVIDERS.find((id) => sharedProviderOf(id) === detected.provider);
  if (!provider) {
    return {
      ok: false,
      message: `That looks like an ${AI_PROVIDERS[detected.provider].label} key, and this gateway has no ${AI_PROVIDERS[detected.provider].label} models to route to. If it is a DeepSeek or Moonshot key (they share the sk- shape), choose the vendor and paste it again.`,
    };
  }
  return { ok: true, provider, via: "key_prefix" };
}

export function keyServices(provider: PasteableProviderId): readonly AiService[] {
  // No chat tier routes to OpenAI or Voyage.
  if (isEmbedOnly(provider)) return Object.hasOwn(IMAGE_SHARED_PROVIDER, provider) ? ["embed", "image"] : ["embed"];
  // Admin embeds and draws only through its embedding and image vendors, so a chat vendor's key is never shown
  // as one that does.
  return AI_PROVIDERS[SHARED_PROVIDER[provider]].services.filter((s) => s !== "embed" && s !== "image");
}

/**
 * Read once per gateway request, so a key pasted a second ago is live. An unreadable table or a key that no
 * longer decrypts is logged by vendor name and left out, so that vendor falls back to its env key and is never
 * called with a wrong value.
 */
export async function loadStoredProviderKeys(db: DbOrTx): Promise<StoredProviderKeys> {
  let rows: { provider: string; keyEncrypted: string; keyVersion: number }[];
  try {
    rows = await db
      .select({ provider: llmProviderKeys.provider, keyEncrypted: llmProviderKeys.keyEncrypted, keyVersion: llmProviderKeys.keyVersion })
      .from(llmProviderKeys);
  } catch {
    console.error("[llm-gateway] pasted vendor keys unreadable; using env keys only");
    return NO_STORED_KEYS;
  }
  const keys = new Map<string, string>();
  for (const row of rows) {
    try {
      keys.set(row.provider, decryptSecret(row.keyEncrypted, "llm_key", row.keyVersion));
    } catch {
      console.error(`[llm-gateway] pasted key for ${row.provider} does not decrypt; skipped`);
    }
  }
  return keys;
}

export interface ProviderKeyRow {
  provider: string;
  via: KeyVia;
  addedAt: Date;
  addedByName: string | null;
  addedByEmail: string | null;
}

/** Never a value, not even a fragment of one. */
export async function listProviderKeys(db: DbOrTx): Promise<ProviderKeyRow[]> {
  const rows = await db
    .select({
      provider: llmProviderKeys.provider,
      via: llmProviderKeys.via,
      addedAt: llmProviderKeys.addedAt,
      addedByName: identities.name,
      addedByEmail: identities.email,
    })
    .from(llmProviderKeys)
    .leftJoin(identities, eq(identities.id, llmProviderKeys.addedBy))
    .orderBy(asc(llmProviderKeys.provider));
  return rows.map((row) => ({ ...row, via: row.via === "chosen" ? "chosen" : "key_prefix" }));
}

/**
 * Replaces that vendor's earlier key, audited in the same transaction. The audit row says which vendor and
 * how, never the key.
 */
export async function saveProviderKey(
  db: Db,
  input: { key: string; chosen?: string | null; actorIdentityId: string | null },
): Promise<{ provider: PasteableProviderId; via: KeyVia; replaced: boolean }> {
  const placed = placeProviderKey(input.key, input.chosen);
  if (!placed.ok) throw new ProviderKeyRefused(placed.message);
  const { provider, via } = placed;
  const keyEncrypted = encryptSecret(input.key.trim(), "llm_key");
  return db.transaction(async (tx) => {
    const before = await tx
      .select({ via: llmProviderKeys.via })
      .from(llmProviderKeys)
      .where(eq(llmProviderKeys.provider, provider));
    await tx
      .insert(llmProviderKeys)
      .values({ provider, keyEncrypted, keyVersion: CURRENT_KEY_VERSION, via, addedBy: input.actorIdentityId })
      .onConflictDoUpdate({
        target: llmProviderKeys.provider,
        set: { keyEncrypted, keyVersion: CURRENT_KEY_VERSION, via, addedBy: input.actorIdentityId, addedAt: new Date() },
      });
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: before.length ? "llm_provider_key.replaced" : "llm_provider_key.added",
      entityType: "llm_provider_key",
      entityId: provider,
      before: before[0] ? { provider, via: before[0].via } : null,
      after: { provider, via },
    });
    return { provider, via, replaced: before.length > 0 };
  });
}

export async function removeProviderKey(db: Db, input: { provider: string; actorIdentityId: string | null }): Promise<boolean> {
  return db.transaction(async (tx) => {
    const removed = await tx
      .delete(llmProviderKeys)
      .where(eq(llmProviderKeys.provider, input.provider))
      .returning({ via: llmProviderKeys.via });
    if (removed.length === 0) return false;
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "llm_provider_key.removed",
      entityType: "llm_provider_key",
      entityId: input.provider,
      before: { provider: input.provider, via: removed[0]!.via },
      after: null,
    });
    return true;
  });
}
