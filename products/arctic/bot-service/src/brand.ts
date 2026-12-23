/**
 * Env only, no imports. Mirrors the app's `lib/brand.ts`; both containers get the same variables
 * (docker-compose.yml).
 */
const env = (key: string) => process.env[key]?.trim() || undefined;

/**
 * Any other `BRAND_NAME` is a white label, and the tile stops wearing the shipped "ARCTIC MEET" render
 * (camera.ts `useShippedWordmark`).
 */
export const DEFAULT_BRAND_NAME = "Arctic";

export const BRAND_NAME = env("BRAND_NAME") || DEFAULT_BRAND_NAME;

export const BOT_NAME = env("BOT_NAME") || `${BRAND_NAME} Notetaker`;

/** "Acme meet" becomes "acmemeet". */
function handleFor(name: string): string {
  return name.toLowerCase().replace(/\s+/g, "");
}

export const BRAND_HANDLE = handleFor(env("BRAND_HANDLE") || BRAND_NAME);

/**
 * A tenant that renamed its workspace is addressed by its own name. A name equal to this box's BRAND_NAME is
 * not a rename and keeps BRAND_HANDLE, override included.
 */
export function handleForBrand(brandName: string | undefined): string {
  const name = brandName?.trim();
  return name && name !== BRAND_NAME ? handleFor(name) : BRAND_HANDLE;
}

/** "none" means no attribution; empty does not (the compose files pass every BRAND_* through blank). */
export const BRAND_BYLINE = env("BRAND_BYLINE") === "none" ? "" : env("BRAND_BYLINE") || "by Codefox";

/**
 * The name of the bot's account as a roster shows it, which is how the bot recognises itself. A signed-in join
 * (Meet, or Teams with an account) shows the account's name; a guest join shows BOT_NAME. Get it wrong and the
 * bot counts as an attendee and never leaves an empty call. This does not rename the account: that is done
 * with the provider, and a Google and a Microsoft account must carry the same name.
 */
export const BOT_ACCOUNT_NAME = env("BOT_ACCOUNT_NAME") || BOT_NAME;

export const SELF_NAMES: readonly string[] = [...new Set([BOT_NAME, BOT_ACCOUNT_NAME])];
