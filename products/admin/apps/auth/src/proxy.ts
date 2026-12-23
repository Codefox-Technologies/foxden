import { NextResponse, type NextRequest } from "next/server";
import { REQUEST_PATH_HEADER, requestPathOf } from "@codefox/shared/auth/return-path.ts";

/**
 * A server component cannot read its own address, so this tells the guard (`lib/session.ts`) where to bring a
 * person back to. It decides nothing about access, and whatever a browser sends under the header's name is
 * written over.
 */
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.set(REQUEST_PATH_HEADER, requestPathOf(request.nextUrl));
  return NextResponse.next({ request: { headers } });
}

/** Pages only: no API route, none of the framework's files, nothing with a file's name. */
export const config = { matcher: ["/((?!api/|_next/|.*\\..*).*)"] };
