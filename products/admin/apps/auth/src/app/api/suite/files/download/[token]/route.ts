import { env } from "@/config/env";
import { db } from "@/db/client";
import { fileDownload, transferRefusal } from "@/modules/suite-files/http";
import { readRedeemedDownload, redeemTransferToken } from "@/modules/suite-files/service";

/**
 * `GET /api/suite/files/download/<token>`: one of a person's gateway files, by the single-use URL
 * `codefox_download_file` handed out (`curl -o <path> "<url>"`). The token is the whole credential:
 * signed for this file and its owner, live for 15 minutes, redeemed before anything is read, so the
 * URL works once. The answer is always an attachment with `nosniff` and a sandboxing CSP, and the read
 * is audited like every other.
 */
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ token: string }> }): Promise<Response> {
  if (env().MCP_DISABLED) return transferRefusal("disabled");
  const { token } = await context.params;
  const redeemed = await redeemTransferToken(db, token, "download");
  if (!redeemed.ok) {
    console.warn(`[suite-files] download refused code=${redeemed.code}`);
    return transferRefusal(redeemed.code);
  }
  const found = await readRedeemedDownload(db, redeemed.owner, redeemed.file.id);
  if (!found) return transferRefusal("not_found");
  console.info(`[suite-files] downloaded file=${found.file.id} identity=${redeemed.owner.identityId} bytes=${found.file.size}`);
  return fileDownload(found.bytes, found.file.mimeType, found.file.fileName);
}
