import { restoreRecordOp } from "@/lib/api/operations";
import { route } from "@/lib/api/rest";

export const dynamic = "force-dynamic";

export const POST = route(restoreRecordOp, { input: ({ params }) => ({ record: params.id }) });
