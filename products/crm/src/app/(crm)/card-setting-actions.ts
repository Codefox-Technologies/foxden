"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { setSetting } from "@/modules/settings/registry";
import { REPORT_TABS } from "@/modules/settings/report-tabs";

/**
 * The numbers a card states about itself, changed from the card (Anselm:
 * the expected rate, the coverage bands and the 30-second rule are configuration).
 * Each key's value as its form posts it; `setSetting` holds every rule, as it
 * does for set_setting, so the pencil and the agent cannot disagree.
 */
const CARD_SETTINGS = {
  expected_commission_pct: (form: FormData) => form.get("value"),
  coverage_bands: (form: FormData) => `${String(form.get("atRisk") ?? "").trim()}-${String(form.get("onTrack") ?? "").trim()}`,
  connected_call_seconds: (form: FormData) => form.get("value"),
  // A quote's number (DEAL-04): per opportunity or across all, and its prefix.
  quote_numbering: (form: FormData) => {
    const prefix = String(form.get("prefix") ?? "").trim();
    return prefix ? `${String(form.get("scope") ?? "")}:${prefix}` : form.get("scope");
  },
  // A quote's layout (DEAL-08, Day 8): the columns ticked, the sections ticked in the order listed, and the terms.
  quote_layout: (form: FormData) =>
    JSON.stringify({ columns: form.getAll("column").map(String), sections: form.getAll("section").map(String), terms: String(form.get("terms") ?? "") }),
  // Reports' tabs (REP-11, Corwin): the boxes are the tabs shown, the setting the ones left unticked.
  report_tabs_off: (form: FormData) => REPORT_TABS.filter((tab) => !form.getAll("choice").includes(tab)),
  // The report thresholds: the outreach credit window, a good win rate and what a short and a long meeting are.
  outreach_credit_days: (form: FormData) => form.get("value"),
  win_rate_good_pct: (form: FormData) => form.get("value"),
  meeting_length_minutes: (form: FormData) => `${String(form.get("short") ?? "").trim()}-${String(form.get("long") ?? "").trim()}`,
  // Reports' Opened card (Day 8): call within, signed within, over the last.
  document_view_windows: (form: FormData) => ["callMinutes", "signHours", "days"].map((f) => String(form.get(f) ?? "").trim()).join(","),
  // An opportunity's Agreements card (Day 8).
  paper_stale_days: (form: FormData) => form.get("value"),
  // The agent's row on Settings, People (Day 8, D3): how each kind of its posts begins.
  outbound_agent_post_formats: (form: FormData) => ["nightly", "readout", "presit"].map((f) => String(form.get(f) ?? "").trim()).join(";"),
  // An opportunity's commission split: who the pool is shared between (PART-06).
  partner_pool_split: (form: FormData) => form.get("value"),
  // Prospect from Lusha's candidates: what a prospect needs before it is ready to import (INT-09).
  prospect_ready_when: (form: FormData) => form.get("value"),
} as const;

/**
 * A card that states several numbers saves them together, one setting each, in
 * one transaction (the configuration plan's Day 6): the form's fields by name.
 */
const CARD_GROUPS = {
  // A lead's Meetings card (PROC-18).
  meeting_timings: {
    meeting_not_recorded_hours: (form: FormData) => form.get("hours"),
    rebook_overdue_days: (form: FormData) => form.get("days"),
  },
  // The Opportunities summary (DEAL-10): moved and stuck days, and the warmth bands.
  deal_attention: {
    deal_moved_days: (form: FormData) => form.get("movedDays"),
    deal_stuck_days: (form: FormData) => form.get("stuckDays"),
    deal_warmth_bands: (form: FormData) => `${String(form.get("cold") ?? "").trim()}-${String(form.get("warm") ?? "").trim()}`,
    // How the warmth is made and from when days in stage show (N2, N3;).
    deal_warmth_score: (form: FormData) => ["recency", "fadeDays", "frequency", "touches"].map((f) => String(form.get(f) ?? "").trim()).join(","),
    deal_stage_age_shown_days: (form: FormData) => form.get("ageShown"),
  },
  // The Win-Back Hub's trend (the win-back row): when a win-back is due, and how far back the trend reads.
  winback: {
    winback_due_days: (form: FormData) => form.get("dueDays"),
    winback_trend_months: (form: FormData) => form.get("trendMonths"),
  },
  // The board's Won and Lost columns: how long a closed deal stays on them.
  closed_on_board: {
    closed_on_board_days: (form: FormData) => form.get("days"),
  },
  // Reports' Engagement tab (REP-13, INT-16): the bands, the quiet line and how the score is made.
  engagement: {
    engagement_bands: (form: FormData) => `${String(form.get("warm") ?? "").trim()}-${String(form.get("hot") ?? "").trim()}`,
    engagement_quiet_days: (form: FormData) => form.get("quiet"),
    engagement_score: (form: FormData) => ["recency", "halfLife", "volume", "twoWay"].map((f) => String(form.get(f) ?? "").trim()).join(","),
  },
  // An opportunity's Forecast card (REP-15).
  forecast: {
    prediction_model: (form: FormData) => form.get("model"),
    prediction_temperature: (form: FormData) => form.get("temperature"),
  },
  // A partner's Portal access card (PART-13).
  portal_lines: {
    portal_closing_soon_days: (form: FormData) => form.get("closingSoon"),
    portal_stalled_days: (form: FormData) => form.get("stalled"),
  },
  // A task's reminders (INT-10, PROC-19): the minutes before, comma-separated.
  task_reminders: {
    task_reminder_minutes: (form: FormData) => form.get("minutes"),
  },
  // The reply task's page: which channels' new leads get it (Corwin, none ticked is none),
  // and in how many business days a new lead is answered (PROC-03, Day 8).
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
  // The cards that state these: the Overview, dashboards, the opportunity and task pages.
  revalidatePath("/", "layout");
  return {};
}
