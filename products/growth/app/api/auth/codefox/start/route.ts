import { auth } from "@/lib/auth/kit";

/** `?next=` keeps same-origin paths only. */
export const dynamic = "force-dynamic";

export const GET = auth.codefoxStart;
