import type { ActivityActorKind } from "@codefox/shared/contracts/activity.ts";

/** A key never changes once written, because old rows carry it; the words may. Codefox Admin receives the key. */
export const ACTIVITY_ACTIONS = {
  "member.role_changed": "Changed a person's level",
  "member.deactivated": "Switched a person's account off",
  "member.reactivated": "Switched a person's account back on",
  "booking_link.handed_over": "Passed a person's booking links to a colleague",
  "member.reset_link_created": "Made a password reset link",
  "invite.created": "Invited someone",
  "invite.revoked": "Withdrew an invitation",
  "company.renamed": "Renamed the company",
  "company.default_sharing_changed": "Changed who new meetings are shared with",
  "brand.changed": "Changed the logo or colours",
  "notetaker.changed": "Changed the notetaker's name or picture",
  "glossary.changed": "Changed the glossary",
  "glossary.suggestion_reviewed": "Reviewed a glossary suggestion",
  "server.settings_changed": "Changed the server's settings",
  "update.applied": "Started an update",
  "update.auto_changed": "Turned automatic updates on or off",
  "meeting.deleted": "Deleted a meeting",
  "meeting.link_stopped": "Stopped a meeting's public link from Admin",
  "meeting.imported": "Imported a recording",
  "meeting.tab_started": "Started transcribing a meeting tab",
} as const;

export type ActivityAction = keyof typeof ACTIVITY_ACTIONS;

export interface ActivityView {
  id: string;
  at: string;
  action: string;
  /** The key itself for an action this build does not know. */
  label: string;
  actor: { kind: ActivityActorKind; name: string | null; email: string | null };
  subject: { type: string | null; id: string | null };
}

/** By name, else address; Arctic itself when nobody signed in did it (a sweep, an API key). */
export function activityActor(actor: ActivityView["actor"]): { name: string; kind: "person" | "agent" | "machine" } {
  if (actor.kind === "system" || actor.kind === "key") return { name: "Arctic", kind: "machine" };
  return { name: actor.name || actor.email || "Someone no longer here", kind: actor.kind === "agent" ? "agent" : "person" };
}
