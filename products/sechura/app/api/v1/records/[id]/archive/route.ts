import { archiveRecordOp } from "@/lib/api/operations";
import { route } from "@/lib/api/rest";

export const dynamic = "force-dynamic";

export const POST = route(archiveRecordOp, { input: ({ params }) => ({ record: params.id }) });
