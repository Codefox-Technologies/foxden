import { auth } from "@/lib/auth/kit";

/** Admin saying this browser signed out of the suite: ends the sessions carrying its `sid` (the kit's `backchannelLogout`). */
export const POST = auth.backchannelLogout;
