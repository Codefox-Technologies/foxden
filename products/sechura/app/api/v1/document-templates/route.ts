import { route } from "@/lib/api/rest";
import { createTemplateOp, listTemplatesOp } from "@/lib/documents/api";

export const dynamic = "force-dynamic";

export const GET = route(listTemplatesOp);
/** Admins only, never over a machine credential. */
export const POST = route(createTemplateOp, { body: true, status: 201 });
