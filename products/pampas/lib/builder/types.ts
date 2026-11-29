import type { FormDefinition, Issue, Theme } from "@codefoxai/pampas-core";

export type Selection =
  | { kind: "form" }
  | { kind: "page"; pageId: string }
  | { kind: "field"; fieldId: string }
  | { kind: "screen"; screen: "welcome" | "thankYou" }
  | { kind: "theme" };

export type Command = {
  label: string;
  apply(def: FormDefinition): FormDefinition;
};

export type IssuesByPath = Record<string, Issue[]>;

export type CssReportEntry = { at: string; reason: string };

export type ThemePresetOption = {
  id: string;
  name: string;
  theme: Partial<Theme>;
};
