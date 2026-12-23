/**
 * Pure, so a client component can import the field metadata. A field's `key` is the same string as the env var
 * it overrides. Not here: what the server's environment alone decides (`SERVER_ONLY_KEYS`), which the app
 * neither lists nor saves.
 */

import { ARABIC_TRANSCRIPTION_KEY } from "./arabic-core";
import { signInManagedBy } from "./deployment";
import { ASSISTANT_CHAT_URL_KEY, ASSISTANT_NAME_KEY, assistantChatUrlIssue, assistantNameIssue } from "./assistant";
import { externalDirectoryIssue, MEMBERSHIP_ADMIN_URL_KEY } from "./directory";

const RECORDING_NOTICE_TEXT_KEY = "BOT_RECORDING_NOTICE_TEXT";
const RECORDING_NOTICE_MAX = 500;

export type ConfigGroup = "notetaker" | "auth" | "agent";

export interface ConfigField {
  key: string;
  label: string;
  group: ConfigGroup;
  /** Encrypted at rest and never sent back to the browser: the API says only whether one is set. */
  secret: boolean;
  /** bot-service has its own environment and no database, so `/api/bot-config` hands it these. */
  botService?: boolean;
  /** One line: what it changes, not what it is. */
  help: string;
  placeholder?: string;
  options?: readonly string[];
}

export const CONFIG_FIELDS: readonly ConfigField[] = [
  {
    key: ASSISTANT_NAME_KEY,
    label: "Assistant name",
    group: "agent",
    secret: false,
    placeholder: "Firm agent",
    help: "What the Ask action calls the chat below when questions are handed to it. Blank keeps the product's own wording.",
  },
  {
    key: ASSISTANT_CHAT_URL_KEY,
    label: "Chat to hand questions to",
    group: "agent",
    secret: false,
    placeholder: "https://your-platform.example/acme-chat",
    help: "An https address ending in /acme-chat. When set, a meeting's Ask tab stops answering in this app and instead opens that chat with the meeting attached (?attach=acmemeeting:<meeting id>&draft=<text>). The meeting's Ask endpoint is switched off with it. Blank keeps the built-in Ask.",
  },

  {
    key: "BOT_GOOGLE_PASSWORD",
    label: "Bot account password",
    group: "notetaker",
    secret: true,
    botService: true,
    help: "Lets the notetaker clear Google's periodic “verify it's you” wall itself instead of the join hanging.",
  },
  {
    key: "BOT_ZOOM_EMAIL",
    label: "Bot Zoom email",
    group: "notetaker",
    secret: false,
    botService: true,
    placeholder: "notetaker@your-domain.com",
    help: "A Zoom account for the notetaker, used only when a host admits signed-in Zoom users only. Email and password sign-in, not SSO.",
  },
  {
    key: "BOT_ZOOM_PASSWORD",
    label: "Bot Zoom password",
    group: "notetaker",
    secret: true,
    botService: true,
    help: "With the email above, the notetaker signs itself in when Zoom asks, instead of the join failing. Leave two-factor authentication off on that account.",
  },
  {
    key: "BOT_GOOGLE_TOTP_SECRET",
    label: "Bot account 2FA key",
    group: "notetaker",
    secret: true,
    botService: true,
    help: "The bot Google account's authenticator setup key (base32 or an otpauth:// URI). Lets the notetaker answer its own authenticator 2FA instead of waiting for someone to read a code. Leave blank if the account has no authenticator second factor.",
  },
  {
    key: "BOT_ZOOM_TOTP_SECRET",
    label: "Bot Zoom 2FA key",
    group: "notetaker",
    secret: true,
    botService: true,
    help: "The bot Zoom account's authenticator setup key, used the same way when Zoom asks for a code.",
  },
  {
    key: "BOT_TEAMS_TOTP_SECRET",
    label: "Bot Teams 2FA key",
    group: "notetaker",
    secret: true,
    botService: true,
    help: "The bot Microsoft 365 account's authenticator setup key, used the same way when Microsoft asks for a code.",
  },
  {
    key: "BOT_TEAMS_PASSWORD",
    label: "Bot Teams password",
    group: "notetaker",
    secret: true,
    botService: true,
    help: "Only needed so the notetaker can sign Teams back in by itself when its session expires. A Teams meeting join does not need it. Leave blank to have an expired Teams session wait for a manual reconnect.",
  },
  {
    key: "BOT_RECORD_VIDEO",
    label: "Record meetings to video",
    group: "notetaker",
    secret: false,
    botService: true,
    options: ["", "1"],
    help: "Keeps an MP4 of each call on this box. Off by default: it uses real disk, and people are being recorded.",
  },
  {
    key: "BOT_FULL_RETRANSCRIBE",
    label: "Re-transcribe the full recording after the call",
    group: "notetaker",
    secret: false,
    botService: true,
    options: ["", "0"],
    help: "On by default: the notetaker keeps the call's audio, and once the call ends the whole recording is transcribed again in one pass (more accurate than the live lines, which are cut every 15 seconds) and replaces the transcript before the notes are written. Keeps about 60 MB per hour of call on this box until the pass is done; the live transcript stays if the pass fails. 0 turns it off.",
  },
  // Read by the app, not the bot-service: a change applies at once.
  {
    key: ARABIC_TRANSCRIPTION_KEY,
    label: "Arabic transcripts",
    group: "notetaker",
    secret: false,
    options: ["", "1"],
    help: "Off by default. 1 lets a meeting's owner have its transcript written again in Arabic, and adds Arabic to Import recordings. The first use downloads a 680 MB model to this box; no audio leaves it. While this is on, each call's audio stays on this box for 24 hours after its transcript is written (about 60 MB per hour of call), so there is something to write it from. Needs “Re-transcribe the full recording after the call” on.",
  },
  {
    key: "BOT_MEET_AUDIO_ONLY",
    label: "Google Meet: receive audio only",
    group: "notetaker",
    secret: false,
    botService: true,
    options: ["", "0", "1"],
    help: "On by default: asks Google Meet to stop sending participants' video to the notetaker while nothing records the call, which cuts its CPU by about four fifths. 0 turns it off. Does nothing while “Record meetings to video” is on, and a recording started during the call turns video back on first. Takes effect when the notetaker restarts.",
  },
  {
    key: "BOT_HIDE_VIDEO_TILES",
    label: "Teams and Zoom: don't draw participants' video",
    group: "notetaker",
    secret: false,
    botService: true,
    options: ["", "0", "1"],
    help: "On by default: the notetaker stops drawing participants' video tiles in Teams and Zoom while nothing records the call, which cuts its CPU by about a third. Names and speaker detection are unaffected. 0 turns it off. A recording turns the video back on first. Takes effect when the notetaker restarts.",
  },
  {
    key: "BOT_AUDIO_CLEANUP",
    label: "Clean meeting audio before transcription",
    group: "notetaker",
    secret: false,
    botService: true,
    options: ["", "0", "1"],
    help: "On by default: the notetaker filters each recording before speech-to-text, cutting rumble below 80 Hz and evening out quiet and loud speakers, which helps accuracy when some participants are quiet. 0 turns it off. Takes effect when the notetaker restarts.",
  },
  {
    key: "BOT_MEET_CAPTIONS_PRIMARY",
    label: "Google Meet: use Meet's captions as the transcript",
    group: "notetaker",
    secret: false,
    botService: true,
    options: ["", "0", "1"],
    help: "On by default: in Google Meet the notetaker keeps Meet's own live captions and uses them as the transcript wherever they cover the call, tagging those lines \"Meet captions\". Speech-to-text is skipped for the stretches the captions carried and only runs where they missed something, which saves most of its CPU on a Meet call. Meet writes captions in the language set in the call's caption settings, so a call whose speakers use another language reads better with this off. 0 turns it off. Takes effect when the notetaker restarts.",
  },
  // Not `botService`: that is read once, when bot-service boots. These travel on each dispatch (lib/bot.ts), so
  // a change reaches the next call.
  {
    key: "BOT_RECORDING_NOTICE",
    label: "Recording notice",
    group: "notetaker",
    secret: false,
    options: ["", "off"],
    help: "Posted in the meeting chat as soon as the bot is admitted (Meet, Teams, Zoom). On by default; turn it off only if you give notice another way.",
  },
  {
    key: RECORDING_NOTICE_TEXT_KEY,
    label: "Recording notice text",
    group: "notetaker",
    secret: false,
    // Mirrors DEFAULT_RECORDING_NOTICE in bot-service/src/worker/chatGreeting.ts, which owns the default: a blank
    // field sends nothing.
    placeholder: "This meeting is being recorded and transcribed by {name}. Staying on the call means you consent.",
    help: "Blank uses the default shown. {name} becomes the notetaker's product name. One line, and it cannot start with @.",
  },

  // Only what a runtime settings reader uses: provider registration, admission and the proxy read the
  // environment (`ENV_AUTH_KEYS`).
  {
    key: "AUTH_SSO_LABEL",
    label: "Sign-in label",
    group: "auth",
    secret: false,
    placeholder: "Acme directory",
    help: "Overrides the issuer host on the sign-in screen, for a tenant whose issuer host means nothing to the people signing in.",
  },
  {
    key: "SUPPORT_EMAIL",
    label: "Support address",
    group: "auth",
    secret: false,
    placeholder: "it@your-org.com",
    help: "Shown on the sign-in screen as the way to ask for access. Public, that page has no session in front of it, so set an address you are happy to publish.",
  },
  {
    key: MEMBERSHIP_ADMIN_URL_KEY,
    label: "Membership managed at",
    group: "auth",
    secret: false,
    placeholder: "https://acme.ai/admin/users",
    help: "Set when another directory decides who is in. People then links there instead of inviting and deactivating, and sessions renew daily: the session length changes on the next restart.",
  },
] as const;

export const CONFIG_KEYS: readonly string[] = CONFIG_FIELDS.map((f) => f.key);

export function configField(key: string): ConfigField | undefined {
  return CONFIG_FIELDS.find((f) => f.key === key);
}

/**
 * Null when it is fine. A stored membership URL that is no URL would switch external-directory mode on with a
 * dead link, which boot validation cannot catch because it reads env.
 */
export function configValueIssue(key: string, value: string | null): string | null {
  if (key === ASSISTANT_NAME_KEY && value) return assistantNameIssue(value);
  if (key === ASSISTANT_CHAT_URL_KEY && value) return assistantChatUrlIssue(value);
  if (key === RECORDING_NOTICE_TEXT_KEY && value) return recordingNoticeTextIssue(value);
  if (TOTP_SECRET_KEYS.has(key) && value) return totpKeyIssue(value);
  if (key !== MEMBERSHIP_ADMIN_URL_KEY || !value) return null;
  return externalDirectoryIssue({ [key]: value });
}

const TOTP_SECRET_KEYS = new Set(["BOT_GOOGLE_TOTP_SECRET", "BOT_ZOOM_TOTP_SECRET", "BOT_TEAMS_TOTP_SECRET"]);

/**
 * Fields that decide who gets in. When something outside manages this box's sign-in
 * (`ARCTIC_SIGN_IN_MANAGED_BY`) they are read from the environment only: a saved value could shadow what the
 * manager wrote. The sign-in screen's label and support address are only copy, so they stay editable.
 */
const LOCKABLE_AUTH_KEYS: ReadonlySet<string> = new Set([
  "ALLOWED_EMAIL_DOMAINS",
  "ADMIN_EMAILS",
  "CODEFOX_AUTH_ISSUER",
  "AUTH_OIDC_ID",
  "AUTH_OIDC_SECRET",
  "AUTH_OIDC_ISSUER",
  MEMBERSHIP_ADMIN_URL_KEY,
]);

/** Read directly from env, the proxy included: a database save could not apply them. */
const ENV_AUTH_KEYS: ReadonlySet<string> = new Set([
  "ALLOWED_EMAIL_DOMAINS", "ADMIN_EMAILS", "CODEFOX_AUTH_ISSUER",
  "AUTH_OIDC_ID", "AUTH_OIDC_SECRET", "AUTH_OIDC_ISSUER",
]);

/** `lib/email.ts` reads the environment directly. */
const ENV_MAIL_KEYS: ReadonlySet<string> = new Set(["RESEND_API_KEY", "RESEND_FROM_EMAIL"]);

/**
 * Never listed, a save is refused (`configLockIssue`), and a row an older build stored is never read as the
 * running value (`resolveConfig`).
 */
const SERVER_ONLY_KEYS: ReadonlySet<string> = new Set([...ENV_AUTH_KEYS, ...ENV_MAIL_KEYS]);

/**
 * Foxden Admin while it is connected, else the commands. Not the suite's `serverSettingPlace`: the bot's
 * container reads this file and does not carry `@codefox/shared`.
 */
const changedAt = (env: Record<string, string | undefined>, page: string): string =>
  env.CODEFOX_AUTH_ORIGIN && env.CODEFOX_AUTH_FEED_SECRET
    ? `Change it in Foxden Admin, under ${page}.`
    : "Use foxden config edit --product recall, then foxden restart --product recall.";

/** null when the key is editable. */
export function configLockedBy(key: string, env: Record<string, string | undefined>): string | null {
  const who = signInManagedBy(env);
  if (who && LOCKABLE_AUTH_KEYS.has(key)) return who;
  return SERVER_ONLY_KEYS.has(key) ? "the server environment (Foxden)" : null;
}

/** null when saving is allowed. */
export function configLockIssue(key: string, env: Record<string, string | undefined>): string | null {
  if (ENV_MAIL_KEYS.has(key)) return `Email is set on the server, not here. ${changedAt(env, "Connections")}`;
  if (ENV_AUTH_KEYS.has(key) && !signInManagedBy(env)) {
    return `Sign-in reads the server environment. ${changedAt(env, "Products, Arctic, Settings")}`;
  }
  const who = configLockedBy(key, env);
  return who ? `Sign-in is managed in ${who}. Change it there.` : null;
}

/**
 * The same check as the bot's (bot-service/src/totp.ts), so a pasted password or an unusable `otpauth://` link
 * is caught at save time instead of never producing a code.
 */
const NOT_A_KEY =
  "That doesn't look like an authenticator setup key. Paste the base32 key (or the otpauth:// link) from the account's two-factor setup, not its password.";

function isBase32Secret(raw: string): boolean {
  const base32 = raw.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();
  return base32.length >= 16 && /^[A-Z2-7]+$/.test(base32);
}

function totpKeyIssue(value: string): string | null {
  const v = value.trim();
  if (/^otpauth:\/\//i.test(v)) {
    let url: URL;
    try {
      url = new URL(v);
    } catch {
      return NOT_A_KEY;
    }
    if (url.hostname.toLowerCase() !== "totp") return NOT_A_KEY;
    const secret = url.searchParams.get("secret");
    if (!secret || !isBase32Secret(secret)) return NOT_A_KEY;
    const digits = url.searchParams.get("digits");
    if (digits && digits !== "6" && digits !== "8") return NOT_A_KEY;
    const alg = url.searchParams.get("algorithm");
    if (alg && !["SHA1", "SHA256", "SHA512"].includes(alg.toUpperCase())) return NOT_A_KEY;
    return null;
  }
  return isBase32Secret(v) ? null : NOT_A_KEY;
}

/**
 * A line starting with "@" could be the bot's own trigger word, and it would obey itself. The bot guards
 * against that too; here the admin hears about it.
 */
function recordingNoticeTextIssue(value: string): string | null {
  if (value.length > RECORDING_NOTICE_MAX) {
    return `Recording notice text must be ${RECORDING_NOTICE_MAX} characters or fewer.`;
  }
  if (value.trimStart().startsWith("@")) return "Recording notice text cannot start with @.";
  return null;
}

/**
 * "" when off (the bot posts nothing), the custom text when set, else undefined: the field is left out and the
 * bot posts its default.
 */
export function recordingNoticeFor(get: (key: string) => string | undefined): string | undefined {
  if (get("BOT_RECORDING_NOTICE") === "off") return "";
  return get(RECORDING_NOTICE_TEXT_KEY) || undefined;
}

/** Shown in the panel, so an operator whose .env edit changes nothing knows why. */
export type ConfigSource = "settings" | "env" | "unset";

/**
 * A saved value wins over env, and a stored empty string means "cleared", not "unset". A locked sign-in field
 * reads only the environment, so a value saved before the lock cannot shadow it.
 */
export function resolveConfig(
  key: string,
  stored: string | null | undefined,
  env: Record<string, string | undefined>,
): { value: string | undefined; source: ConfigSource } {
  if (stored !== null && stored !== undefined && !configLockedBy(key, env)) {
    const trimmed = stored.trim();
    return { value: trimmed || undefined, source: "settings" };
  }
  const fromEnv = env[key]?.trim();
  return fromEnv ? { value: fromEnv, source: "env" } : { value: undefined, source: "unset" };
}
