import { commentOnRecordOp } from "@/lib/api/operations";
import { route } from "@/lib/api/rest";

export const dynamic = "force-dynamic";

export const POST = route(commentOnRecordOp, { body: true, status: 201, input: ({ params, body }) => ({ ...body, record: params.id }) });
