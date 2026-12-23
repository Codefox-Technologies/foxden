import { createFromUpload, listByKind } from "@/lib/api/document-routes";
import { createDocumentFieldsSchema } from "./schemas";

export async function POST(req: Request): Promise<Response> {
  return createFromUpload(req, "document", createDocumentFieldsSchema);
}

/** Test documents are hidden unless ?include_test=true. */
export async function GET(req: Request): Promise<Response> {
  return listByKind(req, "document");
}
