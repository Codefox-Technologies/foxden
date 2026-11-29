import { env } from "@/config/env";
import { db } from "@/db/client";
import { readCappedBody, transferRefusal } from "@/modules/suite-files/http";
import { checkTransferToken, completeUpload } from "@/modules/suite-files/service";
import { MAX_FILE_BYTES } from "@/suite-mcp/files";

/**
 * `PUT /api/suite/files/upload/<token>`: the bytes of a file `codefox_upload_file` handed out an
 * upload URL for, sent by an agent's shell (`curl -T <path> "<url>"`) so they never pass through the
 * model. The token is the whole credential: signed for this file and its owner, live for 15 minutes,
 * single-use (`modules/suite-files/token.ts`). Its signature, direction, file, owner and expiry are
 * checked before the body is read, and the body is read to `MAX_FILE_BYTES` at most (nginx allows this
 * location 55 MB, every other one far less). The token is redeemed only in the transaction that stores
 * the bytes (`completeUpload`), so an upload refused for its size, the quota or a broken body can be
 * sent again with the same URL, while a PUT after a stored upload is refused unread. Expiry is judged
 * when the PUT is accepted, so an upload begun in time is not lost for finishing late. The type is
 * sniffed from the bytes.
 */
export const dynamic = "force-dynamic";

export async function PUT(request: Request, context: { params: Promise<{ token: string }> }): Promise<Response> {
  if (env().MCP_DISABLED) return transferRefusal("disabled");
  const { token } = await context.params;
  const accepted = await checkTransferToken(db, token, "upload");
  if (!accepted.ok) {
    console.warn(`[suite-files] upload refused code=${accepted.code}`);
    return transferRefusal(accepted.code);
  }
  const body = await readCappedBody(request, MAX_FILE_BYTES);
  if (!body.ok) {
    console.warn(`[suite-files] upload refused file=${accepted.file.id} code=${body.code}`);
    return transferRefusal(body.code);
  }
  const done = await completeUpload(db, accepted, body.bytes);
  if (!done.ok) {
    console.warn(`[suite-files] upload refused file=${accepted.file.id} code=${done.code}`);
    return transferRefusal(done.code === "gone" ? "used" : done.code);
  }
  console.info(`[suite-files] uploaded file=${done.file.id} identity=${accepted.owner.identityId} bytes=${done.file.size}`);
  return Response.json(
    {
      file_id: done.file.id,
      handle: `foxden-file:${done.file.id}`,
      file_name: done.file.fileName,
      mime_type: done.file.mimeType,
      size: done.file.size,
      sha256: done.file.sha256,
      expires_at: done.file.expiresAt,
    },
    { status: 201, headers: { "cache-control": "no-store" } },
  );
}

export async function GET(): Promise<Response> {
  return Response.json({ error: "method_not_allowed" }, { status: 405, headers: { allow: "PUT" } });
}
