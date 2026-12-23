import { NextResponse } from "next/server";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { appUrl } from "@/lib/app-url";
import { endSuiteInBrowser } from "@/lib/session";

/**
 * POST only: any page's `<img src>` could trigger a GET. No CSRF token, because the worst a forged sign-out
 * does is make somebody sign in again.
 * Signs this browser out of every product it signed into (`modules/oidc/logout.ts`). Other devices are
 * untouched.
 */
export async function POST(request: Request) {
  await endSuiteInBrowser();
  // An invitation's page signs somebody out to continue as the invited address: it names where to go on, a
  // same-origin path only.
  const form = await request.formData().catch(() => null);
  const next = safeReturnPath(typeof form?.get("next") === "string" ? (form.get("next") as string) : null);
  // `appUrl`, not `request.url`: the standalone server reports its bind address, 0.0.0.0:3000. See
  // lib/app-url.ts.
  return NextResponse.redirect(appUrl(next ?? "/signin?signed_out=1"), {
    // 303, not the default 307, which keeps the method and would POST to the sign-in page.
    status: 303,
  });
}
