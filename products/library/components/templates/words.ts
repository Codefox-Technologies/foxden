import type { TemplateScope } from "@/lib/db/schema";

/** The server decides who may do each (lib/templates/mark.ts); these only offer what it would allow. */

export interface TemplateChoice {
  to: TemplateScope | null;
  label: string;
}

export function templateChoices(scope: TemplateScope | null, admin: boolean): TemplateChoice[] {
  const stop = { to: null, label: "Stop being a template" };
  if (scope === null) {
    return [{ to: "space", label: "Make a template for this space" }, ...(admin ? [{ to: "organisation" as const, label: "Make a template for the organisation" }] : [])];
  }
  if (scope === "space") return [...(admin ? [{ to: "organisation" as const, label: "Make it the organisation's template" }] : []), stop];
  return admin ? [{ to: "space", label: "Make it this space's template only" }, stop] : [];
}

export const MARKED: Readonly<Record<"space" | "organisation" | "none", string>> = {
  space: "It is a template for this space now: New page here offers it.",
  organisation: "It is a template for the organisation now: New page offers it in every space.",
  none: "It is no longer a template.",
};
