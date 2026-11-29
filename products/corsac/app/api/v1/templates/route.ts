import { createFromUpload, listByKind } from "@/lib/api/document-routes";
import { createTemplateFieldsSchema } from "./schemas";

/** POST /api/v1/templates — create an empty template from a multipart PDF upload (spec §8). */
export async function POST(req: Request): Promise<Response> {
  return createFromUpload(req, "template", createTemplateFieldsSchema);
}

/** GET /api/v1/templates — keyset-paginated list; test_mode hidden unless ?include_test=true. */
export async function GET(req: Request): Promise<Response> {
  return listByKind(req, "template");
}
