import type { TemplateScope } from "@/lib/db/schema";

/**
 * Templates' words (design §7.2), said once for the page's menu, the space's settings
 * and Settings, Templates. The server decides who may do each (lib/templates/mark.ts); these only offer
 * what it would allow.
 */

export interface TemplateChoice {
  to: TemplateScope | null;
  label: string;
}

/** What a page's menu offers, by what the page is now and whether its person is an admin. */
export function templateChoices(scope: TemplateScope | null, admin: boolean): TemplateChoice[] {
  const stop = { to: null, label: "Stop being a template" };
  if (scope === null) {
    return [{ to: "space", label: "Make a template for this space" }, ...(admin ? [{ to: "organisation" as const, label: "Make a template for the organisation" }] : [])];
  }
  if (scope === "space") return [...(admin ? [{ to: "organisation" as const, label: "Make it the organisation's template" }] : []), stop];
  return admin ? [{ to: "space", label: "Make it this space's template only" }, stop] : [];
}

/** What a change of mark says once it is made. */
export const MARKED: Readonly<Record<"space" | "organisation" | "none", string>> = {
  space: "It is a template for this space now: New page here offers it.",
  organisation: "It is a template for the organisation now: New page offers it in every space that takes the organisation's templates.",
  none: "It is no longer a template.",
};

/** Whom a listed template is for, as a row's quiet line says it. */
export const FOR_WHOM: Readonly<Record<TemplateScope, string>> = { space: "For this space", organisation: "For the whole organisation" };

/** A space's switch, as its managers read it and as everyone else is told it. */
export const OFFER_LABEL = "New pages here can start from the organisation's templates";
export const offerSays = (on: boolean) =>
  on ? "New pages here can start from this space's templates and the organisation's." : "New pages here start from this space's own templates only.";
