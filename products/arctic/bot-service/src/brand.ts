/**
 * How this bot-service is branded. Leaf module, env only, zero imports — the
 * worker, the greeting text and the chat parser all read it.
 *
 * Mirrors the app's `lib/brand.ts` resolver: the same env vars are set on both
 * containers (see docker-compose.yml), so the name the app reports and
 * the name a call actually sees can't drift apart.
 */
const env = (key: string) => process.env[key]?.trim() || undefined;

/**
 * The shipped product name. A `BRAND_NAME` different from this is an env
 * white-label, and the tile stops wearing the shipped "ARCTIC MEET" render
 * (see camera.ts `useShippedWordmark`).
 */
export const DEFAULT_BRAND_NAME = "Arctic";

/** Product name — the greeting introduces the bot by it. */
export const BRAND_NAME = env("BRAND_NAME") || DEFAULT_BRAND_NAME;

/** Display name the bot joins calls with. */
export const BOT_NAME = env("BOT_NAME") || `${BRAND_NAME} Notetaker`;

/** A name as a chat trigger word: lowercased, spaces dropped ("Acme meet" → "acmemeet"). */
export function handleFor(name: string): string {
  return name.toLowerCase().replace(/\s+/g, "");
}

/** In-meeting chat trigger word: "@<handle> …" / "hey <handle> …". */
export const BRAND_HANDLE = handleFor(env("BRAND_HANDLE") || BRAND_NAME);

/**
 * The chat handle for one dispatch. A tenant that renamed its workspace
 * (BotSpec.brandName, from the app's org branding) is addressed by its own
 * name, so the tile hint, the greeting and the help table say "@acmemeet"
 * rather than this box's "@arctic". A dispatched name equal to this box's own
 * BRAND_NAME is not a rename and keeps the install handle, BRAND_HANDLE
 * override included.
 */
export function handleForBrand(brandName: string | undefined): string {
  const name = brandName?.trim();
  return name && name !== BRAND_NAME ? handleFor(name) : BRAND_HANDLE;
}

/**
 * Attribution drawn on the camera tile when the shipped render can't be used.
 * "none" means no attribution at all; empty is NOT that (the compose files
 * pass every BRAND_* through blank by default).
 */
export const BRAND_BYLINE = env("BRAND_BYLINE") === "none" ? "" : env("BRAND_BYLINE") || "by Codefox";

/**
 * The display name of the Google account the bot signs in as, exactly as it
 * appears in a meeting roster.
 *
 * This is NOT the same thing as BOT_NAME, and the difference is load-bearing.
 * On Meet, guest joins are refused in practice, so production
 * always joins signed in — and a signed-in join never shows the green room's
 * name field, so BOT_NAME is never typed and the roster shows the GOOGLE
 * ACCOUNT's name instead. Zoom, and Teams joining as a guest, are the other
 * way round: they take the typed name. One bot, two labels, decided by the
 * platform. Teams joining signed in (a Microsoft 365 account connected in
 * Settings) has no name field either and shows that account's display name,
 * which the Teams roster read also checks against this var: on such an
 * install, give the Microsoft account this same name.
 *
 * Nothing here can rename a Google account — that is Google Admin, and a
 * white-labelled install has to do it there. What this var
 * does is tell the worker what that account is called, so the bot recognises
 * ITSELF in the roster. Get it wrong and the bot counts as its own attendee:
 * it enters the attendance stream, and auto-leave never fires because the
 * roster is never empty of "other" people.
 *
 * Defaults to BOT_NAME, which is the pre-existing behaviour.
 */
export const BOT_ACCOUNT_NAME = env("BOT_ACCOUNT_NAME") || BOT_NAME;

/** Every label this bot can appear under, for self-recognition in a roster. */
export const SELF_NAMES: readonly string[] = [...new Set([BOT_NAME, BOT_ACCOUNT_NAME])];
