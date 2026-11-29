import { NextResponse } from "next/server";
import { isLinkPreviewFetcher, linkPreviewPage } from "@codefox/shared/http/link-preview.ts";
import { securityHeaderMap } from "@codefox/shared/http/security-headers.mjs";
import { shareCard } from "@/packages/brand/react/suite-head";
import { MEMBER_SESSION_COOKIE, routeFor } from "@/lib/outside/host";

/**
 * The app's own addresses behind sign-in: its home and the first segment of every page under `app/(app)`
 * (link-preview.test.ts holds the list equal to that folder). Nothing else answers a fetcher with the
 * card: the sign-in, setup and password pages are not behind sign-in, and `/opengraph-image`, `/icons/**`
 * and `/manifest.webmanifest` must stay the files they are.
 */
export const SIGNED_IN_SECTIONS = ["ai-sessions", "changes", "clients", "graph", "inbox", "p", "rooms", "s", "search", "settings", "shared", "spaces"] as const;

function isSignedInAddress(pathname: string): boolean {
  const first = pathname.split("/")[1] ?? "";
  return first === "" || (SIGNED_IN_SECTIONS as readonly string[]).includes(first);
}

/** The parts of a request `showsSignedOutCard` reads (a `NextRequest` has them all). */
export interface CardRequest {
  method: string;
  nextUrl: { pathname: string; search: string };
  headers: { get(name: string): string | null };
  cookies: { has(name: string): boolean };
}

/**
 * Whether this request gets the generic card (`signedOutCard`) instead of the sign-in redirect: a
 * link-preview fetcher's GET or HEAD, with no member session, for an address behind sign-in on the app's
 * own host. A person's browser, or anything carrying a session, goes on to the page guard as before.
 */
export function showsSignedOutCard(req: CardRequest, roomsOrigin: string | null): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  if (!isLinkPreviewFetcher(req.headers.get("user-agent"))) return false;
  if (req.cookies.has(MEMBER_SESSION_COOKIE)) return false;
  if (routeFor(req.nextUrl, req.headers.get("host"), roomsOrigin).kind !== "page") return false;
  return isSignedInAddress(req.nextUrl.pathname);
}

/**
 * The generic Vulpes card (lib/brand/head.ts: a page behind sign-in never names itself), the same bytes for
 * every address: nothing is looked up, so a real, private, deleted or made-up page id answers alike. Its
 * image is absolute against BASE_URL, as the root layout's `metadataBase` makes it. Loaded only when
 * `showsSignedOutCard` says so, so the proxy never reads the head's mark for a person's request.
 */
export async function signedOutCard(baseUrl: string): Promise<NextResponse> {
  const { HEAD } = await import("./head");
  return new NextResponse(linkPreviewPage(shareCard(HEAD), baseUrl), {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      // The same address answers a person with a redirect: no cache may hand one the other's answer.
      "cache-control": "no-store",
      vary: "User-Agent, Cookie",
      // next.config.ts' baseline for these paths; its other two rules send the framing policy.
      ...securityHeaderMap({ framing: "leave" }),
    },
  });
}
