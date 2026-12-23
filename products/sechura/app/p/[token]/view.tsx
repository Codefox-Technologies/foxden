import { cookies, headers } from "next/headers";
import { clientIp } from "@/lib/auth/cookies";
import { PublicView } from "@/components/public/PublicView";
import { openPublicLink, unlockCookieName } from "@/lib/public/read";
import { publicBrandFor } from "@/lib/portal/auth/page";
import "../../sechura-public.css";
import { textParam } from "@codefox/shared/list/params.ts";

export type PublicSearchParams = Promise<Record<string, string | string[] | undefined>>;

const NOTICE: Record<string, string> = {
  wrong: "That password isn't right.",
  locked: "Too many wrong passwords. Try again in 15 minutes.",
  limited: "Too many attempts from here. Try again later.",
};

export async function renderPublic(token: string, sp: Awaited<PublicSearchParams>, embed: boolean) {
  const h = await headers();
  const ip = clientIp(h);
  const unlock = (await cookies()).get(unlockCookieName)?.value ?? null;
  const r = textParam(sp.r);
  const record = r && /^\d{1,9}$/.test(r) ? Number(r) : null;
  const result = await openPublicLink(token, { q: textParam(sp.q), cursor: textParam(sp.c) ?? null, record, embed },
    { ip, userAgent: h.get("user-agent") ?? undefined, unlock, inApp: h.get("rsc") === "1" });
  const base = `/p/${token}${embed ? "/embed" : ""}`;
  // Never before a password is given: the prompt doesn't say whose link it is.
  const brand = result.status === "ok" ? await publicBrandFor(result.workspaceId) : null;
  return <PublicView result={result} base={base} token={token} notice={NOTICE[textParam(sp.pw) ?? ""] ?? null} brand={brand} />;
}
