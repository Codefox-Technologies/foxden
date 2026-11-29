import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { BrowserContext, Cookie } from "playwright";
import { config } from "./config.js";
import { MICROSOFT_LOGIN_ORIGINS, MICROSOFT_PERSISTENT_COOKIE, microsoftPasswordRefused } from "./microsoftLogin.js";
import { accountProfileDir, connectedEmail, launchProfile } from "./profile.js";

/**
 * Lend the Teams account's Microsoft sign-in to a Zoom sign-in for the same
 * address.
 *
 * A Zoom account that signs in with Microsoft (Zoom's "Sign in with
 * Microsoft", or an SSO that Entra answers) is sent from zoom.us to
 * Microsoft's own sign-in with `prompt=select_account`. A browser with no
 * lasting Microsoft session then wants the account's password and second
 * factor, which a Zoom account has no stored copy of, so every unattended
 * re-auth and every sign-in-only meeting stopped on Microsoft's "Pick an
 * account" for a person (a self-hosted install).
 *
 * The Teams account on the same box is that same Microsoft identity, and its
 * profile already holds Entra's lasting cookie (`ESTSAUTHPERSISTENT`, set by
 * "Stay signed in? Yes" at its own Connect). Copying Entra's cookies into the
 * Zoom browser first makes the Microsoft hop answer itself: the account's
 * row is picked, Entra signs it in without asking, and Zoom completes.
 *
 * Only ever for the SAME address: the Teams account's connected email must be
 * the Zoom account's, so a Zoom account can never be signed in as another
 * Microsoft identity. Values are never logged; failures log and return false,
 * and the sign-in then goes on exactly as it did without this.
 */

/** Whether the Teams account on this box is the same Microsoft identity as this address. */
export function sameMicrosoftIdentity(email: string | null | undefined): boolean {
  const teams = connectedEmail("teams");
  const mine = email?.trim().toLowerCase();
  return !!mine && !!teams && teams.trim().toLowerCase() === mine;
}

/**
 * The Microsoft account's own password and 2FA key, for the Microsoft pages a
 * Zoom sign-in passes through: the Teams account's, and only when it is the
 * same address. A password Microsoft already refused is left out until it
 * changes. Undefined when there is none to give.
 */
export function microsoftCredentialsFor(
  email: string | null | undefined,
): { password?: string; totpSecret?: string } | undefined {
  if (!email || !sameMicrosoftIdentity(email)) return undefined;
  const stored = config.teamsPassword || undefined;
  const password = stored && !microsoftPasswordRefused(email, stored) ? stored : undefined;
  const totpSecret = config.teamsTotpSecret || undefined;
  return password || totpSecret ? { password, totpSecret } : undefined;
}

/**
 * The files that hold a profile's cookies and the key Chrome encrypts them
 * with. Copying just these (not the 100+ MB profile) is enough for a browser
 * to read the cookies back; the cookie store's location varies by Chrome build.
 */
const COOKIE_FILES = [
  "Local State",
  "Default/Cookies",
  "Default/Cookies-journal",
  "Default/Cookies-wal",
  "Default/Network/Cookies",
  "Default/Network/Cookies-journal",
  "Default/Network/Cookies-wal",
];

/**
 * Entra's cookies from the Teams account's profile. Read through a throwaway
 * headless Chrome over a copy of the cookie store, never the profile itself:
 * a Teams join or Connect may hold it, and nothing here may write to it.
 */
export async function readTeamsMicrosoftCookies(): Promise<Cookie[]> {
  const src = accountProfileDir("teams");
  const tmp = await mkdtemp(join(tmpdir(), "ms-session-"));
  try {
    let copied = 0;
    for (const file of COOKIE_FILES) {
      if (!existsSync(join(src, file))) continue;
      await mkdir(dirname(join(tmp, file)), { recursive: true });
      await cp(join(src, file), join(tmp, file));
      copied++;
    }
    if (copied === 0) return [];
    const context = await launchProfile({ headless: true, channel: "chrome", profileDir: tmp });
    try {
      return await context.cookies([...MICROSOFT_LOGIN_ORIGINS]);
    } finally {
      await context.close().catch(() => {});
    }
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Give a Zoom sign-in's browser the Teams account's Microsoft sign-in, when
 * the two are the same address and Teams holds a lasting one. True when the
 * cookies went in.
 */
export async function seedMicrosoftSession(
  context: BrowserContext,
  email: string | null | undefined,
  read: () => Promise<Cookie[]> = readTeamsMicrosoftCookies,
): Promise<boolean> {
  if (!sameMicrosoftIdentity(email)) return false;
  try {
    const cookies = await read();
    if (!cookies.some((c) => c.name === MICROSOFT_PERSISTENT_COOKIE)) {
      console.warn("[microsoft] the Teams account holds no lasting Microsoft sign-in to lend Zoom; reconnect Teams");
      return false;
    }
    await context.addCookies(cookies);
    console.log(`[microsoft] lent the Teams account's Microsoft sign-in to Zoom (${cookies.length} cookies)`);
    return true;
  } catch (err) {
    console.warn(
      "[microsoft] could not lend the Teams account's Microsoft sign-in to Zoom:",
      err instanceof Error ? err.message : err,
    );
    return false;
  }
}
