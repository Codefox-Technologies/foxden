import { auth } from "@/lib/auth/kit";

export const dynamic = "force-dynamic";

/** Is this browser still signed in here? The rail's `SessionWatch` asks when a tab comes back into view (the kit's `sessionState`). */
export const GET = auth.sessionState;
