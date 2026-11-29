import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserContext, Cookie } from "playwright";
import { config } from "./config.js";
import { microsoftCredentialsFor, sameMicrosoftIdentity, seedMicrosoftSession } from "./microsoftSession.js";
import { noteMicrosoftPasswordRefused, resetMicrosoftPasswordRefusal } from "./microsoftLogin.js";

const mutable = config as unknown as { teamsProfileDir: string; teamsPassword: string; teamsTotpSecret: string };
const original = { ...mutable };

const cookie = (name: string): Cookie => ({
  name,
  value: "v",
  domain: "login.microsoftonline.com",
  path: "/",
  expires: -1,
  httpOnly: true,
  secure: true,
  sameSite: "None",
});

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "teams-profile-"));
  mutable.teamsProfileDir = dir;
  mutable.teamsPassword = "";
  mutable.teamsTotpSecret = "";
  writeFileSync(join(dir, ".account-email"), "Notetaker@Acme.com\n");
});
afterEach(() => {
  Object.assign(mutable, original);
  rmSync(dir, { recursive: true, force: true });
});

describe("sameMicrosoftIdentity", () => {
  it("is the Teams account's own address only, whatever its case", () => {
    expect(sameMicrosoftIdentity("notetaker@acme.com")).toBe(true);
    expect(sameMicrosoftIdentity(" NOTETAKER@acme.com ")).toBe(true);
    expect(sameMicrosoftIdentity("someone@acme.com")).toBe(false);
    expect(sameMicrosoftIdentity("")).toBe(false);
    expect(sameMicrosoftIdentity(undefined)).toBe(false);
  });

  it("is nobody when Teams was never connected", () => {
    rmSync(join(dir, ".account-email"));
    expect(sameMicrosoftIdentity("notetaker@acme.com")).toBe(false);
  });
});

describe("microsoftCredentialsFor", () => {
  it("gives the Teams account's password and key to the same address only", () => {
    mutable.teamsPassword = "ms-pw";
    mutable.teamsTotpSecret = "JBSWY3DPEHPK3PXP";
    expect(microsoftCredentialsFor("notetaker@acme.com")).toEqual({ password: "ms-pw", totpSecret: "JBSWY3DPEHPK3PXP" });
    expect(microsoftCredentialsFor("someone@acme.com")).toBeUndefined();
  });

  it("is undefined when Teams has nothing stored", () => {
    expect(microsoftCredentialsFor("notetaker@acme.com")).toBeUndefined();
  });
});

describe("microsoftCredentialsFor, after Microsoft refused the stored password", () => {
  afterEach(() => resetMicrosoftPasswordRefusal());

  it("leaves the refused password out, keeps the 2FA key, and gives a changed password again", () => {
    mutable.teamsPassword = "stale-pw";
    mutable.teamsTotpSecret = "JBSWY3DPEHPK3PXP";
    noteMicrosoftPasswordRefused("notetaker@acme.com", "stale-pw");
    expect(microsoftCredentialsFor("notetaker@acme.com")).toEqual({ password: undefined, totpSecret: "JBSWY3DPEHPK3PXP" });
    mutable.teamsPassword = "new-pw";
    expect(microsoftCredentialsFor("notetaker@acme.com")).toEqual({ password: "new-pw", totpSecret: "JBSWY3DPEHPK3PXP" });
  });

  it("is undefined when the refused password was all there was", () => {
    mutable.teamsPassword = "stale-pw";
    noteMicrosoftPasswordRefused("notetaker@acme.com", "stale-pw");
    expect(microsoftCredentialsFor("notetaker@acme.com")).toBeUndefined();
  });
});

describe("seedMicrosoftSession", () => {
  const context = () => ({ addCookies: vi.fn(async () => {}) }) as unknown as BrowserContext & {
    addCookies: ReturnType<typeof vi.fn>;
  };

  it("lends Teams' Microsoft cookies to the same address", async () => {
    const ctx = context();
    const cookies = [cookie("ESTSAUTHPERSISTENT"), cookie("buid")];
    await expect(seedMicrosoftSession(ctx, "notetaker@acme.com", async () => cookies)).resolves.toBe(true);
    expect(ctx.addCookies).toHaveBeenCalledWith(cookies);
  });

  it("never lends them to another address, and doesn't even read them", async () => {
    const ctx = context();
    const read = vi.fn(async () => [cookie("ESTSAUTHPERSISTENT")]);
    await expect(seedMicrosoftSession(ctx, "someone@acme.com", read)).resolves.toBe(false);
    expect(read).not.toHaveBeenCalled();
    expect(ctx.addCookies).not.toHaveBeenCalled();
  });

  it("lends nothing when Teams holds no lasting sign-in", async () => {
    const ctx = context();
    await expect(seedMicrosoftSession(ctx, "notetaker@acme.com", async () => [cookie("ESTSAUTH")])).resolves.toBe(false);
    expect(ctx.addCookies).not.toHaveBeenCalled();
  });

  it("swallows a failed read into false, so the sign-in goes on as before", async () => {
    const ctx = context();
    const read = async (): Promise<Cookie[]> => {
      throw new Error("chrome would not start");
    };
    await expect(seedMicrosoftSession(ctx, "notetaker@acme.com", read)).resolves.toBe(false);
  });
});
