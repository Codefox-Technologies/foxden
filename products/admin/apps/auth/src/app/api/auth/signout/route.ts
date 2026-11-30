import { NextResponse } from "next/server";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { appUrl } from "@/lib/app-url";
import { endSuiteInBrowser } from "@/lib/session";

/**
 * Sign out. POST only, on purpose.
 *
 * A GET sign-out is triggerable by any `<img src>` on any page the admin
 * visits — harmless as attacks go, but it makes the console feel broken and it
 * is a two-line fix. The console's sign-out control is a form, and the form
 * carries no CSRF token because there is nothing to protect: the worst outcome
 * of a forged sign-out is that the admin signs in again.
 *
 * Signing out here signs this browser out of every product too (suite sign-out, `modules/oidc/logout.ts`):
 * each product this session signed into is told, and drops its session. Other devices are untouched.
 */
export async function POST(request: Request) {
  await endSuiteInBrowser();
  // An invitation's page signs somebody else out to continue as the invited address: it names where to go on, a
  // same-origin path only. Every other sign-out lands on the sign-in page.
  const form = await request.formData().catch(() => null);
  const next = safeReturnPath(typeof form?.get("next") === "string" ? (form.get("next") as string) : null);
  // `appUrl`, not `request.url`: the standalone server reports its bind address,
  // so building the Location here sent every sign-out to 0.0.0.0:3000. See the
  // note in lib/app-url.ts — this route was missed when the other four were
  // fixed, which is why it is the one the admin hit.
  return NextResponse.redirect(appUrl(next ?? "/signin?signed_out=1"), {
    // 303, not the default 307: the browser must follow a POST redirect with a
    // GET, and 307 preserves the method — which would POST to the sign-in page.
    status: 303,
  });
}
