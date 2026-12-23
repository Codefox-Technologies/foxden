import { route } from "@/lib/api/rest";
import { listDocumentsOp, requestRenderOp } from "@/lib/documents/api";

export const dynamic = "force-dynamic";

/** Only documents the caller can fully read. */
export const GET = route(listDocumentsOp, { input: ({ params }) => ({ record: params.id }) });
/** Rendered on the worker, as the caller. */
export const POST = route(requestRenderOp, { body: true, status: 202, input: ({ params, body }) => ({ ...body, record: params.id }) });
