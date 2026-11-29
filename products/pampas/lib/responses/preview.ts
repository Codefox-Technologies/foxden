import { createCapabilityTokens } from "@codefox/shared/crypto/capability-token.ts";
import { env } from "@/lib/config/env";

/** Signs `preview:<formId>:<versionId>` — a draft version is only previewable by whoever holds this. */
const previewTokens = createCapabilityTokens({ secret: () => env().APP_SECRET, namespace: "preview" });

// ponytail: legacy pair. Nothing mints it any more; the drafts route still honours links
// minted before the builder's Preview moved to `mintDraftPreviewToken` (they force test mode).
export function mintPreviewToken(formId: string, versionId: string): string {
  return previewTokens.mint([formId, versionId]);
}

export function verifyPreviewToken(
  token: string,
  formId: string,
  versionId: string,
): boolean {
  return previewTokens.verify([formId, versionId], token);
}

/** Signs `preview-draft:<formId>:<expiresMs>` — the builder's Preview of the WORKING definition. */
const draftPreviewTokens = createCapabilityTokens({ secret: () => env().APP_SECRET, namespace: "preview-draft" });
export const DRAFT_PREVIEW_TTL_MS = 60 * 60 * 1000;

/** `<expiresMs>.<sig>`: scoped to one form, good for an hour. */
export function mintDraftPreviewToken(formId: string, now = Date.now()): string {
  const expiresMs = now + DRAFT_PREVIEW_TTL_MS;
  return `${expiresMs}.${draftPreviewTokens.mint([formId], { expiresMs })}`;
}

export function verifyDraftPreviewToken(token: string, formId: string, now = Date.now()): boolean {
  const dot = token.indexOf(".");
  if (dot < 0) return false;
  return draftPreviewTokens.verifyExpiring([formId], token.slice(0, dot), token.slice(dot + 1), now);
}
