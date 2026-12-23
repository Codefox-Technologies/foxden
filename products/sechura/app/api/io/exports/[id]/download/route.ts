import { readExportDownload } from "@/lib/io/export-jobs";
import { attachment, errorResponse } from "@/lib/io/http";

/**
 * The signed link is the credential, so no session is needed: it is minted only for the requester, lives 15
 * minutes, and re-checks their access when used.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const url = new URL(req.url);
  try {
    const file = await readExportDownload((await params).id, url.searchParams.get("exp"), url.searchParams.get("sig"));
    return attachment(file.body, file.fileName, file.contentType);
  } catch (e) {
    return errorResponse(e);
  }
}
