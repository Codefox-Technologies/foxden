import type { ActivityActorKind } from "@codefox/shared/contracts/activity.ts";

/**
 * What Arctic's activity log records, as the key a row carries (and Codefox Admin receives) and the words the
 * managers read on Settings, Activity log. A key is `<subject>.<what happened>`, as every product's is, and never
 * changes once written: an old row keeps meaning what it meant. Words may change. Client-safe: the page reads it.
 */
export const ACTIVITY_ACTIONS = {
  "member.role_changed": "Changed a person's level",
  "member.deactivated": "Switched a person's account off",
  "member.reactivated": "Switched a person's account back on",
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
  "meeting.imported": "Imported a recording",
} as const;

export type ActivityAction = keyof typeof ACTIVITY_ACTIONS;

/** One entry as Settings, Activity log draws it (`GET /api/settings/activity`). */
export interface ActivityView {
  id: string;
  at: string;
  action: string;
  /** What happened, in words (`ACTIVITY_ACTIONS`); the key itself for one this build does not know. */
  label: string;
  actor: { kind: ActivityActorKind; name: string | null; email: string | null };
  subject: { type: string | null; id: string | null };
}
