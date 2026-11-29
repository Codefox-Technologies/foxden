import { createFromUpload, listByKind } from "@/lib/api/document-routes";
import { createDocumentFieldsSchema } from "./schemas";

/** POST /api/v1/documents — create a draft from a multipart PDF upload (spec §8). */
export async function POST(req: Request): Promise<Response> {
  return createFromUpload(req, "document", createDocumentFieldsSchema);
}

/** GET /api/v1/documents — keyset-paginated list; test_mode hidden unless ?include_test=true. */
export async function GET(req: Request): Promise<Response> {
  return listByKind(req, "document"); // templates live under GET /templates
}
