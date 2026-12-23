import { getRecordOp, updateRecordOp } from "@/lib/api/operations";
import { route } from "@/lib/api/rest";

export const dynamic = "force-dynamic";

export const GET = route(getRecordOp, { input: ({ params }) => ({ record: params.id }) });

export const PATCH = route(updateRecordOp, { body: true, input: ({ params, body }) => ({ ...body, record: params.id }) });
