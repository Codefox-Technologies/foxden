import { describe, expect, it } from "vitest";
import {
  SESSION_COOKIE_HORIZON_MS,
  sessionCookieOptions,
} from "../src/auth/session-cookie.ts";

describe("sessionCookieOptions", () => {
  it("is httpOnly, lax and path-wide", () => {
    // httpOnly: the session token must be unreadable from script, or an XSS
    // becomes a permanent account takeover rather than one page's damage.
    expect(sessionCookieOptions(true)).toEqual({
      httpOnly: true,
      sameSite: "lax",
      secure: true,
      path: "/",
    });
  });

  it("leaves `secure` to the caller — a local http deploy must still sign in", () => {
    expect(sessionCookieOptions(false).secure).toBe(false);
  });

  it("carries the 400-day browser horizon, the cap Chrome enforces", () => {
    expect(SESSION_COOKIE_HORIZON_MS).toBe(400 * 24 * 60 * 60 * 1000);
  });
});
