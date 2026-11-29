/**
 * The catalogue of settings-backed configuration, and the rule for resolving
 * one value. Pure — no DB, no `server-only` — so it is unit-testable and safe
 * to import from a client component that only needs the field metadata.
 *
 * Why this exists: every one of these used to be an env var, which meant that
 * changing an API key or a bot setting was an engineer editing a
 * file on a box and redeploying. On an install someone else operates, that
 * makes the operator a dependency for routine administration. A key belongs to
 * whoever pays for it, and they should be able to paste it in.
 *
 * A field's `key` is deliberately the SAME string as the env var it overrides.
 * The mapping is then obvious in both directions: the panel can say "this
 * overrides BOT_ZOOM_PASSWORD", and someone reading a .env can find the
 * setting that supersedes it.
 *
 * What is NOT here: anything the server's own environment decides and a saved
 * value could never apply (`SERVER_ONLY_KEYS`: who may sign in and through
 * which provider, and the mail transport). Those are set on the server with
 * `foxden`, are listed nowhere in the app, and saving one is refused with a
 * sentence that says so.
 */

import { signInManagedBy } from "./deployment";
import { ASSISTANT_CHAT_URL_KEY, ASSISTANT_NAME_KEY, assistantChatUrlIssue, assistantNameIssue } from "./assistant";
import { externalDirectoryIssue, MEMBERSHIP_ADMIN_URL_KEY } from "./directory";

const RECORDING_NOTICE_TEXT_KEY = "BOT_RECORDING_NOTICE_TEXT";
const RECORDING_NOTICE_MAX = 500;

export type ConfigGroup = "notetaker" | "auth" | "agent";

export interface ConfigField {
  /** Same name as the env var it overrides. */
  key: string;
  label: string;
  group: ConfigGroup;
  /**
   * Encrypted at rest and never echoed back to the browser — the API returns
   * only whether one is set. A non-secret round-trips so the panel can show it.
   */
  secret: boolean;
  /**
   * Shipped to bot-service by `/api/bot-config`. bot-service runs in its own
   * container with its own environment and no database, so anything it needs
   * has to be handed to it rather than read.
   */
  botService?: boolean;
  /** One line under the input. Say what it changes, not what it is. */
  help: string;
  placeholder?: string;
  /** Constrains the input to a fixed set. */
  options?: readonly string[];
}

export const CONFIG_FIELDS: readonly ConfigField[] = [
  {
    key: ASSISTANT_NAME_KEY,
    label: "Assistant name",
    group: "agent",
    secret: false,
    placeholder: "Firm agent",
    help: "What the in-meeting helper is called on screen: the Sidecar button and panel, and the Ask action when questions are handed to a chat below. Blank keeps the product's own wording.",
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
  // The recording notice is NOT `botService`: that channel is read once, when
  // bot-service boots. These two are resolved per dispatch in lib/bot.ts and
  // travel on the POST /bots body, so a change reaches the very next call.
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
    // Mirrors DEFAULT_RECORDING_NOTICE in bot-service/src/worker/chatGreeting.ts,
    // which owns the default: a blank field sends nothing and the bot uses it.
    placeholder: "This meeting is being recorded and transcribed by {name}. Staying on the call means you consent.",
    help: "Blank uses the default shown. {name} becomes the notetaker's product name. One line, and it cannot start with @.",
  },

  // ── Auth ──────────────────────────────────────────────────────────────────
  // Provider registration, admission and middleware read the environment
  // (`ENV_AUTH_KEYS`), so they are not fields: only display copy and the
  // directory setting have a runtime settings reader.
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
 * Why a value about to be saved is refused, or null. The membership URL has
 * a shape to check: a stored non-URL would switch external-directory mode on
 * with a link nobody can follow, which boot validation cannot catch because it
 * reads env.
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
 * The sign-in fields that decide who gets in. When something outside the app
 * manages this box's sign-in (`ARCTIC_SIGN_IN_MANAGED_BY`, Foxden Cloud on
 * every instance it provisions), these are read from the environment only and
 * refused here. A saved value could otherwise shadow what the manager wrote:
 * `MEMBERSHIP_ADMIN_URL` and the suite sign-out's OIDC pair are read through
 * settings at runtime. The sign-in screen's label and support address are
 * copy, not access, and stay editable.
 */
export const LOCKABLE_AUTH_KEYS: ReadonlySet<string> = new Set([
  "ALLOWED_EMAIL_DOMAINS",
  "ADMIN_EMAILS",
  "CODEFOX_AUTH_ISSUER",
  "AUTH_OIDC_ID",
  "AUTH_OIDC_SECRET",
  "AUTH_OIDC_ISSUER",
  MEMBERSHIP_ADMIN_URL_KEY,
]);

/** These consumers read env directly, including Edge middleware and the
 * module-level provider list. A database save cannot apply their settings. */
export const ENV_AUTH_KEYS: ReadonlySet<string> = new Set([
  "ALLOWED_EMAIL_DOMAINS", "ADMIN_EMAILS", "CODEFOX_AUTH_ISSUER",
  "AUTH_OIDC_ID", "AUTH_OIDC_SECRET", "AUTH_OIDC_ISSUER",
]);

/** Mail is sent with what the server environment holds (`lib/email.ts` reads
 * it directly), so a value saved here was stored and never used. */
export const ENV_MAIL_KEYS: ReadonlySet<string> = new Set(["RESEND_API_KEY", "RESEND_FROM_EMAIL"]);

/**
 * Every key the server's environment alone decides. None is a catalogue
 * field: the app lists none of them, a save is refused (`configLockIssue`),
 * and a row an older build stored is never read back as the running value
 * (`resolveConfig`).
 */
export const SERVER_ONLY_KEYS: ReadonlySet<string> = new Set([...ENV_AUTH_KEYS, ...ENV_MAIL_KEYS]);

const SET_ON_THE_SERVER = "Use foxden config edit --product recall, then foxden restart --product recall.";

/** Who manages this key, when it is locked here; null when it is editable. */
export function configLockedBy(key: string, env: Record<string, string | undefined>): string | null {
  const who = signInManagedBy(env);
  if (who && LOCKABLE_AUTH_KEYS.has(key)) return who;
  return SERVER_ONLY_KEYS.has(key) ? "the server environment (Foxden)" : null;
}

/** Why saving this key is refused because it is managed elsewhere, or null. */
export function configLockIssue(key: string, env: Record<string, string | undefined>): string | null {
  if (ENV_MAIL_KEYS.has(key)) return `Email is set on the server, not here. ${SET_ON_THE_SERVER}`;
  if (ENV_AUTH_KEYS.has(key) && !signInManagedBy(env)) {
    return `Sign-in reads the server environment. ${SET_ON_THE_SERVER}`;
  }
  const who = configLockedBy(key, env);
  return who ? `Sign-in is managed in ${who}. Change it there.` : null;
}

/**
 * Validate a 2FA setup key the same way the bot will (bot-service/src/totp.ts),
 * so a password pasted into the box, or an `otpauth://` link with parameters the
 * bot can't use (odd digit counts, a non-standard algorithm, no secret), is
 * caught here at save time rather than silently never producing a code. Accepts
 * an `otpauth://totp/...` URI or a bare base32 secret.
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
 * The notice goes back through the same chat the bot reads commands from, so
 * a line starting with "@" could be the bot's own trigger word and have it
 * obey itself. The bot guards that too (it falls back to the default); this is
 * so the admin hears about it here instead of discovering it in a call.
 */
function recordingNoticeTextIssue(value: string): string | null {
  if (value.length > RECORDING_NOTICE_MAX) {
    return `Recording notice text must be ${RECORDING_NOTICE_MAX} characters or fewer.`;
  }
  if (value.trimStart().startsWith("@")) return "Recording notice text cannot start with @.";
  return null;
}

/**
 * What the dispatch carries as `recordingNotice`, from the two settings:
 *   - off                 → "" (the bot posts nothing)
 *   - custom text         → that text
 *   - neither             → undefined, so the field is omitted and the bot
 *                           posts its own default. On by default.
 */
export function recordingNoticeFor(get: (key: string) => string | undefined): string | undefined {
  if (get("BOT_RECORDING_NOTICE") === "off") return "";
  return get(RECORDING_NOTICE_TEXT_KEY) || undefined;
}

/** Where a resolved value came from — the panel shows this, so an operator who edits .env and sees nothing change knows why. */
export type ConfigSource = "settings" | "env" | "unset";

/**
 * Resolve one value: what an admin saved wins over what the box was started
 * with, and a stored empty string means "explicitly cleared", not "unset".
 *
 * Settings-over-env is the whole point — env seeds a fresh box, and from then
 * on the people who own the install own the value. The inverse would leave them
 * unable to change anything an operator set at provision time.
 *
 * The one exception is a sign-in field locked to its manager
 * (`configLockedBy`): there the environment is the only source, so a value
 * saved before the lock arrived cannot shadow it.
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
