import { readdirSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { loginPathWithReturn, REQUEST_PATH_HEADER } from "@codefox/shared/auth/return-path.ts";
import { HEAD } from "@/lib/brand/head";
import { MEMBER_SESSION_COOKIE } from "@/lib/outside/host";
import { SIGNED_IN_SECTIONS } from "./link-preview";

/**
 * A Library link pasted into Slack, WhatsApp or LinkedIn unfurls into the generic Vulpes card, not into
 * the sign-in page the fetcher would otherwise follow the redirect to (Admin's "Sign in · Foxden Admin").
 * proxy() runs whole here: its environment is stubbed, and the database is a tripwire, so a card built by
 * looking a page up fails the test.
 */
const APP = "https://library.example.test";
const ROOMS = "https://rooms.example.test";
const rooms = vi.hoisted(() => ({ origin: null as string | null }));

vi.mock("@/lib/config/env", () => ({ env: () => ({ BASE_URL: APP }), roomsOrigin: () => rooms.origin }));
vi.mock("@/lib/db/client", () => ({
  getDb: () => {
    throw new Error("the link card must never read the database");
  },
}));

const { proxy } = await import("@/proxy");

const SLACK = "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)";
const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ask = (url: string, headers: Record<string, string> = {}, method = "GET") => new NextRequest(url, { method, headers: { host: new URL(url).host, ...headers } });
const passed = (res: Response) => res.headers.get("x-middleware-next") === "1";
const forwarded = (res: Response, name: string) =>
  (res.headers.get("x-middleware-override-headers") ?? "").split(",").includes(name) ? res.headers.get(`x-middleware-request-${name}`) : undefined;
const metaOf = (html: string) => [...html.matchAll(/<meta (property|name)="([^"]+)" content="([^"]*)">/g)].map((m) => [m[2], m[3]]);

/** Every tag the card carries, in order: the generic card and nothing else. */
const GENERIC = [
  ["description", HEAD.description],
  ["og:type", "website"],
  ["og:site_name", "Vulpes Library"],
  ["og:title", "Vulpes Library"],
  ["og:description", HEAD.description],
  ["og:image", `${APP}/opengraph-image`],
  ["og:image:width", "1200"],
  ["og:image:height", "627"],
  ["og:image:alt", "Vulpes Library"],
  ["twitter:card", "summary_large_image"],
  ["twitter:title", "Vulpes Library"],
  ["twitter:description", HEAD.description],
  ["twitter:image", `${APP}/opengraph-image`],
  ["twitter:image:alt", "Vulpes Library"],
];

describe("a link-preview fetcher on an address behind sign-in", () => {
  it("gets 200 and exactly the generic card, on a page and on every other signed-in address", async () => {
    for (const path of ["/p/pge_01HZXK4Q2W8V", "/", "/s/sales?tab=trash", "/rooms", "/settings/people", "/spaces"]) {
      const res = await proxy(ask(`${APP}${path}`, { "user-agent": SLACK }));
      expect(res.status, path).toBe(200);
      expect(res.headers.get("location"), path).toBeNull();
      expect(passed(res), path).toBe(false);
      expect(res.headers.get("content-type"), path).toBe("text/html; charset=utf-8");
      expect(res.headers.get("cache-control"), path).toBe("no-store");
      expect(res.headers.get("x-content-type-options"), path).toBe("nosniff");
      const html = await res.text();
      expect(metaOf(html), path).toEqual(GENERIC);
      expect(html).toContain("<title>Vulpes Library</title>");
    }
  });

  it("answers an unknown, private or made-up page id with the same bytes as a real one, and never echoes the address", async () => {
    const body = async (path: string) => (await proxy(ask(`${APP}${path}`, { "user-agent": SLACK }))).text();
    const real = await body("/p/pge_01HZXK4Q2W8V");
    expect(await body("/p/pge_doesnotexist")).toBe(real);
    expect(await body("/p/not-even-an-id")).toBe(real);
    // A title riding in the address (as a slug or a query) is still never repeated.
    const titled = await body("/p/pge_01HZXK4Q2W8V?title=Q4%20acquisition%20shortlist");
    expect(titled).toBe(real);
    expect(titled).not.toContain("acquisition");
    expect(titled).not.toContain("pge_01HZXK4Q2W8V");
  });

  it("covers the fetchers chat tools use, HEAD as well as GET", async () => {
    for (const ua of ["WhatsApp/2.23.20.0", "facebookexternalhit/1.1 Facebot Twitterbot/1.0", "LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)", "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)", "TelegramBot (like TwitterBot)", "Slack-ImgProxy (+https://api.slack.com/robots)"]) {
      expect((await proxy(ask(`${APP}/p/pge_1`, { "user-agent": ua }))).status, ua).toBe(200);
    }
    expect((await proxy(ask(`${APP}/p/pge_1`, { "user-agent": SLACK }, "HEAD"))).status).toBe(200);
  });
});

describe("everyone else", () => {
  it("a person's browser still goes to the page guard, carrying the path sign-in returns to", async () => {
    for (const path of ["/p/pge_01HZXK4Q2W8V", "/s/sales?tab=trash"]) {
      const res = await proxy(ask(`${APP}${path}`, { "user-agent": CHROME }));
      expect(passed(res), path).toBe(true);
      expect(forwarded(res, REQUEST_PATH_HEADER), path).toBe(path);
    }
    const res = await proxy(ask(`${APP}/p/pge_01HZXK4Q2W8V`, { "user-agent": CHROME }));
    expect(loginPathWithReturn(forwarded(res, REQUEST_PATH_HEADER))).toBe("/login?next=%2Fp%2Fpge_01HZXK4Q2W8V");
  });

  it("an in-app browser is a person, not a fetcher", async () => {
    for (const ua of [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/440.0]",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 LinkedInApp/9.29",
      "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 Telegram-Android/10.5.0",
    ]) {
      expect(passed(await proxy(ask(`${APP}/p/pge_1`, { "user-agent": ua }))), ua).toBe(true);
    }
  });

  it("a fetcher carrying a member session, or sending a body, goes on as before", async () => {
    expect(passed(await proxy(ask(`${APP}/p/pge_1`, { "user-agent": SLACK, cookie: `${MEMBER_SESSION_COOKIE}=member-token` })))).toBe(true);
    expect(passed(await proxy(ask(`${APP}/p/pge_1`, { "user-agent": SLACK }, "POST")))).toBe(true);
  });

  it("the card's image, the icons, the manifest and the pages outside sign-in stay what they are", async () => {
    for (const path of ["/opengraph-image", "/icons/icon-192.png", "/manifest.webmanifest", "/login?next=%2Fp%2Fpge_1", "/setup", "/password/tok", "/r/abcdefghijklmnopqrstuv/"]) {
      expect(passed(await proxy(ask(`${APP}${path}`, { "user-agent": SLACK }))), path).toBe(true);
    }
  });

  it("the rooms host still answers 404 to everything but /r/**", async () => {
    rooms.origin = ROOMS;
    try {
      const res = await proxy(ask(`${ROOMS}/p/pge_1`, { "user-agent": SLACK }));
      expect(res.status).toBe(404);
    } finally {
      rooms.origin = null;
    }
  });
});

describe("SIGNED_IN_SECTIONS", () => {
  it("is every first segment of app/(app), so a new signed-in section gets the card too", () => {
    const dir = path.join(process.cwd(), "app/(app)");
    const folders = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect([...SIGNED_IN_SECTIONS].sort()).toEqual(folders);
  });
});
