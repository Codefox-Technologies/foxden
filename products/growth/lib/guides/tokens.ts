import { newId } from "@/lib/ids";
import { linkTokens } from "@/lib/links/secrets";

/**
 * Over the request's id alone, so a later email's link and an earlier one are the same link; read with a previous
 * `APP_SECRET` too. A wire format: never change the namespace or the parts.
 */

const download = linkTokens("guide-download");
/**
 * The link a page offers at once. Whoever typed the address holds it, so it proves nothing: its downloads count, and
 * never fill the contact or tell Fennec.
 */
const pageDownload = linkTokens("guide-download-page");

const ID = /^grq_[0-9A-Za-z]{16}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{43}$/;
/** `lib/pages/form-script.ts` accepts the same shape. */
export const DOWNLOAD_TOKEN = /^[A-Za-z0-9._~-]{20,400}$/;

export const downloadToken = (requestId: string): string => `${requestId}.${download.mint([requestId])}`;
export const pageDownloadToken = (requestId: string): string => `${requestId}.p.${pageDownload.mint([requestId])}`;

/** Null when this server did not sign it. */
export function readDownloadToken(token: unknown): { requestId: string; by: "email" | "page" } | null {
  if (typeof token !== "string" || !DOWNLOAD_TOKEN.test(token)) return null;
  const parts = token.split(".");
  if (parts.length === 3 && parts[1] === "p") {
    const [id, , signature] = parts as [string, string, string];
    if (!ID.test(id) || !SIGNATURE.test(signature)) return null;
    return pageDownload.verify([id], signature) ? { requestId: id, by: "page" } : null;
  }
  if (parts.length !== 2) return null;
  const [id, signature] = parts as [string, string];
  if (!ID.test(id) || !SIGNATURE.test(signature)) return null;
  return download.verify([id], signature) ? { requestId: id, by: "email" } : null;
}

/** For a request that was never kept (a machine): well formed like any other, so its answer reads alike. */
export const decoyDownloadToken = (): string => pageDownloadToken(newId("grq"));
