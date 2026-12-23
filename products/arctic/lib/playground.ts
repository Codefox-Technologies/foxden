/**
 * One shared install where anyone with a free Codefox account gets a private workspace. `PLAYGROUND_MODE` is
 * the only switch; anything but `on` or blank, or `on` without every setting, refuses to boot, so a box is
 * never half a playground. A person administers their own workspace and nothing beyond it
 * (`installWideRefusal`). Only env and no dependencies: the proxy reads this.
 */

type Env = Record<string, string | undefined>;

export const PLAYGROUND_MODE_KEY = "PLAYGROUND_MODE";
const PLAYGROUND_RETENTION_DAYS_KEY = "PLAYGROUND_RETENTION_DAYS";
const PLAYGROUND_MAX_MEETING_MINUTES_KEY = "PLAYGROUND_MAX_MEETING_MINUTES";
const PLAYGROUND_AI_DAILY_LIMIT_KEY = "PLAYGROUND_AI_DAILY_LIMIT";

/** A decision, not a setting. */
export const PLAYGROUND_BOTS_PER_PERSON = 1;

/**
 * Must match the bot-service's own cap (bot-service/src/config.ts `maxMeetingSec`): a playground cap above it
 * is never reached.
 */
const BOT_CAP_MINUTES = 4 * 60;

export interface PlaygroundSettings {
  retentionDays: number;
  maxMeetingMinutes: number;
  aiDailyLimit: number;
}

export function playgroundOn(env: Env = process.env): boolean {
  return env[PLAYGROUND_MODE_KEY]?.trim().toLowerCase() === "on";
}

/** A string is the sentence that says why not. */
function wholeNumber(env: Env, key: string, min: number, max: number): number | string {
  const raw = env[key]?.trim() ?? "";
  if (!raw) return `${key} is required when ${PLAYGROUND_MODE_KEY}=on.`;
  if (!/^\d+$/.test(raw)) return `${key} is \`${raw}\`; it must be a whole number.`;
  const n = Number(raw);
  if (n < min || n > max) return `${key} is ${n}; it must be between ${min} and ${max}.`;
  return n;
}

/**
 * Empty when `PLAYGROUND_MODE` is unset; otherwise any reason refuses the boot. It also refuses settings that
 * would reopen what the playground closes: another way to sign in, invite-only admission, a second master for
 * people, and the org calendar, which reads every member's mailbox.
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

/** Null when this box is not a playground, or is a broken one. */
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

/** For a gate that must hold: it throws rather than guess a number. */
export function requirePlaygroundSettings(env: Env = process.env): PlaygroundSettings {
  const settings = playgroundSettings(env);
  if (!settings) throw new Error(`playground: ${playgroundIssues(env).join(" ") || "settings unavailable"}`);
  return settings;
}

/**
 * `pg_<uuid>`. Anything else is refused at sign-in, so an assertion can never file a person into a domain org
 * or another product's tenant.
 */
const WORKSPACE_ID = /^pg_[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
/** `pg_guest_<32 hex>`. Limits are keyed on this id, so they are the guest's own. */
const GUEST_WORKSPACE_ID = /^pg_guest_[0-9a-f]{32}$/;

export function isPlaygroundWorkspaceId(orgId: string | null | undefined): orgId is string {
  return typeof orgId === "string" && (WORKSPACE_ID.test(orgId) || GUEST_WORKSPACE_ID.test(orgId));
}

/** Under `.invalid`, so never a mailbox. */
export function isGuestAddress(email: string | null | undefined): boolean {
  return typeof email === "string" && email.trim().toLowerCase().endsWith("@guest.playground.invalid");
}

/** A guest has no address, and the playground is not a mail relay. */
export const PLAYGROUND_GUEST_EMAIL_REFUSAL =
  "Guests have no email address, so nothing can be emailed here. Sign in with Google to email meeting notes.";

/**
 * The column is unique and usually an email domain, which two gmail.com people must not share. `.invalid` can
 * never be a real one.
 */
export function personalWorkspaceDomain(orgId: string): string {
  return `${orgId.toLowerCase()}.playground.invalid`;
}

export const PLAYGROUND_INVITE_REFUSAL =
  "Playground workspaces are personal: you cannot invite other people into yours. Each person signs in with their own Codefox account and gets a workspace of their own.";

export const PLAYGROUND_INSTALL_REFUSAL =
  "This is the shared Foxden playground: its install settings, updates, notetaker fleet and notetaker accounts belong to its operators, not to any one workspace.";

/**
 * Thrown by the library function every surface passes through, so one that forgets its own check still cannot
 * reopen the door. Branding is fixed because the bot's name and tile are what others on a call see, and a
 * stranger could pose as somebody else. Public links are off because anyone with the URL could read a
 * recording from our domain.
 */
export class PlaygroundClosedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlaygroundClosedError";
  }
}

export const PLAYGROUND_NOTETAKER_REFUSAL =
  "On the playground the notetaker's name and picture, and the workspace's name, logo and byline, are fixed: the notetaker always joins as the default one, so it cannot be mistaken for somebody else.";

export const PLAYGROUND_PUBLIC_LINK_REFUSAL =
  "Public links are turned off on the playground: a meeting here is yours alone, or shared with people by email, never with anyone who holds a URL.";

/**
 * `ARCTIC_PUBLIC_LINKS=off` refuses new share links and booking pages; those that exist keep working. Not
 * `PLAYGROUND_MODE`, which also gives each person a workspace.
 */
export const PUBLIC_LINKS_OFF_REFUSAL = "Public links are turned off on this demo.";

export function publicLinksOff(env: Env = process.env): boolean {
  return env.ARCTIC_PUBLIC_LINKS?.trim().toLowerCase() === "off";
}

export function playgroundNotice(settings: Pick<PlaygroundSettings, "retentionDays">): string {
  const days = settings.retentionDays;
  return `Your own sandbox, filled with sample data. It clears after ${days} ${days === 1 ? "day" : "days"}.`;
}

export function playgroundNotetakerLimit(settings: Pick<PlaygroundSettings, "maxMeetingMinutes">): string {
  const minutes = settings.maxMeetingMinutes;
  return `Notetakers leave a call after ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}
