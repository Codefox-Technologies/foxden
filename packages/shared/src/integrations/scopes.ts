/**
 * The suite's one list of what it asks Google and Microsoft for, by feature.
 *
 * A product names the features it is turning on and gets the scopes back; it
 * never types a scope URL. That is what lets a consent screen ask once, and
 * lets a product add a feature later (the Meet transcript path, the directory
 * photos) without anyone widening a list by hand in the wrong product.
 *
 * Rules this file keeps:
 *
 * - **A feature's scopes never change.** An existing connection carries the
 *   scopes it consented to; widening a feature forces every user of it to
 *   reconnect. A new need is a new feature.
 * - **Order is the caller's.** `scopesFor` returns the identity scopes first,
 *   then each feature in the order asked, deduplicated, so the authorize URL a
 *   product built before this file is byte for byte the one it builds now.
 * - **Read-only, except where a feature says otherwise.** One does:
 *   `calendarBooking` writes events, and is asked only by a person who turns
 *   booking links on, in a consent of its own.
 *
 * `describeFeature` is what the Setup page and the docs print: what the feature
 * is for and what is off while the provider is unset.
 *
 * Dependency-free.
 */
import type { ProviderName } from "./errors.ts";

const G = "https://www.googleapis.com/auth";

export type GoogleFeature = "calendar" | "calendarBooking" | "meet" | "gmail" | "directory" | "workspaceDirectory" | "driveImport";
export type MicrosoftFeature = "calendar" | "calendarBooking" | "mail" | "directory" | "profilePhoto";

export interface FeatureSpec {
  /** One line for a person: what turning this on lets the product do. */
  label: string;
  scopes: readonly string[];
  /** What stays off, in the Setup page's words, while this is not connected. */
  turnsOff: string;
}

/** `openid email` is what every connect flow asks first: the account's own address is how the connection is labelled. */
export const GOOGLE_IDENTITY_SCOPES = ["openid", "email"] as const;
/** `profile` puts `name` in the id_token. Sign-in asks for it; a connect flow does not. */
export const GOOGLE_SIGN_IN_SCOPES = ["openid", "email", "profile"] as const;

export const GOOGLE_FEATURES: Record<GoogleFeature, FeatureSpec> = {
  calendar: {
    label: "Read calendar events",
    scopes: [`${G}/calendar.events.readonly`],
    turnsOff: "Calendar sync and meeting detection",
  },
  // The suite's one write scope. A feature of its own, never a widening of `calendar`: only a person who
  // turns booking links on is asked for it, and a connection without it still syncs.
  calendarBooking: {
    label: "Add and cancel the meetings people book",
    scopes: [`${G}/calendar.events`],
    turnsOff: "Booking links",
  },
  meet: {
    label: "Read Google Meet conferences and transcripts",
    scopes: [`${G}/meetings.space.readonly`],
    turnsOff: "Transcripts without a bot",
  },
  gmail: {
    label: "Read Gmail",
    scopes: [`${G}/gmail.readonly`],
    turnsOff: "Mail sync into the CRM",
  },
  directory: {
    label: "Read the Workspace directory and contacts",
    scopes: [`${G}/directory.readonly`, `${G}/contacts.readonly`],
    turnsOff: "Profile photos from the directory",
  },
  // Admin's directory sync: a Workspace administrator consents to these on Admin's own client, and a service
  // account is allowed the same list by domain-wide delegation. Asked alone (no `openid email`): it is not a sign-in.
  workspaceDirectory: {
    label: "Read Workspace users, groups and domains (administrator)",
    scopes: [
      `${G}/admin.directory.user.readonly`,
      `${G}/admin.directory.group.readonly`,
      `${G}/admin.directory.domain.readonly`,
    ],
    turnsOff: "Directory sync into Admin",
  },
  // Arctic's recording import: read-only, asked in a consent of its own by a person who imports from Drive. The
  // whole Drive scope because the files are ones the person pastes a link to, which no narrower scope can open.
  driveImport: {
    label: "Read the Google Drive files you import",
    scopes: [`${G}/drive.readonly`],
    turnsOff: "Importing recordings from Google Drive",
  },
};

/** Entra's short names. `offline_access` is the refresh token; `User.Read` is the mailbox address behind a guest's `#EXT#` UPN. */
export const MICROSOFT_IDENTITY_SCOPES = ["openid", "email", "offline_access", "User.Read"] as const;

export const MICROSOFT_FEATURES: Record<MicrosoftFeature, FeatureSpec> = {
  calendar: { label: "Read calendar events", scopes: ["Calendars.Read"], turnsOff: "Calendar sync and meeting detection" },
  calendarBooking: { label: "Add and cancel the meetings people book", scopes: ["Calendars.ReadWrite"], turnsOff: "Booking links" },
  mail: { label: "Read Outlook mail", scopes: ["Mail.Read"], turnsOff: "Mail sync into the CRM" },
  directory: { label: "Read basic profiles in the directory", scopes: ["User.ReadBasic.All"], turnsOff: "Profile photos from the directory" },
  // Admin's profile page: a person imports their own Microsoft photo, once, in a consent of its own. The token is
  // used at once and never stored.
  profilePhoto: { label: "Read your own profile photo", scopes: ["User.Read"], turnsOff: "Importing your Microsoft photo" },
};

function union(base: readonly string[], features: ReadonlyArray<FeatureSpec>): string[] {
  const out: string[] = [];
  for (const scope of [...base, ...features.flatMap((f) => f.scopes)]) if (!out.includes(scope)) out.push(scope);
  return out;
}

/** The scopes for a Google connect flow: identity, then the features in the order given. */
export function googleScopesFor(features: readonly GoogleFeature[]): string[] {
  return union(
    GOOGLE_IDENTITY_SCOPES,
    features.map((f) => GOOGLE_FEATURES[f]),
  );
}

/** The scopes for a Microsoft connect flow. */
export function microsoftScopesFor(features: readonly MicrosoftFeature[]): string[] {
  return union(
    MICROSOFT_IDENTITY_SCOPES,
    features.map((f) => MICROSOFT_FEATURES[f]),
  );
}

/**
 * Which features a granted-scope list covers. Google echoes full URLs and Entra
 * short names, so each provider is matched in its own vocabulary: a Graph scope
 * can never satisfy a Google gate, which is the property the old
 * `grantedScopes.includes(DIRECTORY_SCOPE)` checks leaned on.
 */
export function grantedFeatures(provider: "google", granted: readonly string[]): GoogleFeature[];
export function grantedFeatures(provider: "microsoft", granted: readonly string[]): MicrosoftFeature[];
export function grantedFeatures(provider: ProviderName, granted: readonly string[]): string[] {
  const table: Record<string, FeatureSpec> = provider === "google" ? GOOGLE_FEATURES : MICROSOFT_FEATURES;
  const have = new Set(granted.map((s) => (provider === "microsoft" ? s.toLowerCase() : s)));
  return Object.entries(table)
    .filter(([, spec]) => spec.scopes.every((s) => have.has(provider === "microsoft" ? s.toLowerCase() : s)))
    .map(([name]) => name);
}

/** The scopes of one feature, for a gate that asks "was this granted". */
export function featureScopes(provider: "google", feature: GoogleFeature): readonly string[];
export function featureScopes(provider: "microsoft", feature: MicrosoftFeature): readonly string[];
export function featureScopes(provider: ProviderName, feature: string): readonly string[] {
  const table: Record<string, FeatureSpec> = provider === "google" ? GOOGLE_FEATURES : MICROSOFT_FEATURES;
  const spec = table[feature];
  if (!spec) throw new Error(`unknown ${provider} feature: ${feature}`);
  return spec.scopes;
}

export function describeFeature(provider: ProviderName, feature: string): FeatureSpec | null {
  const table: Record<string, FeatureSpec> = provider === "google" ? GOOGLE_FEATURES : MICROSOFT_FEATURES;
  return table[feature] ?? null;
}
