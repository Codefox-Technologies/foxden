import { describe, expect, it } from "vitest";
import { assertSomeoneCanSignIn, doorsFrom, readChoices, SIGN_IN_CHOICES_KEY, SignInChoiceRefused } from "./doors";

const all = { google: true, entra: true, email: true };

describe("the Owner's sign-in provider switches", () => {
  it("reads a missing or malformed setting as on, so a box set up before the switch keeps its buttons", () => {
    expect(readChoices({})).toEqual({ google: true, entra: true });
    expect(readChoices(null)).toEqual({ google: true, entra: true });
    expect(readChoices({ [SIGN_IN_CHOICES_KEY]: "nonsense" })).toEqual({ google: true, entra: true });
    expect(readChoices({ [SIGN_IN_CHOICES_KEY]: { google: false } })).toEqual({ google: false, entra: true });
    expect(readChoices({ [SIGN_IN_CHOICES_KEY]: { entra: false } })).toEqual({ google: true, entra: false });
  });

  it("shows a provider only when it is both set up and on; the email link has no switch", () => {
    expect(doorsFrom(all, { google: true, entra: false })).toEqual({ google: true, entra: false, email: true });
    expect(doorsFrom({ google: false, entra: true, email: false }, { google: true, entra: true })).toEqual({ google: false, entra: true, email: false });
  });

  it("refuses a choice that leaves nobody a way in", () => {
    const providersOnly = { google: true, entra: true, email: false };
    expect(() => assertSomeoneCanSignIn(providersOnly, { google: false, entra: false })).toThrow(SignInChoiceRefused);
    expect(() => assertSomeoneCanSignIn(providersOnly, { google: false, entra: true })).not.toThrow();
    // Microsoft is on but not set up: that is no way in either.
    expect(() => assertSomeoneCanSignIn({ google: true, entra: false, email: false }, { google: false, entra: true })).toThrow(SignInChoiceRefused);
  });

  it("allows both providers off while the email link still works", () => {
    expect(() => assertSomeoneCanSignIn(all, { google: false, entra: false })).not.toThrow();
  });
});
