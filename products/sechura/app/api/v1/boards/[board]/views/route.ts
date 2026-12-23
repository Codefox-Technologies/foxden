import { route } from "@/lib/api/rest";
import { listViewsOp } from "@/lib/api/views";

export const dynamic = "force-dynamic";

export const GET = route(listViewsOp, { input: ({ params }) => ({ board: params.board }) });
