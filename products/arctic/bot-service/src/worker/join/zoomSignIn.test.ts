import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Page } from "playwright";

vi.mock("../async.js", () => ({ sleep: async () => {} }));

const { classifyZoomSignInStep, resetZoomCredentialsRefusal, signInToZoom } = await import("./zoomSignIn.js");
const { MICROSOFT, microsoftAccountTile } = await import("../../microsoftLogin.js");

describe("classifyZoomSignInStep", () => {
  it("allows typing only on Zoom's own sign-in page", () => {
    expect(classifyZoomSignInStep("https://zoom.us/signin#/login")).toBe("signin");
    expect(classifyZoomSignInStep("https://us05web.zoom.us/signin?_x_zm_rtaid=a")).toBe("signin");
  });

  it("reads any other zoom.us page as the sign-in having finished", () => {
    expect(classifyZoomSignInStep("https://zoom.us/profile")).toBe("zoom");
    expect(classifyZoomSignInStep("https://us05web.zoom.us/wc/join/83007976978")).toBe("zoom");
  });

  it("treats SSO, lookalikes, plain http and junk as foreign", () => {
    expect(classifyZoomSignInStep("https://login.microsoftonline.com/signin")).toBe("foreign");
    expect(classifyZoomSignInStep("https://zoom.us.evil.example/signin")).toBe("foreign");
    expect(classifyZoomSignInStep("http://zoom.us/signin")).toBe("foreign");
    expect(classifyZoomSignInStep("not a url")).toBe("foreign");
  });
});

/** A sign-in form whose fields and URL the test scripts tick by tick. */
function fakeSignInPage(opts: {
  emailVisible?: boolean;
  /** What happens when Enter is pressed in the password box. */
  onPasswordSubmit: (state: { url: string; password: string }) => void;
  /** Whether the password box appears only after Enter in the email box. */
  twoStep?: boolean;
}) {
  const state = { url: "https://zoom.us/signin#/login", email: "", password: "", passwordShown: !opts.twoStep };
  const typed: string[] = [];
  const email = {
    isVisible: vi.fn(async () => opts.emailVisible !== false),
    inputValue: vi.fn(async () => state.email),
    fill: vi.fn(async (v: string) => {
      typed.push(v);
      state.email = v;
    }),
    press: vi.fn(async () => {
      state.passwordShown = true;
    }),
  };
  const password = {
    isVisible: vi.fn(async () => state.passwordShown),
    inputValue: vi.fn(async () => state.password),
    fill: vi.fn(async (v: string) => {
      typed.push(v);
      state.password = v;
    }),
    press: vi.fn(async () => opts.onPasswordSubmit(state)),
  };
  const page = {
    url: () => state.url,
    locator: (selector: string) => ({ first: () => (selector.includes("password") ? password : email) }),
  } as unknown as Page;
  return { page, state, typed, email, password };
}

describe("signInToZoom", () => {
  beforeEach(() => resetZoomCredentialsRefusal());

  it("fills a one-step form, submits once, and succeeds when Zoom leaves the sign-in page", async () => {
    const { page, password } = fakeSignInPage({
      onPasswordSubmit: (s) => {
        s.url = "https://zoom.us/profile";
      },
    });
    await expect(signInToZoom(page, "bot@example.com", "pw")).resolves.toBe(true);
    expect(password.press).toHaveBeenCalledTimes(1);
  });

  it("walks a two-step form: the email, then the password", async () => {
    const { page, typed } = fakeSignInPage({
      twoStep: true,
      onPasswordSubmit: (s) => {
        s.url = "https://zoom.us/profile";
      },
    });
    await expect(signInToZoom(page, "bot@example.com", "pw")).resolves.toBe(true);
    expect(typed).toEqual(["bot@example.com", "pw"]);
  });

  it("gives up on a rejected password instead of typing it again", async () => {
    const { page, password } = fakeSignInPage({
      onPasswordSubmit: (s) => {
        s.password = ""; // Zoom re-renders the form empty
      },
    });
    await expect(signInToZoom(page, "bot@example.com", "pw")).resolves.toBe(false);
    expect(password.fill).toHaveBeenCalledTimes(1);
  });

  it("stops, typing nothing more, when the account hands off to an SSO provider", async () => {
    const { page, typed, email, state } = fakeSignInPage({ twoStep: true, onPasswordSubmit: () => {} });
    email.press.mockImplementation(async () => {
      state.url = "https://idp.example.com/sso";
    });
    await expect(signInToZoom(page, "bot@example.com", "pw")).resolves.toBe(false);
    expect(typed).toEqual(["bot@example.com"]);
  });

  it("never types a password Zoom refused again, in any later join, until it changes", async () => {
    const reject = (s: { password: string }) => {
      s.password = "";
    };
    await expect(signInToZoom(fakeSignInPage({ onPasswordSubmit: reject }).page, "bot@example.com", "pw")).resolves.toBe(
      false,
    );
    const again = fakeSignInPage({ onPasswordSubmit: reject });
    await expect(signInToZoom(again.page, "bot@example.com", "pw")).resolves.toBe(false);
    expect(again.typed).toEqual([]);

    const fixed = fakeSignInPage({
      onPasswordSubmit: (s) => {
        s.url = "https://zoom.us/profile";
      },
    });
    await expect(signInToZoom(fixed.page, "bot@example.com", "new-pw")).resolves.toBe(true);
  });

  it("is not signed in when an SSO account hops through a zoom.us page before its provider", async () => {
    const { page, typed, email, state } = fakeSignInPage({ twoStep: true, onPasswordSubmit: () => {} });
    email.press.mockImplementation(async () => {
      state.url = "https://acme.zoom.us/saml/login";
    });
    await expect(signInToZoom(page, "bot@example.com", "pw")).resolves.toBe(false);
    expect(typed).toEqual(["bot@example.com"]);
  });

  it("presses Enter on the email again when Zoom re-rendered under the first one", async () => {
    const { page, typed, email } = fakeSignInPage({
      twoStep: true,
      onPasswordSubmit: (s) => {
        s.url = "https://zoom.us/profile";
      },
    });
    email.press.mockRejectedValueOnce(new Error("element is not attached to the DOM"));
    await expect(signInToZoom(page, "bot@example.com", "pw")).resolves.toBe(true);
    expect(email.press).toHaveBeenCalledTimes(2);
    expect(typed).toEqual(["bot@example.com", "pw"]);
  });

  it("never types anything off the sign-in page", async () => {
    const { page, typed, state } = fakeSignInPage({ onPasswordSubmit: () => {} });
    state.url = "https://example.com/signin";
    await expect(signInToZoom(page, "bot@example.com", "pw")).resolves.toBe(false);
    expect(typed).toEqual([]);
  });
});

describe("signInToZoom, an account that signs in with Microsoft", () => {
  const EMAIL_INPUT = '#email, input[name="email"], input[type="email"]';
  const MS = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
  const TILE = microsoftAccountTile("bot@example.com");

  beforeEach(() => resetZoomCredentialsRefusal());

  /** Zoom's email step, then Microsoft showing `visible`; clicks run `onClick[selector]`. */
  function microsoftFlowPage(visible: string[], onClick: Record<string, (s: { url: string }) => void> = {}) {
    const state = { url: "https://zoom.us/signin#/login", email: "" };
    const typed: string[] = [];
    const clicked: string[] = [];
    const onMicrosoft = () => state.url.startsWith("https://login.microsoftonline.com/");
    const page = {
      url: () => state.url,
      locator: (selector: string) => ({
        first: () => ({
          isVisible: vi.fn(async () =>
            onMicrosoft() ? visible.includes(selector) : selector === EMAIL_INPUT && state.url.includes("/signin"),
          ),
          inputValue: vi.fn(async () => state.email),
          fill: vi.fn(async (v: string) => {
            typed.push(v);
            state.email = v;
          }),
          press: vi.fn(async () => {
            state.url = MS;
          }),
          click: vi.fn(async () => {
            clicked.push(selector);
            onClick[selector]?.(state);
          }),
        }),
      }),
    } as unknown as Page;
    return { page, state, typed, clicked };
  }

  it("picks the account's own row, comes back to Zoom, and is signed in once Zoom says so", async () => {
    const { page, typed, clicked } = microsoftFlowPage([MICROSOFT.picker, TILE], {
      [TILE]: (s) => {
        s.url = "https://zoom.us/profile";
      },
    });
    const confirmSession = vi.fn(async () => true);
    await expect(signInToZoom(page, "bot@example.com", "", undefined, { confirmSession })).resolves.toBe(true);
    expect(typed).toEqual(["bot@example.com"]);
    expect(clicked).toEqual([TILE]);
    expect(confirmSession).toHaveBeenCalled();
  });

  it("answers 'Stay signed in?' yes", async () => {
    const { page, clicked } = microsoftFlowPage([MICROSOFT.kmsi], {
      [MICROSOFT.yes]: (s) => {
        s.url = "https://zoom.us/profile";
      },
    });
    await expect(signInToZoom(page, "bot@example.com", "", undefined, { confirmSession: async () => true })).resolves.toBe(
      true,
    );
    expect(clicked).toEqual([MICROSOFT.yes]);
  });

  it("types nothing on Microsoft and gives up when it wants a password", async () => {
    const { page, typed } = microsoftFlowPage([MICROSOFT.password]);
    await expect(signInToZoom(page, "bot@example.com", "zoom-pw", undefined, { confirmSession: async () => true })).resolves.toBe(
      false,
    );
    expect(typed).toEqual(["bot@example.com"]);
  });

  it("gives up when 'Pick an account' does not list this account", async () => {
    const { page, clicked } = microsoftFlowPage([MICROSOFT.picker, microsoftAccountTile("other@example.com")]);
    await expect(signInToZoom(page, "bot@example.com", "", undefined, { confirmSession: async () => true })).resolves.toBe(
      false,
    );
    expect(clicked).toEqual([]);
  });

  it("is not signed in when Zoom holds no session after Microsoft", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { page } = microsoftFlowPage([MICROSOFT.picker, TILE], {
        [TILE]: (s) => {
          s.url = "https://zoom.us/error";
        },
      });
      // Zoom keeps saying no; the attempt runs out its deadline rather than calling it signed in.
      const confirmSession = vi.fn(async () => {
        vi.setSystemTime(Date.now() + 61_000);
        return false;
      });
      await expect(signInToZoom(page, "bot@example.com", "", undefined, { confirmSession })).resolves.toBe(false);
      expect(confirmSession).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("with no Zoom password configured, never fills Zoom's password box", async () => {
    const { page, typed } = fakeSignInPage({ onPasswordSubmit: () => {} });
    await expect(signInToZoom(page, "bot@example.com", "")).resolves.toBe(false);
    expect(typed).toEqual([]);
  });
});
