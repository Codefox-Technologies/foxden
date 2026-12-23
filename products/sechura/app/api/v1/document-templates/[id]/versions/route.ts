import { route } from "@/lib/api/rest";
import { listTemplateVersionsOp } from "@/lib/cfg/api";
import { publishTemplateVersionOp } from "@/lib/documents/api";

export const dynamic = "force-dynamic";

export const GET = route(listTemplateVersionsOp, { input: ({ params }) => ({ id: params.id }) });
/** Each version is immutable. */
export const POST = route(publishTemplateVersionOp, { body: true, status: 201 });
