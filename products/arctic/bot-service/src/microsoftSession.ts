import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { BrowserContext, Cookie } from "playwright";
import { config } from "./config.js";
import { MICROSOFT_LOGIN_ORIGINS, MICROSOFT_PERSISTENT_COOKIE, microsoftPasswordRefused } from "./microsoftLogin.js";
import { accountProfileDir, connectedEmail, launchProfile } from "./profile.js";

/**
 * Lends the Teams account's Microsoft sign-in to a Zoom sign-in for the same address. Zoom sends the browser
 * to Microsoft with `prompt=select_account`, and without Entra's lasting cookie that stops at "Pick an
 * account" for a person.
 * Only ever for the same address, so a Zoom account is never signed in as another Microsoft identity. Cookie
 * values are never logged; a failure logs and returns false, and the sign-in goes on without this.
 */

export function sameMicrosoftIdentity(email: string | null | undefined): boolean {
  const teams = connectedEmail("teams");
  const mine = email?.trim().toLowerCase();
  return !!mine && !!teams && teams.trim().toLowerCase() === mine;
}

/**
 * The Teams account's own, only when it is the same address. A password Microsoft refused is left out until it
 * changes.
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
 * The cookie store and the key Chrome encrypts it with: enough to read the cookies, without the 100+ MB
 * profile. The location varies by Chrome build.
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
 * Read from a copy in a throwaway headless Chrome, never the profile itself: a Teams join or Connect may hold
 * it, and nothing here may write to it.
 */
async function readTeamsMicrosoftCookies(): Promise<Cookie[]> {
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
