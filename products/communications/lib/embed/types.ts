import type { CopyKey, LauncherCopyKey } from "./copy";

export type EmailField = "optional" | "required" | "hidden";
export type LauncherPosition = "right" | "left";

// The row, with defaults applied when no row exists. null title/accent inherit.
export type EmbedSettings = {
  inboxId: string;
  revision: number;
  allowedOrigins: string[];
  title: string | null;
  greeting: string;
  introHeading: string;
  introBody: string;
  startLabel: string;
  waitingLine: string;
  resolvedLine: string;
  workingLine: string;
  emailField: EmailField;
  accent: string | null;
  launcherPosition: LauncherPosition;
  markImage: string | null;
  copy: Record<string, string>; // overrides only, by copy key
};

// What the launcher on the customer's page needs: nothing more, so the status frame stays small. Its copy is the six
// strings embed.js renders itself (the launcher's names, the badge's, the retry line), resolved like the rest.
export type LauncherCopy = Record<LauncherCopyKey, string>;
export type LauncherAppearance = { title: string; accent: string; ink: string; position: LauncherPosition; copy: LauncherCopy };

// What the chat frame and the hosted page render from.
export type EmbedAppearance = LauncherAppearance & {
  greeting: string;
  introHeading: string;
  introBody: string;
  startLabel: string;
  waitingLine: string;
  resolvedLine: string;
  workingLine: string;
  emailField: EmailField;
  markImage: string | null;
  copy: Record<CopyKey, string>; // resolved: every key, override or default
};

export type EmbedSettingsInput = { inboxId: string; expectedRevision: number } & Partial<
  Pick<EmbedSettings, "allowedOrigins" | "title" | "greeting" | "introHeading" | "introBody" | "startLabel" | "waitingLine" | "resolvedLine" | "workingLine" | "emailField" | "accent" | "launcherPosition" | "markImage" | "copy">
>;

export type EmbedSettingsView = EmbedSettings & {
  appearance: EmbedAppearance;
  // What an inbox with no accent or mark of its own wears: the company's brand from Codefox Admin. Both null running alone.
  companyBrand: { accent: string | null; markImage: string | null };
  instanceOrigin: string;
  snippet: string;
  previewPath: string;
  contrastRatio: number;
  originsMax: number;
  embeddable: boolean;
};
