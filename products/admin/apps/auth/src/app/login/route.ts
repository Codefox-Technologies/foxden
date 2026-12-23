import { NextResponse } from "next/server";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { appUrl } from "@/lib/app-url";

/**
 * The address most of the suite's products use, so it leads to `/signin` with a safe `next` and nothing else.
 * Built on `APP_ORIGIN`, never on the request's address (`lib/app-url.ts`).
 */
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const next = safeReturnPath(new URL(request.url).searchParams.get("next"));
  return NextResponse.redirect(appUrl(next ? `/signin?next=${encodeURIComponent(next)}` : "/signin"), 307);
}
