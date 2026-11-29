/**
 * The Foxden playground: one shared Arctic install where anyone with a free
 * Codefox Cloud account signs in and gets a private workspace of their own.
 *
 * `PLAYGROUND_MODE` is the one switch. Unset (or blank, the suite's rule for a
 * blank `.env` line) is today's Arctic, untouched: every reader below answers
 * "off" and nothing else changes. `on` turns on all of it:
 *
 *  - Sign-in is only "Continue with Codefox" (`signInPolicy` in
 *    lib/deployment.ts darks Google, OIDC and password), and each person is
 *    filed in their own organization, keyed by the assertion's `orgId`
 *    (`upsertPersonalWorkspaceUser` in lib/tenancy.ts, from lib/admission.ts).
 *  - A person administers their own workspace and nothing beyond it: the
 *    install's configuration, updates, fleet and the notetaker's accounts are
 *    refused to anyone not in `ADMIN_EMAILS` (`installWideRefusal`), and
 *    invitations are refused outright (`PLAYGROUND_INVITE_REFUSAL`).
 *  - One live notetaker per person, each leaving after
 *    `PLAYGROUND_MAX_MEETING_MINUTES` (lib/playground-limits.ts, lib/bot.ts).
 *  - A daily AI allowance per person (lib/playground-limits.ts).
 *  - Meetings older than `PLAYGROUND_RETENTION_DAYS` are deleted
 *    (lib/playground-retention.ts).
 *
 * Any other value of `PLAYGROUND_MODE`, or `on` without every knob, refuses
 * boot (`playgroundIssues`, thrown by `validateConfigOrWarn`): there are no
 * defaults, so a box is never a playground by accident or a half one.
 *
 * Env-only and dependency-free, like lib/deployment.ts: middleware reads it on
 * the Edge runtime.
 */

type Env = Record<string, string | undefined>;

export const PLAYGROUND_MODE_KEY = "PLAYGROUND_MODE";
export const PLAYGROUND_RETENTION_DAYS_KEY = "PLAYGROUND_RETENTION_DAYS";
export const PLAYGROUND_MAX_MEETING_MINUTES_KEY = "PLAYGROUND_MAX_MEETING_MINUTES";
export const PLAYGROUND_AI_DAILY_LIMIT_KEY = "PLAYGROUND_AI_DAILY_LIMIT";

/** Live notetakers one person may have at once. Fixed by ruling, not a knob. */
export const PLAYGROUND_BOTS_PER_PERSON = 1;

/**
 * The bot-service's own hard cap on one call (bot-service/src/config.ts
 * `maxMeetingSec`, mirrored as `BOT_MAX_MEETING_SEC` in lib/db.ts). A
 * playground cap above it could never be reached.
 */
const BOT_CAP_MINUTES = 4 * 60;

export interface PlaygroundSettings {
  retentionDays: number;
  maxMeetingMinutes: number;
  aiDailyLimit: number;
}

/** True only for `PLAYGROUND_MODE=on` (any case, trimmed). */
export function playgroundOn(env: Env = process.env): boolean {
  return env[PLAYGROUND_MODE_KEY]?.trim().toLowerCase() === "on";
}

/** A positive whole number in [min, max], or a sentence saying why not. */
function wholeNumber(env: Env, key: string, min: number, max: number): number | string {
  const raw = env[key]?.trim() ?? "";
  if (!raw) return `${key} is required when ${PLAYGROUND_MODE_KEY}=on.`;
  if (!/^\d+$/.test(raw)) return `${key} is \`${raw}\`; it must be a whole number.`;
  const n = Number(raw);
  if (n < min || n > max) return `${key} is ${n}; it must be between ${min} and ${max}.`;
  return n;
}

/**
 * Every reason this environment cannot run as a playground, worded for the
 * boot log. Empty when `PLAYGROUND_MODE` is unset or blank, so a box that never
 * set it is untouched; non-empty refuses boot.
 *
 * Beyond the three knobs, it refuses settings that would reopen what the
 * playground closes, rather than quietly overriding them: a second way in
 * (password, kept direct providers, the shared Auth.js factory, which does
 * not apply the personal-workspace admission), invite-only admission (the
 * playground admits whoever Cloud vouches for), a second master for people,
 * and the Microsoft org calendar (which reads every member's mailbox through
 * one tenant's consent).
 */
export function playgroundIssues(env: Env = process.env): string[] {
  const raw = env[PLAYGROUND_MODE_KEY]?.trim() ?? "";
  if (raw === "") return [];
  if (raw.toLowerCase() !== "on") {
    return [`${PLAYGROUND_MODE_KEY} is \`${env[PLAYGROUND_MODE_KEY]}\`; the only value is \`on\` (unset it for a normal install).`];
  }
  const issues: string[] = [];
  for (const [key, min, max] of [
    [PLAYGROUND_RETENTION_DAYS_KEY, 1, 3650],
    [PLAYGROUND_MAX_MEETING_MINUTES_KEY, 1, BOT_CAP_MINUTES],
    [PLAYGROUND_AI_DAILY_LIMIT_KEY, 0, 100_000],
  ] as const) {
    const value = wholeNumber(env, key, min, max);
    if (typeof value === "string") issues.push(value);
  }
  if (!env.CODEFOX_AUTH_ISSUER?.trim()) {
    issues.push("CODEFOX_AUTH_ISSUER is required: the playground's only way in is Continue with Codefox.");
  }
  if (!env.DATABASE_URL?.trim()) {
    issues.push("DATABASE_URL is required: personal workspaces, the AI allowance and the retention sweep live in Postgres.");
  }
  if (env.ARCTIC_PASSWORD_SIGNIN?.trim().toLowerCase() === "on") {
    issues.push("ARCTIC_PASSWORD_SIGNIN is `on`, but the playground signs in through Codefox only. Unset it.");
  }
  if (env.AUTH_LEGACY_PROVIDERS?.trim().toLowerCase() === "keep") {
    issues.push("AUTH_LEGACY_PROVIDERS is `keep`, but the playground signs in through Codefox only. Unset it.");
  }
  if (env.RECALL_AUTH_IMPL === "shared") {
    issues.push("RECALL_AUTH_IMPL is `shared`, which skips the personal-workspace admission. Unset it.");
  }
  const admission = env.ARCTIC_ADMISSION?.trim().toLowerCase() ?? "";
  if (admission !== "" && admission !== "open") {
    issues.push("ARCTIC_ADMISSION must be unset: the playground admits anyone Codefox Cloud vouches for, each into their own workspace.");
  }
  const people = env.PEOPLE_MANAGED_BY?.trim() ?? "";
  if (people !== "" && people !== "arctic") {
    issues.push("PEOPLE_MANAGED_BY must be unset: every playground workspace is its one person's own.");
  }
  if (env.MEMBERSHIP_ADMIN_URL?.trim()) {
    issues.push("MEMBERSHIP_ADMIN_URL must be unset: every playground workspace is its one person's own.");
  }
  if (env.AUTH_MICROSOFT_ORG_CALENDAR?.trim().toLowerCase() === "on") {
    issues.push("AUTH_MICROSOFT_ORG_CALENDAR must be off: the org calendar reads every member's mailbox through one tenant's consent.");
  }
  return issues;
}

/** The knobs, or null when this box is not a playground (or is a broken one, which boot has refused). */
export function playgroundSettings(env: Env = process.env): PlaygroundSettings | null {
  if (!playgroundOn(env)) return null;
  const retentionDays = wholeNumber(env, PLAYGROUND_RETENTION_DAYS_KEY, 1, 3650);
  const maxMeetingMinutes = wholeNumber(env, PLAYGROUND_MAX_MEETING_MINUTES_KEY, 1, BOT_CAP_MINUTES);
  const aiDailyLimit = wholeNumber(env, PLAYGROUND_AI_DAILY_LIMIT_KEY, 0, 100_000);
  if (typeof retentionDays !== "number" || typeof maxMeetingMinutes !== "number" || typeof aiDailyLimit !== "number") {
    return null;
  }
  return { retentionDays, maxMeetingMinutes, aiDailyLimit };
}

/**
 * The knobs, for a gate that must hold: a playground whose knobs do not parse
 * never booted, so reaching here without them is a broken process, and the
 * gate refuses rather than guessing a number.
 */
export function requirePlaygroundSettings(env: Env = process.env): PlaygroundSettings {
  const settings = playgroundSettings(env);
  if (!settings) throw new Error(`playground: ${playgroundIssues(env).join(" ") || "settings unavailable"}`);
  return settings;
}

/**
 * A personal workspace id as Cloud's playground issuer mints it: `pg_<uuid>`.
 * Anything else is refused at sign-in, so an assertion can never file a
 * person into a domain org (`org_gmail_com`) or another product's tenant.
 */
const WORKSPACE_ID = /^pg_[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
/** A guest's (Cloud's "Try without an account"): `pg_guest_<32 hex>`. Its caps are keyed on this id, so they are the guest's own. */
const GUEST_WORKSPACE_ID = /^pg_guest_[0-9a-f]{32}$/;

export function isPlaygroundWorkspaceId(orgId: string | null | undefined): orgId is string {
  return typeof orgId === "string" && (WORKSPACE_ID.test(orgId) || GUEST_WORKSPACE_ID.test(orgId));
}

/** A guest's workspace: a person with no email address, who can neither send nor be sent email. */
export function isGuestWorkspaceId(orgId: string | null | undefined): boolean {
  return typeof orgId === "string" && GUEST_WORKSPACE_ID.test(orgId);
}

/** The address Cloud files a guest under (under `.invalid`, RFC 2606): never a mailbox. */
export function isGuestAddress(email: string | null | undefined): boolean {
  return typeof email === "string" && email.trim().toLowerCase().endsWith("@guest.playground.invalid");
}

/** Said when a guest reaches for email: they have no address, and the playground is not a mail relay. */
export const PLAYGROUND_GUEST_EMAIL_REFUSAL =
  "Guests have no email address, so nothing can be emailed here. Sign in with Google to email meeting notes.";

/**
 * The `organizations.domain` a personal workspace is filed under. The column
 * is unique and, everywhere else, an email domain; two gmail.com people must
 * not share one, so a workspace gets a domain of its own under `.invalid`
 * (RFC 2606), which no address and no mapping can ever name.
 */
export function personalWorkspaceDomain(orgId: string): string {
  return `${orgId.toLowerCase()}.playground.invalid`;
}

/** Said whenever somebody asks a playground workspace to take a second person. */
export const PLAYGROUND_INVITE_REFUSAL =
  "Playground workspaces are personal: you cannot invite other people into yours. Each person signs in with their own Codefox account and gets a workspace of their own.";

/** Said to a playground workspace admin who reaches for the install's own controls. */
export const PLAYGROUND_INSTALL_REFUSAL =
  "This is the shared Foxden playground: its install settings, updates, notetaker fleet and notetaker accounts belong to its operators, not to any one workspace.";

/**
 * The doors that stay shut on the playground, whoever asks and however (the
 * page, the API, an MCP tool). Each has one refusal sentence, and the library
 * function every surface passes through throws `PlaygroundClosedError`, so a
 * surface somebody forgets to guard still cannot reopen it.
 *
 *  - The notetaker's identity and the workspace's branding (name, picture,
 *    logo, byline) are fixed: the bot's name and tile are what the other
 *    people on a call see, and a stranger could otherwise dress it up as
 *    somebody else.
 *  - In-meeting reminders are off: they make the bot post a stranger's text
 *    into a call it was sent to.
 *  - Public share links are off: anyone with the URL could read a recording
 *    and transcript without signing in, from our domain.
 */
export class PlaygroundClosedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlaygroundClosedError";
  }
}

export const PLAYGROUND_NOTETAKER_REFUSAL =
  "On the playground the notetaker's name and picture, and the workspace's name, logo and byline, are fixed: the notetaker always joins as the default one, so it cannot be mistaken for somebody else.";

export const PLAYGROUND_REMINDER_REFUSAL =
  "Meeting reminders are turned off on the playground: the notetaker does not post anything into a call except its own greeting and notice.";

export const PLAYGROUND_PUBLIC_LINK_REFUSAL =
  "Public links are turned off on the playground: a meeting here is yours alone, or shared with people by email, never with anyone who holds a URL.";

/**
 * `ARCTIC_PUBLIC_LINKS=off` closes the same door on an install that is not a playground but is open to
 * strangers (the public demo suite): creating a meeting share link or a public booking page is refused,
 * and links that already exist keep working. It is not `PLAYGROUND_MODE`, which also switches on
 * per-person workspaces.
 */
export const PUBLIC_LINKS_OFF_REFUSAL = "Public links are turned off on this demo.";

export function publicLinksOff(env: Env = process.env): boolean {
  return env.ARCTIC_PUBLIC_LINKS?.trim().toLowerCase() === "off";
}

/** The shell's note, its one friendly line: what this place is and how long anything here lasts. */
export function playgroundNotice(settings: Pick<PlaygroundSettings, "retentionDays">): string {
  const days = settings.retentionDays;
  return `Your own sandbox, filled with sample data. It clears after ${days} ${days === 1 ? "day" : "days"}.`;
}

/** The note's second line: how long a notetaker stays in a call. */
export function playgroundNotetakerLimit(settings: Pick<PlaygroundSettings, "maxMeetingMinutes">): string {
  const minutes = settings.maxMeetingMinutes;
  return `Notetakers leave a call after ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}
