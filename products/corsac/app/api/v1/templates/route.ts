import { createFromUpload, listByKind } from "@/lib/api/document-routes";
import { createTemplateFieldsSchema } from "./schemas";

export async function POST(req: Request): Promise<Response> {
  return createFromUpload(req, "template", createTemplateFieldsSchema);
}

/** Test templates are hidden unless ?include_test=true. */
export async function GET(req: Request): Promise<Response> {
  return listByKind(req, "template");
}
