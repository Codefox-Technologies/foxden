import { route } from "@/lib/api/rest";
import { slaQueueOp } from "@/lib/cfg/api";

export const dynamic = "force-dynamic";

/** Only records the caller can read, soonest breach first. */
export const GET = route(slaQueueOp, { input: ({ req }) => Object.fromEntries(new URL(req.url).searchParams) });
