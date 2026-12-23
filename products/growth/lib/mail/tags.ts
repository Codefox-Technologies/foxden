/**
 * The tags every message Growth sends carries. Resend echoes them back in each delivery report, and one Resend
 * account may carry several apps' mail, so a report is Growth's only when it carries `app=growth`. Resend allows
 * ASCII letters, digits, `_` and `-` in a name or a value.
 * - `app`, `email_type`
 * - `test_send_id`, `form_signup_id`, `guide_request_id`, `referral_invite_id`
 * - `campaign_id` and `contact_id`: a campaign's message
 * A Results mail carries its type alone: its mail and period are its retry key's.
 */

export const APP_TAG = { name: "app", value: "growth" } as const;

// `post_by_hand` goes to the person who posts the line.
export type GrowthEmailType = "sender_test" | "template_test" | "campaign" | "form_confirm" | "guide_delivery" | "referral_invite" | "post_by_hand" | "task_due" | "results_report" | "results_preview";

export function growthTags(type: GrowthEmailType, ids: Partial<Record<"test_send_id" | "campaign_id" | "contact_id" | "form_signup_id" | "guide_request_id" | "referral_invite_id" | "post_id" | "task_id", string>> = {}): { name: string; value: string }[] {
  return [
    { ...APP_TAG },
    { name: "email_type", value: type },
    ...Object.entries(ids)
      .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "")
      .map(([name, value]) => ({ name, value })),
  ];
}

export const isGrowthMail = (tags: Record<string, string>): boolean => tags[APP_TAG.name] === APP_TAG.value;
