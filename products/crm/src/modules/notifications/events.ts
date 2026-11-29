/**
 * The notification rules' vocabulary (`rules.ts`), pure so the bell on the
 * screen and the MCP tools share it with the service.
 */
export const NOTIFICATION_EVENTS = ["new_lead", "repeat_enquiry", "referral", "partner_lead", "missed_call", "outreach_move"] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

export const AUDIENCES = ["everyone", "owner", "admins", "nobody"] as const;
export type Audience = (typeof AUDIENCES)[number];

/** Email is reserved for the email port: the CHECK takes it, no event sends it yet. */
export const CHANNELS = ["push", "email"] as const;

/** The three events a person's own new-lead switch takes them off. */
export const LEAD_EVENTS: readonly NotificationEvent[] = ["new_lead", "repeat_enquiry", "referral"];

export interface NotificationRule {
  event: NotificationEvent;
  audience: Audience;
  channel: (typeof CHANNELS)[number];
  enabled: boolean;
  /** missed_call: how many days back a caller's attempts count, and at which attempt the task turns urgent. */
  windowDays?: number;
  escalateAt?: number;
}

export interface NotificationRuleChange {
  event: string;
  audience?: string;
  channel?: string;
  enabled?: boolean;
  windowDays?: number;
  escalateAt?: number;
}
