// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  GOOGLE,
  MICROSOFT,
  ZOOM,
  classifyGoogle,
  classifyMicrosoft,
  classifyZoom,
  maskedDestination,
  matchNumber,
  type Progress,
} from "./signInSteps.js";

const fresh: Progress = { emailSent: false, passwordSent: false, codeSent: false };
const snap = (url: string, visible: string[] = [], text = "") => ({ url, visible: new Set(visible), text });

describe("classifyGoogle", () => {
  it("types the email on the identifier page", () => {
    expect(classifyGoogle(snap("https://accounts.google.com/v3/signin/identifier", [GOOGLE.email]), fresh)).toEqual({
      kind: "identifier",
      input: GOOGLE.email,
    });
  });

  it("the email selector matches Google's identifier field, old and new markup", () => {
    // Google moved the field from type="email" to type="text".
    document.body.innerHTML =
      '<input type="text" name="identifier" id="identifierId" autocomplete="username"><input type="password" name="hiddenPassword">';
    expect(document.querySelector(GOOGLE.email)?.getAttribute("type")).toBe("text");
    document.body.innerHTML = '<input type="email" name="identifier">';
    expect(document.querySelector(GOOGLE.email)).not.toBeNull();
  });
  it("reads a re-shown, invalid identifier as an unknown email", () => {
    const p = { ...fresh, emailSent: true };
    const s = snap("https://accounts.google.com/v3/signin/identifier", [GOOGLE.email, GOOGLE.invalid]);
    expect(classifyGoogle(s, p)).toEqual({ kind: "error", error: "wrong_email" });
  });

  it("types the password on the pwd challenge, and reads an invalid one after a submit as a rejection", () => {
    const url = "https://accounts.google.com/v3/signin/challenge/pwd?TL=x";
    expect(classifyGoogle(snap(url, [GOOGLE.password]), fresh).kind).toBe("password");
    expect(classifyGoogle(snap(url, [GOOGLE.password, GOOGLE.invalid]), { ...fresh, passwordSent: true })).toEqual({
      kind: "error",
      error: "wrong_password",
    });
  });

  it("clicks through the 'verify it's you' identifier confirmation", () => {
    expect(classifyGoogle(snap("https://accounts.google.com/signin/confirmidentifier"), fresh)).toEqual({
      kind: "click",
      button: GOOGLE.next,
    });
  });

  it("asks for an SMS code with the masked number, or an authenticator code", () => {
    const sms = classifyGoogle(
      snap("https://accounts.google.com/v3/signin/challenge/ipp", [GOOGLE.code], "A text was sent to •••••••42"),
      fresh,
    );
    expect(sms).toEqual({ kind: "code", input: GOOGLE.code, method: "sms", destination: "•••••••42" });
    expect(
      classifyGoogle(snap("https://accounts.google.com/v3/signin/challenge/totp", [GOOGLE.code]), fresh),
    ).toMatchObject({ kind: "code", method: "authenticator" });
  });

  it("waits on a phone prompt and surfaces its number", () => {
    expect(
      classifyGoogle(snap("https://accounts.google.com/v3/signin/challenge/dp", [], "Check your phone\n47\nTap Yes"), fresh),
    ).toEqual({ kind: "approve", number: "47" });
  });

  it("hands captchas, rejections, security keys and unknown challenges to a person", () => {
    for (const [url, visible] of [
      ["https://accounts.google.com/v3/signin/identifier", [GOOGLE.captcha]],
      ["https://accounts.google.com/v3/signin/rejected", []],
      ["https://accounts.google.com/v3/signin/challenge/sk", []],
      ["https://accounts.google.com/v3/signin/challenge/selection", []],
      ["https://accounts.google.com/v3/signin/challenge/something-new", []],
    ] as const) {
      expect(classifyGoogle(snap(url, [...visible]), fresh).kind).toBe("human");
    }
  });

  it("on the method chooser, picks the authenticator option when we hold its key, else hands to a person", () => {
    const sel = "https://accounts.google.com/v3/signin/challenge/selection";
    expect(classifyGoogle(snap(sel), fresh).kind).toBe("human");
    const picked = classifyGoogle(snap(sel), fresh, { hasTotp: true });
    expect(picked.kind).toBe("pick");
    if (picked.kind === "pick") expect(picked.selector).toContain("challenge/totp");
  });

  it("is done off accounts.google.com, and hands any other host (SSO) to a person", () => {
    expect(classifyGoogle(snap("https://myaccount.google.com/"), fresh).kind).toBe("done");
    expect(classifyGoogle(snap("https://accounts.google.com/v3/signin/speedbump/passkeyenrollment"), fresh).kind).toBe(
      "done",
    );
    expect(classifyGoogle(snap("https://sso.example.com/saml"), fresh).kind).toBe("human");
    expect(classifyGoogle(snap("about:blank"), fresh).kind).toBe("wait");
  });
});

describe("classifyMicrosoft", () => {
  const login = "https://login.microsoftonline.com/common/login";

  it("walks email, password and 'Stay signed in?'", () => {
    expect(classifyMicrosoft(snap(login, [MICROSOFT.email]), fresh).kind).toBe("identifier");
    expect(classifyMicrosoft(snap(login, [MICROSOFT.password]), fresh).kind).toBe("password");
    expect(classifyMicrosoft(snap(login, [MICROSOFT.kmsi]), fresh)).toEqual({ kind: "click", button: MICROSOFT.yes });
  });

  it("reads Microsoft's own error lines as rejections only after a submit", () => {
    expect(classifyMicrosoft(snap(login, [MICROSOFT.password, MICROSOFT.passwordError]), fresh).kind).toBe("password");
    expect(
      classifyMicrosoft(snap(login, [MICROSOFT.password, MICROSOFT.passwordError]), { ...fresh, passwordSent: true }),
    ).toEqual({ kind: "error", error: "wrong_password" });
  });

  it("surfaces Authenticator's number match and one-time codes", () => {
    expect(classifyMicrosoft(snap(login, [MICROSOFT.number], "Approve sign in request\n63"), fresh)).toEqual({
      kind: "approve",
      number: "63",
    });
    expect(classifyMicrosoft(snap(login, [MICROSOFT.code]), fresh).kind).toBe("code");
  });

  it("picks the account's own row on 'Pick an account' instead of handing it to a person", () => {
    expect(classifyMicrosoft(snap(login, [MICROSOFT.picker]), fresh)).toEqual({ kind: "chooser", provider: "microsoft" });
  });

  it("is done in Teams and hands a federated sign-in page to a person", () => {
    expect(classifyMicrosoft(snap("https://teams.microsoft.com/v2/"), fresh).kind).toBe("done");
    expect(classifyMicrosoft(snap("https://adfs.example.com/adfs/ls"), fresh).kind).toBe("human");
  });
});

describe("classifyZoom", () => {
  it("signs in on zoom.us/signin and is done anywhere else on zoom.us", () => {
    expect(classifyZoom(snap("https://zoom.us/signin", [ZOOM.email, ZOOM.password]), fresh).kind).toBe("password");
    expect(classifyZoom(snap("https://zoom.us/signin", [ZOOM.email]), fresh).kind).toBe("identifier");
    expect(classifyZoom(snap("https://zoom.us/profile"), fresh).kind).toBe("done");
    expect(classifyZoom(snap("https://accounts.google.com/o/oauth2"), fresh).kind).toBe("human");
  });

  it("asks for the emailed verification code", () => {
    expect(classifyZoom(snap("https://zoom.us/signin", [ZOOM.code]), fresh)).toMatchObject({
      kind: "code",
      method: "email",
    });
  });

  describe("an account that signs in with Microsoft", () => {
    const ms = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";

    it("drives Microsoft's own pages instead of handing them to a person as SSO", () => {
      expect(classifyZoom(snap(ms, [MICROSOFT.picker]), fresh)).toEqual({ kind: "chooser", provider: "microsoft" });
      expect(classifyZoom(snap(ms, [MICROSOFT.kmsi]), fresh)).toEqual({ kind: "click", button: MICROSOFT.yes });
      expect(classifyZoom(snap(ms, [MICROSOFT.password]), fresh)).toEqual({ kind: "password", input: MICROSOFT.password });
      expect(classifyZoom(snap(ms, [MICROSOFT.number], "Approve\n12"), fresh)).toEqual({ kind: "approve", number: "12" });
    });

    it("waits out Microsoft's redirect hops and Microsoft pages it doesn't recognise yet", () => {
      expect(classifyZoom(snap(ms), fresh).kind).toBe("wait");
      expect(classifyZoom(snap("https://login.windows.microsoft.com/x"), fresh).kind).toBe("wait");
    });

    it("still hands another provider, a lookalike and plain http to a person", () => {
      expect(classifyZoom(snap("https://adfs.example.com/adfs/ls"), fresh).kind).toBe("human");
      expect(classifyZoom(snap("https://login.microsoftonline.com.evil.example/x", [MICROSOFT.picker]), fresh).kind).toBe(
        "human",
      );
      expect(classifyZoom(snap("http://login.microsoftonline.com/x", [MICROSOFT.picker]), fresh).kind).toBe("human");
    });

    it("reads a re-shown Microsoft password box as a rejection only after a submit", () => {
      expect(
        classifyZoom(snap(ms, [MICROSOFT.password, MICROSOFT.passwordError]), { ...fresh, passwordSent: true }),
      ).toEqual({ kind: "error", error: "wrong_password" });
    });
  });
});

describe("text mining", () => {
  it("finds a masked phone or address", () => {
    expect(maskedDestination("Google sent a code to +33 •• •• •• 42.")).toBe("+33 •• •• •• 42");
    expect(maskedDestination("We emailed n•••@codefox.ai a code")).toBe("n•••@codefox.ai");
    expect(maskedDestination("nothing here")).toBeUndefined();
  });

  it("finds the lone number a phone prompt shows", () => {
    expect(matchNumber("Open the app\n  8 \nand tap it")).toBe("8");
    expect(matchNumber("Step 1 of 2")).toBeUndefined();
  });
});
