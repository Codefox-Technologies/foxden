// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Frame, Page } from "playwright";
import {
  zoom,
  ZOOM_DENIED_CAUSE,
  ZOOM_JOIN_FAILURE_REASONS,
  ZOOM_PASSCODE_CAUSE,
  ZOOM_PASSCODE_WRONG_CAUSE,
  ZOOM_WAITING_ROOM_TIMEOUT_CAUSE,
  ZOOM_SESSION_EXPIRED_CAUSE,
  ZOOM_SIGNIN_CAUSE,
  ZOOM_SIGNIN_FAILED_CAUSE,
  ZOOM_WEB_AUTH_CAUSE,
  isZoomSignInRedirect,
  zoomFrame,
} from "./zoom.js";
import { config } from "../../config.js";
import { signInToZoom } from "./zoomSignIn.js";

vi.mock("./zoomSignIn.js", () => ({
  signInToZoom: vi.fn(async () => false),
  zoomCredentialsRefused: vi.fn(() => false),
}));

afterEach(() => {
  document.body.innerHTML = "";
});

// ---- test doubles ----------------------------------------------------------
//
// The module reaches the client through `zoomFrame(page)`, so a fake page is a
// `frames()`/`mainFrame()` pair plus whatever `page.keyboard`/`page.mouse` the
// path under test touches.

interface LocatorOpts {
  visible?: boolean;
  enabled?: boolean;
  editable?: boolean;
  ariaLabel?: string | null;
  text?: string | null;
  value?: string;
  onClick?: () => void;
}

function stubLocator(opts: LocatorOpts) {
  const locator = {
    first: () => locator,
    isVisible: vi.fn(async () => opts.visible ?? false),
    isEnabled: vi.fn(async () => opts.enabled ?? true),
    isEditable: vi.fn(async () => opts.editable ?? true),
    getAttribute: vi.fn(async () => opts.ariaLabel ?? null),
    textContent: vi.fn(async () => opts.text ?? null),
    inputValue: vi.fn(async () => opts.value ?? ""),
    fill: vi.fn(async (value: string) => {
      opts.value = value;
    }),
    count: vi.fn(async () => (opts.visible ? 1 : 0)),
    focus: vi.fn(async () => {}),
    click: vi.fn(async () => opts.onClick?.()),
    waitFor: vi.fn(async (o: { state?: string }) => {
      if (o?.state === "visible" && (opts.visible ?? false)) return;
      throw new Error("not visible");
    }),
  };
  return locator;
}

interface FakePageOpts {
  /** Matched in order: the first predicate that answers true owns the selector. */
  locators?: Array<[(selector: string) => boolean, ReturnType<typeof stubLocator>]>;
  evaluate?: (source: string) => unknown;
  url?: string;
  frameUrl?: string;
}

function fakePage(opts: FakePageOpts): { page: Page; frame: Frame } {
  const fallback = stubLocator({ visible: false });
  const frame = {
    url: () => opts.frameUrl ?? opts.url ?? "https://zoom.us/wc/join/89012345678",
    name: () => "",
    isDetached: () => false,
    locator: vi.fn((selector: string) => {
      for (const [matches, locator] of opts.locators ?? []) {
        if (matches(selector)) return locator;
      }
      return fallback;
    }),
    getByRole: vi.fn(() => fallback),
    evaluate: vi.fn(async (source: string) => opts.evaluate?.(source)),
  } as unknown as Frame;

  const page = {
    url: () => opts.url ?? "https://zoom.us/wc/join/89012345678",
    isClosed: () => false,
    mainFrame: () => frame,
    frames: () => [frame],
    mouse: { move: vi.fn(async () => {}) },
    keyboard: { type: vi.fn(async () => {}), press: vi.fn(async () => {}) },
    goto: vi.fn(async () => null),
    waitForLoadState: vi.fn(async () => {}),
  } as unknown as Page;

  return { page, frame };
}

describe("Zoom refusal-string contract", () => {
  it("never offers the Google account remedy for a Zoom failure", () => {
    for (const reason of ZOOM_JOIN_FAILURE_REASONS) {
      expect(reason).not.toMatch(/anonymous join is blocked|Connect bot account/i);
      expect(reason.length).toBeLessThanOrEqual(300);
    }
  });

  it("tells a passcode failure apart from a waiting-room timeout", () => {
    expect(ZOOM_PASSCODE_CAUSE).toMatch(/pwd=/);
    expect(ZOOM_WAITING_ROOM_TIMEOUT_CAUSE).toMatch(/^Timed out in the Zoom waiting room\b/);
  });

  it("keeps the openings the app matches to offer a passcode box or the host setting", () => {
    expect(ZOOM_PASSCODE_CAUSE).toMatch(/^Zoom asked for a meeting passcode\b/);
    expect(ZOOM_PASSCODE_WRONG_CAUSE).toMatch(/^Zoom rejected the meeting passcode\b/);
    expect(ZOOM_WEB_AUTH_CAUSE).toMatch(/^Zoom sent .+ to its sign-in page\b/);
    expect(ZOOM_SESSION_EXPIRED_CAUSE).toMatch(/^Zoom sent .+ to its sign-in page\b/);
    expect(ZOOM_SIGNIN_FAILED_CAUSE).toMatch(/^Zoom sent .+ to its sign-in page\b/);
  });
});

describe("zoom.join", () => {
  it("refuses with the host's own cause instead of waiting out the deadline", async () => {
    document.body.innerHTML = "";
    const { page } = fakePage({
      evaluate: () => ({
        waitingRoom: false,
        waitingForHost: false,
        transient: false,
        terminal: { kind: "denied", phrase: "you have been removed by the host" },
      }),
    });
    await expect(
      zoom.join(page, {
        botId: "b1",
        meetingId: "m1",
        meetingUrl: "https://zoom.us/j/89012345678?pwd=Xy9",
        botName: "Arctic Notetaker",
        platform: "zoom",
        callbackUrl: "http://app/cb",
      }),
    ).rejects.toThrow(ZOOM_DENIED_CAUSE);
  });

  it("normalizes the launcher link to the web client before navigating", async () => {
    const { page } = fakePage({
      evaluate: () => ({
        waitingRoom: false,
        waitingForHost: false,
        transient: false,
        terminal: { kind: "bad_link", phrase: "invalid meeting id" },
      }),
    });
    await zoom
      .join(page, {
        botId: "b1",
        meetingId: "m1",
        meetingUrl: "https://us02web.zoom.us/j/89012345678?pwd=Xy9",
        botName: "Arctic Notetaker",
        platform: "zoom",
        callbackUrl: "http://app/cb",
      })
      .catch(() => {});
    expect((page as unknown as { goto: ReturnType<typeof vi.fn> }).goto).toHaveBeenCalledWith(
      "https://us02web.zoom.us/wc/join/89012345678?pwd=Xy9",
      expect.anything(),
    );
  });

  it("returns without throwing when the caller has already given up", async () => {
    const controller = new AbortController();
    controller.abort();
    const { page } = fakePage({
      evaluate: () => ({
        waitingRoom: false,
        waitingForHost: false,
        transient: false,
        terminal: null,
      }),
    });
    await expect(
      zoom.join(
        page,
        {
          botId: "b1",
          meetingId: "m1",
          meetingUrl: "https://zoom.us/j/89012345678",
          botName: "Arctic Notetaker",
          platform: "zoom",
          callbackUrl: "http://app/cb",
        },
        undefined,
        controller.signal,
      ),
    ).resolves.toBeUndefined();
  });
});

describe("zoom.join on Zoom's sign-in page", () => {
  const spec = {
    botId: "b1",
    meetingId: "m1",
    meetingUrl: "https://zoom.us/j/89012345678?pwd=Xy9",
    botName: "Arctic Notetaker",
    platform: "zoom" as const,
    callbackUrl: "http://app/cb",
  };
  const signIn = vi.mocked(signInToZoom);
  const mutableConfig = config as { zoomEmail: string; zoomPassword: string };

  afterEach(() => {
    mutableConfig.zoomEmail = "";
    mutableConfig.zoomPassword = "";
    signIn.mockReset().mockResolvedValue(false);
  });

  /** A page sitting on the sign-in redirect until `leave()` sends it to the meeting. */
  function signInRedirectPage() {
    let url = "https://zoom.us/signin#/login";
    const { page } = fakePage({
      evaluate: () => ({
        waitingRoom: false,
        waitingForHost: false,
        transient: false,
        terminal: url.includes("/signin")
          ? null
          : { kind: "denied", phrase: "you have been removed by the host" },
      }),
    });
    (page as unknown as { url: () => string }).url = () => url;
    return { page, leave: () => (url = "https://zoom.us/wc/join/89012345678") };
  }

  it("fails fast with the host-setting cause when no Zoom account is configured", async () => {
    const { page } = signInRedirectPage();
    await expect(zoom.join(page, spec)).rejects.toThrow(ZOOM_WEB_AUTH_CAUSE);
    expect(signIn).not.toHaveBeenCalled();
  });

  it("signs in once with the configured account and says so when it fails", async () => {
    mutableConfig.zoomEmail = "bot@example.com";
    mutableConfig.zoomPassword = "pw";
    const { page } = signInRedirectPage();
    await expect(zoom.join(page, spec)).rejects.toThrow(ZOOM_SIGNIN_FAILED_CAUSE);
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(signIn).toHaveBeenCalledWith(page, "bot@example.com", "pw", undefined, {
      confirmSession: expect.any(Function),
    });
  });

  it("reopens the meeting after a successful sign-in and carries on joining", async () => {
    mutableConfig.zoomEmail = "bot@example.com";
    mutableConfig.zoomPassword = "pw";
    const { page, leave } = signInRedirectPage();
    signIn.mockImplementation(async () => {
      leave();
      return true;
    });
    // The meeting then refuses for its own reason: the join got past the wall.
    await expect(zoom.join(page, spec)).rejects.toThrow(ZOOM_DENIED_CAUSE);
    const goto = (page as unknown as { goto: ReturnType<typeof vi.fn> }).goto;
    expect(goto).toHaveBeenCalledTimes(2);
    expect(goto).toHaveBeenLastCalledWith("https://zoom.us/wc/join/89012345678?pwd=Xy9", expect.anything());
  });

  it("blames the configured account, not Connect, when Zoom asks again after it signed in", async () => {
    mutableConfig.zoomEmail = "bot@example.com";
    mutableConfig.zoomPassword = "pw";
    const { page } = signInRedirectPage();
    // Signed in, but the reopened meeting lands on the sign-in page again.
    signIn.mockResolvedValue(true);
    await expect(zoom.join(page, spec)).rejects.toThrow(ZOOM_SIGNIN_FAILED_CAUSE);
    expect(signIn).toHaveBeenCalledTimes(1);
  });
});

describe("zoom.join on the in-client 'authorized attendees only' wall", () => {
  const spec = {
    botId: "b1",
    meetingId: "m1",
    meetingUrl: "https://zoom.us/j/89012345678?pwd=Xy9",
    botName: "Arctic Notetaker",
    platform: "zoom" as const,
    callbackUrl: "http://app/cb",
  };
  const signIn = vi.mocked(signInToZoom);
  const mutableConfig = config as { zoomEmail: string; zoomPassword: string };

  afterEach(() => {
    mutableConfig.zoomEmail = "";
    mutableConfig.zoomPassword = "";
    signIn.mockReset().mockResolvedValue(false);
  });

  /** A meeting that shows the wall until `admit()`, then removes the bot. */
  function wallPage() {
    let walled = true;
    const { page } = fakePage({
      evaluate: () => ({
        waitingRoom: false,
        waitingForHost: false,
        transient: false,
        terminal: walled
          ? { kind: "signin", phrase: "this meeting is for authorized attendees only" }
          : { kind: "denied", phrase: "you have been removed by the host" },
      }),
    });
    (page as unknown as { url: () => string }).url = () => "https://zoom.us/wc/join/89012345678";
    return { page, admit: () => (walled = false) };
  }

  it("keeps the host-setting cause when no Zoom account is configured", async () => {
    const { page } = wallPage();
    await expect(zoom.join(page, spec)).rejects.toThrow(ZOOM_SIGNIN_CAUSE);
    expect(signIn).not.toHaveBeenCalled();
  });

  it("signs in once on Zoom's own sign-in page with the configured account, then reopens the meeting", async () => {
    mutableConfig.zoomEmail = "bot@example.com";
    mutableConfig.zoomPassword = "pw";
    const { page, admit } = wallPage();
    signIn.mockImplementation(async () => {
      admit();
      return true;
    });
    await expect(zoom.join(page, spec)).rejects.toThrow(ZOOM_DENIED_CAUSE);
    expect(signIn).toHaveBeenCalledTimes(1);
    const goto = (page as unknown as { goto: ReturnType<typeof vi.fn> }).goto;
    expect(goto.mock.calls.map(([url]) => url)).toEqual([
      "https://zoom.us/wc/join/89012345678?pwd=Xy9",
      "https://zoom.us/signin",
      "https://zoom.us/wc/join/89012345678?pwd=Xy9",
    ]);
  });

  it("does not try a second time when the wall stays after signing in", async () => {
    mutableConfig.zoomEmail = "bot@example.com";
    mutableConfig.zoomPassword = "pw";
    const { page } = wallPage();
    signIn.mockResolvedValue(true);
    await expect(zoom.join(page, spec)).rejects.toThrow(ZOOM_SIGNIN_CAUSE);
    expect(signIn).toHaveBeenCalledTimes(1);
  });
});

describe("isZoomSignInRedirect", () => {
  it("recognises the account sign-in page Zoom sends an unauthenticated guest to", () => {
    expect(
      isZoomSignInRedirect("https://app.zoom.us/signin?_x_zm_rtaid=abc&_x_zm_rhtaid=826#/login"),
    ).toBe(true);
    expect(isZoomSignInRedirect("https://us05web.zoom.us/signin")).toBe(true);
  });

  it("never mistakes the join screen, another host, or a lookalike path for it", () => {
    expect(isZoomSignInRedirect("https://us05web.zoom.us/wc/join/83007976978?pwd=x")).toBe(false);
    expect(isZoomSignInRedirect("https://example.com/signin")).toBe(false);
    expect(isZoomSignInRedirect("https://zoom.us/signing-up")).toBe(false);
    expect(isZoomSignInRedirect("about:blank")).toBe(false);
  });
});

describe("zoomFrame", () => {
  const frameAt = (url: string, name = "") =>
    ({ url: () => url, name: () => name, isDetached: () => false }) as unknown as Frame;
  const pageWith = (main: Frame, ...children: Frame[]) =>
    ({ mainFrame: () => main, frames: () => [main, ...children] }) as unknown as Page;

  it("keeps the top-frame client when Zoom embeds its whiteboard iframe", () => {
    // The layout of a live app.zoom.us call: the client in the
    // top frame, the whiteboard dashboard as the only iframe.
    const main = frameAt("https://app.zoom.us/wc/82954428153/join?wpk=x");
    const whiteboard = frameAt(
      "https://app.zoom.us/wb/embed/dashboard?clientType=pwa&targetWebClient=https%3A%2F%2Fapp.zoom.us",
      "__ZOOM_SDK_WB_DASHBOARD_6370__",
    );
    expect(zoomFrame(pageWith(main, whiteboard))).toBe(main);
  });

  it("enters the launcher's client iframe", () => {
    const main = frameAt("https://zoom.us/wc/join/89012345678");
    const byName = frameAt("about:blank", "webclient");
    expect(zoomFrame(pageWith(main, byName))).toBe(byName);
    const byPath = frameAt("https://us05web.zoom.us/wc/89012345678/join");
    expect(zoomFrame(pageWith(main, frameAt("https://app.zoom.us/wb/embed/x"), byPath))).toBe(byPath);
  });
});
