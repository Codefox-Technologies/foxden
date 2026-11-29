import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { config } from "./config.js";
import { credsOf, hasStoredCredentials, storedCredentials } from "./connect.js";
import { noteMicrosoftPasswordRefused, resetMicrosoftPasswordRefusal } from "./microsoftLogin.js";

type Mutable = {
  teamsProfileDir: string;
  zoomProfileDir: string;
  teamsPassword: string;
  teamsTotpSecret: string;
  zoomEmail: string;
  zoomPassword: string;
  zoomTotpSecret: string;
};
const mutable = config as unknown as Mutable;
const original = { ...mutable };
const EMAIL = "notetaker@acme.com";
let teams = "";
let zoom = "";

beforeEach(() => {
  teams = mkdtempSync(join(tmpdir(), "teams-profile-"));
  zoom = mkdtempSync(join(tmpdir(), "zoom-profile-"));
  Object.assign(mutable, {
    teamsProfileDir: teams,
    zoomProfileDir: zoom,
    teamsPassword: "stored-ms-pw",
    teamsTotpSecret: "",
    zoomEmail: EMAIL,
    zoomPassword: "",
    zoomTotpSecret: "",
  });
  writeFileSync(join(teams, ".account-email"), `${EMAIL}\n`);
});
afterEach(() => {
  Object.assign(mutable, original);
  resetMicrosoftPasswordRefusal();
  rmSync(teams, { recursive: true, force: true });
  rmSync(zoom, { recursive: true, force: true });
});

describe("credsOf, a Zoom account that signs in with Microsoft", () => {
  it("never carries the stored Microsoft password into a Connect someone is watching", () => {
    expect(credsOf({ email: EMAIL, password: "zoom-pw" }, "zoom").microsoft).toBeUndefined();
    // Not even if a caller hands it over: only an unattended run types stored secrets.
    expect(credsOf({ email: EMAIL, microsoft: { password: "stored-ms-pw" } }, "zoom").microsoft).toBeUndefined();
  });

  it("carries it into the keeper's unattended re-auth", () => {
    const creds = storedCredentials("zoom");
    expect(creds.microsoft).toEqual({ password: "stored-ms-pw", totpSecret: undefined });
    expect(credsOf({ ...creds, unattended: true }, "zoom").microsoft).toEqual({ password: "stored-ms-pw", totpSecret: undefined });
  });
});

describe("stored credentials after Microsoft refused the stored password", () => {
  it("leaves it out of Teams' re-auth, so the keeper asks for a person instead of retyping it", () => {
    expect(hasStoredCredentials("teams")).toBe(true);
    noteMicrosoftPasswordRefused(EMAIL, "stored-ms-pw");
    expect(storedCredentials("teams").password).toBeUndefined();
    expect(hasStoredCredentials("teams")).toBe(false);
    expect(storedCredentials("zoom").microsoft).toBeUndefined();
  });

  it("types a changed password again", () => {
    noteMicrosoftPasswordRefused(EMAIL, "stored-ms-pw");
    mutable.teamsPassword = "new-ms-pw";
    expect(storedCredentials("teams").password).toBe("new-ms-pw");
    expect(storedCredentials("zoom").microsoft?.password).toBe("new-ms-pw");
  });
});
