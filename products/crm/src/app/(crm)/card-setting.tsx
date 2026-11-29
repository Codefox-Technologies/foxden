import { recordWords } from "@/lib/record-words";
import { Pencil } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { getCurrentUser } from "@/lib/session";
import { renameLead, type LeadNoun } from "@/modules/leads/noun";
import { Popup } from "@/components/popup";
import { CardSettingForm, type CardSettingChoices, type CardSettingField } from "./card-setting-form";
import type { CardSettingKey } from "./card-setting-actions";
import { REPORT_TABS } from "@/modules/settings/report-tabs";
import { DEAL_WARMTH_WEIGHT_DEFAULTS, FOCUS_RULE_DEFAULTS, STAGE_AGE_SHOWN_DEFAULT, WARMTH_BAND_DEFAULTS } from "@/modules/deals/board-focus";

/**
 * The pencil beside a number a card states about itself ("10% of weighted
 * pipeline"), for an admin; nothing for anyone else. Anselm: these are
 * configuration, changed on the card that shows them (and over set_setting).
 */
export async function CardSetting({ setting, title, description, fields, choices, wide }: {
  setting: CardSettingKey;
  title: string;
  description: string;
  fields?: CardSettingField[];
  choices?: CardSettingChoices;
  /** Fields laid two to a row (in sections): room for each hint on one line. */
  wide?: boolean;
}) {
  if ((await getCurrentUser())?.role !== "admin") return null;
  // Every card's setting is written in the code: said in the workspace's words here, once.
  const w = await recordWords();
  return (
    <Popup variant="icon" icon={<Pencil className="size-3.5" aria-hidden />} ariaLabel={`Change ${w(title).toLowerCase()}`} title={w(title)} description={w(description)} dialogSize={wide ? "lg" : "md"}>
      <CardSettingForm setting={setting} fields={fields} choices={choices} />
    </Popup>
  );
}

/** The Team insights card's bands (`coverage_bands`). */
export function CoverageBandsSetting({ bands }: { bands: { atRisk: number; onTrack: number } }) {
  return (
    <CardSetting setting="coverage_bands" title="Pipeline coverage bands"
      description="Coverage is the open pipeline closing in the period over what is left of the target: at or above the first it reads On track, at or above the second At risk, below it Off track."
      fields={[
        { name: "onTrack", label: "On track from (% coverage)", value: bands.onTrack, max: 1000, hint: "Reps below it are listed as short of pipeline." },
        { name: "atRisk", label: "At risk from (% coverage)", value: bands.atRisk, max: 1000 },
      ]} />
  );
}

/** The Connect rate card's conversation length (`connected_call_seconds`). */
export function ConversationLengthSetting({ seconds }: { seconds: number }) {
  return (
    <CardSetting setting="connected_call_seconds" title="What counts as a conversation"
      description="A call is a conversation from this much talk; shorter is an attempt. Connect rates, talk time and the move to Contacted follow."
      fields={[{ name: "value", label: "Seconds of talk", value: seconds, max: 600 }]} />
  );
}

/**
 * A reply task's SLA: which channels' new leads get the task (`reply_task_sources`, Corwin)
 * and how fast they are answered (`first_response_business_days`, PROC-03, Day 8).
 */
export function ReplyTaskSourcesSetting({ sources, options, noun, days }: { sources: string[]; options: CardSettingChoices["options"]; noun: LeadNoun; days: number }) {
  return (
    <CardSetting setting="reply_task" title={renameLead("Which new leads get this task, and how fast?", noun)}
      description={renameLead("A new lead from a ticked channel gets a first-response task, due by the close of business that many business days after it came in. Tasks already made stay.", noun)}
      fields={[{ name: "days", label: "Reply within (business days)", value: days, max: 10, hint: "The partner portal tells a partner when their referral will be answered by the same days." }]}
      choices={{ options, checked: sources, hint: "None ticked, none gets one. A repeat enquiry, a CSV import and a capture never do." }} />
  );
}

/** Reports' tabs, ticked shown, for the whole team (`report_tabs_off`, REP-11, Corwin): beside the tabs and beside Detailed lists. */
export async function ReportTabsSetting({ off }: { off: readonly string[] }) {
  const [t, tabs] = await Promise.all([getTranslations("reports.home"), getTranslations("reports.tabs")]);
  return (
    <CardSetting setting="report_tabs_off" title={t("tabsEdit.title")} description={t("tabsEdit.description")}
      choices={{ options: REPORT_TABS.map((tab) => ({ value: tab, label: `${tabs(tab)}: ${t(`list.${tab}`)}` })), checked: REPORT_TABS.filter((tab) => !off.includes(tab)), hint: t("tabsEdit.hint") }} />
  );
}

/** A lead's Meetings card: when a meeting reads Not recorded and a Rebook overdue (PROC-18, the configuration plan's Day 6). */
export function MeetingTimingsSetting({ hours, days }: { hours: number; days: number }) {
  return (
    <CardSetting setting="meeting_timings" title="Meeting timings"
      description="When a meeting nobody has recorded reads Not recorded, and when a Rebook with no new meeting reads Rebook overdue."
      fields={[
        { name: "hours", label: "Not recorded after (hours from its start)", value: hours, max: 72, hint: "The calendar sweep marks it then, and suggests No-show." },
        { name: "days", label: "Rebook overdue after (days)", value: days, max: 90 },
      ]} />
  );
}

/** The Meetings report's Length filter: which meetings are short and long, set beside the filter they change. */
export function MeetingLengthSetting({ lengths }: { lengths: { short: number; long: number } }) {
  return (
    <CardSetting setting="meeting_length_minutes" title="Meeting lengths"
      description="What the Length filter calls short and long. The rest is medium."
      fields={[
        { name: "short", label: "Short under (minutes)", value: lengths.short, max: 600 },
        { name: "long", label: "Long from (minutes)", value: lengths.long, max: 600 },
      ]} />
  );
}

/** The Outreach to pipeline cards: how long after a touch an opportunity is credited to it. */
export function OutreachCreditSetting({ days }: { days: number }) {
  return (
    <CardSetting setting="outreach_credit_days" title="Outreach credit"
      description="An opportunity created on a contact or company within this many days of an outreach touch counts as led to by it."
      fields={[{ name: "value", label: "Credit for (days)", value: days, max: 365 }]} />
  );
}

/** Reports' Leads tab: the win rate a source's reads as good from. */
export function WinRateGoodSetting({ pct }: { pct: number }) {
  return (
    <CardSetting setting="win_rate_good_pct" title="Good win rate"
      description="A source's win rate (won out of won and lost) reads green from this rate, on both win-rate tables."
      fields={[{ name: "value", label: "Good from (%)", value: pct, max: 100 }]} />
  );
}

/** A task's reminder pop-ups before it is due (INT-10, PROC-19, the configuration plan's Day 6). */
export function TaskRemindersSetting({ minutes }: { minutes: readonly number[] }) {
  return (
    <CardSetting setting="task_reminders" title="Task reminders"
      description="How long before a task is due its owner gets a pop-up; one at the due time always follows."
      fields={[{ name: "minutes", label: "Minutes before it is due", value: minutes.join(", "), max: 1440, list: true, optional: true, hint: "Up to three, comma-separated, such as 60, 15. Blank leaves only the one at the due time." }]} />
  );
}

/** The Opportunities summary: when a deal counts as moved, stuck, cold and warm (DEAL-10, the configuration plan's Day 6). */
export function DealAttentionSetting({ rules, bands, warmth, ageShown }: { rules: { movedDays: number; stuckDays: number }; bands: { cold: number; warm: number }; warmth: { recency: number; fadeDays: number; frequency: number; touches: number }; ageShown: number }) {
  return (
    <CardSetting setting="deal_attention" title="Moved, stuck, cold and warm" wide
      description="What the Opportunities page counts, for every pipeline. A stage with its own days before stuck keeps them."
      fields={[
        { section: "Moved and stuck", name: "movedDays", label: "Moved within (days)", value: rules.movedDays, max: 90, byDefault: FOCUS_RULE_DEFAULTS.movedDays },
        { section: "Moved and stuck", name: "stuckDays", label: "Stuck after (days in a stage)", value: rules.stuckDays, max: 365, byDefault: FOCUS_RULE_DEFAULTS.stuckDays },
        { section: "Cold and warm", name: "cold", label: "Cold below (warmth)", value: bands.cold, max: 100, hint: "Dropping below fires the warmth-dropped automation.", byDefault: WARMTH_BAND_DEFAULTS.cold },
        { section: "Cold and warm", name: "warm", label: "Warm from (warmth)", value: bands.warm, max: 100, hint: "Warmth is 0 to 100. It falls with no activity.", byDefault: WARMTH_BAND_DEFAULTS.warm },
        { section: "Cold and warm", more: "How warmth is scored", name: "recency", label: "Points for recent activity", value: warmth.recency, max: 100, byDefault: DEAL_WARMTH_WEIGHT_DEFAULTS.recency },
        { section: "Cold and warm", more: "How warmth is scored", name: "fadeDays", label: "Fading over (idle days)", value: warmth.fadeDays, max: 90, hint: "A third is left after them.", byDefault: DEAL_WARMTH_WEIGHT_DEFAULTS.fadeDays },
        { section: "Cold and warm", more: "How warmth is scored", name: "frequency", label: "Points for frequent activity", value: warmth.frequency, max: 100, byDefault: DEAL_WARMTH_WEIGHT_DEFAULTS.frequency },
        { section: "Cold and warm", more: "How warmth is scored", name: "touches", label: "Activities in 30 days for full points", value: warmth.touches, max: 100, hint: "Recomputed nightly.", byDefault: DEAL_WARMTH_WEIGHT_DEFAULTS.touches },
        { section: "Days in stage", name: "ageShown", label: "Shown on a card from (days)", value: ageShown, max: 365, hint: "A stuck deal always shows them. 0 shows them always.", byDefault: STAGE_AGE_SHOWN_DEFAULT },
      ]} />
  );
}

/** The Win-Back Hub's trend: when a win-back date is due, and how many months the trend reads. */
export function WinbackSetting({ dueDays, trendMonths }: { dueDays: number; trendMonths: number }) {
  return (
    <CardSetting setting="winback" title="Win-back window and trend"
      description="For everyone's Win-Back Hub and every lost opportunity's page."
      fields={[
        { name: "dueDays", label: "Due within (days before the win-back date)", value: dueDays, max: 365, hint: "A lost opportunity is on Due now and its page offers the call from then." },
        { name: "trendMonths", label: "Trend over (months, this one included)", value: trendMonths, max: 24 },
      ]} />
  );
}

/** A quote's number on its page: per opportunity or across all, and a prefix (DEAL-04). */
export function QuoteNumberingSetting({ numbering }: { numbering: { scope: "per_opportunity" | "across_all"; prefix: string } }) {
  return (
    <CardSetting setting="quote_numbering" title="Quote numbers"
      description="How every new quote is numbered. Quotes already made keep their numbers."
      fields={[
        { name: "scope", label: "Number quotes", value: numbering.scope, max: 0, options: [{ value: "per_opportunity", label: "Per opportunity (each starts at 1)" }, { value: "across_all", label: "Across all opportunities" }] },
        { name: "prefix", label: "Prefix", value: numbering.prefix, max: 12, text: true, optional: true, hint: "Printed before the number, such as Q- for Q-12. Blank prints the number alone." },
      ]} />
  );
}

/** Reports' Engagement tab: the mailbox warmth score, its bands and the quiet line (REP-13, INT-16, the configuration plan's Day 6). */
export function EngagementSetting({ bands, quietDays, weights }: { bands: { warm: number; hot: number }; quietDays: number; weights: { recency: number; halfLifeDays: number; volume: number; twoWay: number } }) {
  return (
    <CardSetting setting="engagement" title="Mailbox warmth"
      description="How warm an account or a person reads from the mail between us; the score is out of 100."
      fields={[
        { name: "warm", label: "Warm from (score)", value: bands.warm, max: 100 },
        { name: "hot", label: "Hot from (score)", value: bands.hot, max: 100 },
        { name: "quiet", label: "Quiet after (days with no reply)", value: quietDays, max: 90 },
        { name: "recency", label: "Points for the last message", value: weights.recency, max: 100 },
        { name: "halfLife", label: "Halved every (idle days)", value: weights.halfLifeDays, max: 90 },
        { name: "volume", label: "Points for volume, at most (two a message)", value: weights.volume, max: 100 },
        { name: "twoWay", label: "Points once mail goes both ways", value: weights.twoWay, max: 100 },
      ]} />
  );
}

/** An opportunity's Forecast card: the AI model and how steady its estimate is (REP-15, the configuration plan's Day 6). */
export function ForecastSetting({ model, temperature }: { model: "fast" | "best"; temperature: number }) {
  return (
    <CardSetting setting="forecast" title="How the forecast is made"
      description="For every opportunity, from its next forecast."
      fields={[
        { name: "model", label: "Model", value: model, max: 0, options: [{ value: "fast", label: "Fast (cheaper)" }, { value: "best", label: "Best (heavier reasoning)" }] },
        { name: "temperature", label: "Variation, 0 to 1", value: temperature, max: 1, step: 0.01, hint: "Low is steadier run to run. 0 can make the reasons read the same every time." },
      ]} />
  );
}

/** An opportunity's commission split: who the pool is shared between when a share is suggested (`partner_pool_split`, PART-06). */
export function PoolSplitSetting({ split, poolPct }: { split: string; poolPct: number }) {
  return (
    <CardSetting setting="partner_pool_split" title="How the pool is split"
      description="Changes the suggestion on deals not yet agreed. Agreed shares keep their number."
      fields={[{
        name: "value", label: `Split the ${poolPct}% pool equally between`, value: split, max: 0,
        options: [
          { value: "partner", label: "The partner only" },
          { value: "partner_and_owner", label: "The partner and its owner" },
          { value: "partner_owner_and_head_of_sales", label: "The partner, its owner and the head of sales" },
        ],
        hint: "The owner is who looks after the partner. When the owner is a manager, they are the head of sales and count once.",
      }]} />
  );
}

/** What a Lusha prospect needs before it is ready to import, beside the candidates it ticks (`prospect_ready_when`, INT-09). */
export function ProspectReadySetting({ rule }: { rule: string }) {
  return (
    <CardSetting setting="prospect_ready_when" title="Ready to import"
      description="What an agent's import holds back follows it; nobody already imported changes."
      fields={[{
        name: "value", label: "Ready to import when it has", value: rule, max: 0,
        options: Object.entries(READY_WORDS).map(([value, label]) => ({ value, label })),
        hint: "A mobile marked do-not-call is no mobile. A personal email is no work email.",
      }]} />
  );
}

/** The readiness rule in words, for the line it sits on and its picker. */
export const READY_WORDS: Record<string, string> = {
  mobile: "A mobile",
  email: "A work email",
  either: "A mobile or a work email",
  both: "A mobile and a work email",
};

/** A partner's Portal access card: the two lines the portal draws for every partner (PART-13, the configuration plan's Day 6). */
export function PortalLinesSetting({ closingSoonDays, stalledDays }: { closingSoonDays: number; stalledDays: number }) {
  return (
    <CardSetting setting="portal_lines" title="What the portal flags"
      description="For every partner's portal."
      fields={[
        { name: "closingSoon", label: "Commission window closing soon (days before it ends)", value: closingSoonDays, max: 365 },
        { name: "stalled", label: "Referral stalled after (days at one step)", value: stalledDays, max: 365 },
      ]} />
  );
}

/** Reports' Opened card: when an open counts as rung and as signed in time, and how far back it looks (the configuration plan's Day 8). */
export function DocumentViewWindowsSetting({ windows }: { windows: { callMinutes: number; signHours: number; days: number } }) {
  return (
    <CardSetting setting="document_view_windows" title="When an open counts"
      description="What this card counts after a signer opens a document, and how far back it looks."
      fields={[
        { name: "callMinutes", label: "Call within (minutes of the open)", value: windows.callMinutes, max: 240, hint: "An outbound call to them by then counts as rung." },
        { name: "signHours", label: "Signed within (hours of the open)", value: windows.signHours, max: 336 },
        { name: "days", label: "Over the last (days)", value: windows.days, max: 365 },
      ]} />
  );
}

/** An opportunity's Agreements card: when a draft nobody sent reads Stale (the configuration plan's Day 8). */
export function PaperStaleSetting({ days }: { days: number }) {
  return (
    <CardSetting setting="paper_stale_days" title="When a draft is stale"
      description="A draft Fennec drew and nobody sent reads Stale after this many days."
      fields={[{ name: "value", label: "Stale after (days unsent)", value: days, max: 365 }]} />
  );
}

/**
 * The agent's row on Settings, People: how each kind of its Slack posts begins (INT-06, the configuration plan's
 * Day 8). While Codefox Admin manages people there is no roster here, and the Slack row on Settings, Integrations
 * carries it.
 */
export function OutboundPostFormatsSetting({ formats }: { formats: { nightly: string; readout: string; presit: string } }) {
  return (
    <CardSetting setting="outbound_agent_post_formats" title="How the agent's posts begin"
      description="The first words of each kind of the agent's Slack posts; a blank kind is one it does not post."
      fields={[
        { name: "nightly", label: "Nightly summary begins (then a weekday)", value: formats.nightly, max: 40, text: true, optional: true, hint: "Such as Agent ·, for a post that starts Agent · Mon 5 Oct. A separator (·, • or |) matches any of the three." },
        { name: "readout", label: "Weekly readout begins", value: formats.readout, max: 40, text: true, optional: true },
        { name: "presit", label: "A page on one lead begins", value: formats.presit, max: 40, text: true, optional: true },
      ]} />
  );
}
