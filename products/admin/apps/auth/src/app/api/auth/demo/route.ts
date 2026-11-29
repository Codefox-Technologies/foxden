import { firstHopClientIp } from "@codefox/shared/http/client-ip.ts";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { NextResponse } from "next/server";
import { env } from "@/config/env";
import { appUrl } from "@/lib/app-url";
import { db } from "@/db/client";
import { setSessionCookie } from "@/lib/session";
import { createSession } from "@/modules/sessions/service";
import { consoleLinks } from "@/lib/console-apps";
import { demoDoorEmail, demoDoorLimited, signInDemoVisitor } from "@/modules/signin/demo-door";

/**
 * "Enter the demo" (the playground's shared demo only; `modules/signin/demo-door.ts`).
 *
 * A POST from this console's own sign-in page, never a GET, so a prefetch or a link preview signs nobody
 * in, and another site's form is turned away by its Origin. The body is read for the return path only:
 * nothing a form carries can name who is signed in. With the door off it answers 404, as if it were not
 * there.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!demoDoorEmail()) return new NextResponse(null, { status: 404 });
  const back = (path: string) => NextResponse.redirect(appUrl(path), 303);

  if (request.headers.get("origin") !== new URL(env().APP_ORIGIN).origin) return back("/signin");
  if (demoDoorLimited(request)) return back("/signin?error=demo_busy");

  const form = await request.formData().catch(() => null);
  const next = safeReturnPath(typeof form?.get("next") === "string" ? (form.get("next") as string) : null);

  const as = typeof form?.get("as") === "string" ? (form.get("as") as string) : null;
  const result = await signInDemoVisitor(db, as);
  if (!result.ok) return back("/signin?error=demo_not_ready");

  const session = await createSession(db, result.identity.id, {
    ip: firstHopClientIp(request) ?? null,
    userAgent: request.headers.get("user-agent"),
  });
  await setSessionCookie(session);
  // A persona is a team member, not an Owner: the console is not theirs, so with nowhere asked for they land in
  // the first product, where their work is.
  if (!next && result.persona) {
    const first = consoleLinks().find((link) => link.href);
    if (first?.href) return NextResponse.redirect(first.href, 303);
  }
  return back(next ?? "/");
}
