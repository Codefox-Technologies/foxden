import { createCapabilityTokens } from "@codefox/shared/crypto/capability-token.ts";
import { env } from "@/lib/config/env";

/** The suite capability-token builder under a distinct namespace, so a file
 * signature never validates an export and vice versa. Shared by the bearer
 * API route and the admin-session export actions so both mint the exact
 * same URL for the same (exportId, expiresMs) pair. */
const exportTokens = createCapabilityTokens({ secret: () => env().APP_SECRET, namespace: "export" });

function sign(exportId: string, expiresMs: number): string {
  return exportTokens.mint([exportId], { expiresMs });
}

export function verifyExportSig(exportId: string, exp: string | null, sig: string | null, now = Date.now()): boolean {
  return exportTokens.verifyExpiring([exportId], exp, sig, now);
}

export function exportDownloadUrl(exportId: string, expiresMs: number): string {
  return `${env().BASE_URL}/api/v1/exports/${exportId}?exp=${expiresMs}&sig=${sign(exportId, expiresMs)}`;
}
