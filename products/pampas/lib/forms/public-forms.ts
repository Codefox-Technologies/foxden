import type { Actor } from "@/lib/audit/write";

/**
 * `PAMPAS_PUBLIC_FORMS=off` stops people and keys from putting a form in front of strangers (publish, reopen),
 * for an install open to the public that must not grow new anonymous surfaces (the public demo suite). Forms
 * already published keep serving. Read raw so a unit test needs no configured instance.
 */
export const PUBLIC_FORMS_OFF_MESSAGE = "Publishing forms is turned off on this server.";

export class PublicFormsOff extends Error {
  constructor() {
    super(PUBLIC_FORMS_OFF_MESSAGE);
  }
}

export function publicFormsOff(source: Record<string, string | undefined> = process.env): boolean {
  return source.PAMPAS_PUBLIC_FORMS?.trim().toLowerCase() === "off";
}

/** Throws when the switch is off. The system actor (the operator's own provisioning of seeded forms) is exempt. */
export function assertPublicFormsAllowed(actor: Actor, source?: Record<string, string | undefined>): void {
  if (actor.type !== "system" && publicFormsOff(source)) throw new PublicFormsOff();
}
