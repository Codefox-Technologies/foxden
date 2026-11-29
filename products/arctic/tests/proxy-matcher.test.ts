import { describe, expect, it, vi } from "vitest";

/**
 * The sign-in proxy's matcher excludes routes that authenticate themselves.
 * An exclusion is a whole path segment, so a sibling that merely starts with
 * the same letters (`api/auth-debug`) is still behind the session.
 */

vi.mock("server-only", () => ({}));
vi.mock("next-auth", () => ({ default: () => ({ auth: () => undefined }) }));
vi.mock("@/auth.config", () => ({ default: {} }));

const { config } = await import("@/proxy");
const [matcher] = config.matcher;
const protectedPath = (path: string) => new RegExp(`^${matcher}$`).test(path);

describe("proxy matcher", () => {
  it.each([
    "/api/auth",
    "/api/auth/callback/google",
    "/api/webhooks/bot",
    "/api/cron/calendar-sync",
    "/api/health",
    "/api/bot-config",
    "/api/connect/authz",
    "/api/admin/mirror",
    "/api/admin/members",
    "/api/admin/activity",
    "/api/admin/update",
    "/api/mcp",
    "/api/suite/read",
    "/api/meetings/import/upload/abc.def",
    "/api/s/tok/recording",
    "/s/tok",
    "/api/b/slug",
    "/b/slug",
    "/b/cancel/tok",
    "/signin",
    "/_next/static/chunks/a.js",
    "/_next/image",
    "/brand/logo.png",
    "/favicon.ico",
  ])("lets %s through without a session redirect", (path) => {
    expect(protectedPath(path)).toBe(false);
  });

  it.each([
    "/api/auth-debug",
    "/api/authz",
    "/api/webhooks-test",
    "/api/cron-run",
    "/api/healthz",
    "/api/mcp2",
    "/api/admin/members-export",
    "/api/admin/mirror-all",
    "/api/admin/activity-full",
    "/api/admin/update-now",
    "/api/connect/authz-x",
    "/api/suite/read-all",
    "/signin-help",
    "/_next/static-x",
    "/api/search/logo.png.json",
    "/api/meetings/import/m_1/upload",
    "/api/meetings",
    "/",
  ])("keeps %s behind the session", (path) => {
    expect(protectedPath(path)).toBe(true);
  });
});
