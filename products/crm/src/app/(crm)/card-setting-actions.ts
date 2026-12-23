"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { setSetting } from "@/modules/settings/registry";

/** Each key's value as its form posts it; `setSetting` holds every rule, as it does for set_setting. */
const CARD_SETTINGS = {
  expected_commission_pct: (form: FormData) => form.get("value"),
  connected_call_seconds: (form: FormData) => form.get("value"),
  quote_numbering: (form: FormData) => {
    const prefix = String(form.get("prefix") ?? "").trim();
    return prefix ? `${String(form.get("scope") ?? "")}:${prefix}` : form.get("scope");
  },
  quote_layout: (form: FormData) =>
    JSON.stringify({ columns: form.getAll("column").map(String), sections: form.getAll("section").map(String), terms: String(form.get("terms") ?? "") }),
  outreach_credit_days: (form: FormData) => form.get("value"),
  paper_stale_days: (form: FormData) => form.get("value"),
  outbound_agent_post_formats: (form: FormData) => ["nightly", "readout", "presit"].map((f) => String(form.get(f) ?? "").trim()).join(";"),
  partner_pool_split: (form: FormData) => form.get("value"),
  prospect_ready_when: (form: FormData) => form.get("value"),
} as const;

/** Settings one card saves together, in one transaction: the form's fields by name. */
const CARD_GROUPS = {
  meeting_timings: {
    meeting_not_recorded_hours: (form: FormData) => form.get("hours"),
    rebook_overdue_days: (form: FormData) => form.get("days"),
  },
  deal_attention: {
    deal_moved_days: (form: FormData) => form.get("movedDays"),
    deal_stuck_days: (form: FormData) => form.get("stuckDays"),
    deal_warmth_bands: (form: FormData) => `${String(form.get("cold") ?? "").trim()}-${String(form.get("warm") ?? "").trim()}`,
    deal_warmth_score: (form: FormData) => ["recency", "fadeDays", "frequency", "touches"].map((f) => String(form.get(f) ?? "").trim()).join(","),
    deal_stage_age_shown_days: (form: FormData) => form.get("ageShown"),
  },
  closed_on_board: {
    closed_on_board_days: (form: FormData) => form.get("days"),
  },
  portal_lines: {
    portal_closing_soon_days: (form: FormData) => form.get("closingSoon"),
    portal_stalled_days: (form: FormData) => form.get("stalled"),
  },
  task_reminders: {
    task_reminder_minutes: (form: FormData) => form.get("minutes"),
  },
  // No channel ticked is none.
  reply_task: {
    reply_task_sources: (form: FormData) => form.getAll("choice").map(String),
    first_response_business_days: (form: FormData) => form.get("days"),
  },
} as const;
export type CardSettingKey = keyof typeof CARD_SETTINGS | keyof typeof CARD_GROUPS;

export async function saveCardSettingAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const key = String(form.get("key") ?? "");
  const writes: Array<[string, unknown]> = Object.hasOwn(CARD_SETTINGS, key)
    ? [[key, CARD_SETTINGS[key as keyof typeof CARD_SETTINGS](form)]]
    : Object.hasOwn(CARD_GROUPS, key)
      ? Object.entries(CARD_GROUPS[key as keyof typeof CARD_GROUPS]).map(([setting, value]) => [setting, value(form)])
      : [];
  if (!writes.length) return { error: "That is not a setting a card changes." };
  try {
    await db.transaction(async (tx) => {
      for (const [setting, value] of writes) await setSetting(tx, setting, value, admin.id);
    });
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidatePath("/", "layout");
  return {};
}
