import { route } from "@/lib/api/rest";
import { recordSlaOp } from "@/lib/cfg/api";

export const dynamic = "force-dynamic";

/** 404 if the caller can't read the record. */
export const GET = route(recordSlaOp, { input: ({ params }) => ({ id: params.id }) });
