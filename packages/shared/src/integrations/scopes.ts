/**
 * The suite's one list of scopes, by feature. A product never types a scope URL.
 * - A feature's scopes never change: widening one forces every user of it to reconnect. A new need is a new
 * feature.
 * - Identity scopes come first, then each feature in the order asked, so an authorize URL stays byte for byte the
 * same.
 * - Read-only, except `calendarBooking` and `outreachMailbox`, each asked in a consent of its own, only of the
 * person who turns it on.
 * Dependency-free.
 */
import type { ProviderName } from "./errors.ts";

const G = "https://www.googleapis.com/auth";

export type GoogleFeature = "calendar" | "calendarBooking" | "meet" | "gmail" | "directory" | "workspaceDirectory" | "outreachMailbox";
export type MicrosoftFeature = "calendar" | "calendarBooking" | "mail" | "directory" | "profilePhoto" | "outreachMailbox";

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
  // A write scope of its own, never a widening of `calendar`: only a person who turns booking links on is asked for
  // it, and a connection without it still syncs.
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
  // A Workspace administrator consents to these on Admin's own client, or allows a service account the same list.
  // Asked alone (no `openid email`): it is not a sign-in.
  workspaceDirectory: {
    label: "Read Workspace users, groups and domains (administrator)",
    scopes: [
      `${G}/admin.directory.user.readonly`,
      `${G}/admin.directory.group.readonly`,
      `${G}/admin.directory.domain.readonly`,
    ],
    turnsOff: "Directory sync into Admin",
  },
  // A write scope of its own, never a widening of `gmail`, which is read-only: only the member connecting a mailbox
  // to outreach is asked for it.
  outreachMailbox: {
    label: "Send and read outreach mail",
    scopes: [`${G}/gmail.send`, `${G}/gmail.readonly`],
    turnsOff: "Outreach from this mailbox",
  },
};

/** Entra's short names. `offline_access` is the refresh token; `User.Read` is the mailbox address behind a guest's `#EXT#` UPN. */
export const MICROSOFT_IDENTITY_SCOPES = ["openid", "email", "offline_access", "User.Read"] as const;

export const MICROSOFT_FEATURES: Record<MicrosoftFeature, FeatureSpec> = {
  calendar: { label: "Read calendar events", scopes: ["Calendars.Read"], turnsOff: "Calendar sync and meeting detection" },
  calendarBooking: { label: "Add and cancel the meetings people book", scopes: ["Calendars.ReadWrite"], turnsOff: "Booking links" },
  mail: { label: "Read Outlook mail", scopes: ["Mail.Read"], turnsOff: "Mail sync into the CRM" },
  directory: { label: "Read basic profiles in the directory", scopes: ["User.ReadBasic.All"], turnsOff: "Profile photos from the directory" },
  // A person imports their own Microsoft photo, once, in a consent of its own. The token is used at once and never
  // stored.
  profilePhoto: { label: "Read your own profile photo", scopes: ["User.Read"], turnsOff: "Importing your Microsoft photo" },
  // The outreach mailbox (see Google's): sends as written (MIME, so its own headers are kept) and reads replies.
  outreachMailbox: { label: "Send and read outreach mail", scopes: ["Mail.Send", "Mail.Read"], turnsOff: "Outreach from this mailbox" },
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
 * Each provider is matched in its own vocabulary (Google echoes full URLs, Entra short names), so a Graph scope
 * can never satisfy a Google gate.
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
