import { readFile } from "@/lib/core/card/files";
import { withReadSnapshot } from "@/lib/db/tx";
import { attachment, errorResponse } from "@/lib/io/http";
import { fileReader } from "@/lib/io/file-serve";

/**
 * Only through a record the reader can see; always a download. A signed link (`?t=`) is read as the person it
 * was made for, with the same access check at the moment it is opened.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = (await params).id;
  const actor = await fileReader(req, id, "download");
  if (actor instanceof Response) return actor;
  try {
    const f = await withReadSnapshot((tx) => readFile(tx, actor, id));
    return attachment(f.bytes, f.name, f.contentType);
  } catch (e) {
    return errorResponse(e);
  }
}
