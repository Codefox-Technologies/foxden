import { recordWords } from "@/lib/record-words";
import { Pencil } from "lucide-react";
import { getCurrentUser } from "@/lib/session";
import { renameLead, type LeadNoun } from "@/modules/leads/noun";
import { Popup } from "@/components/popup";
import { CardSettingForm, type CardSettingChoices, type CardSettingField } from "./card-setting-form";
import type { CardSettingKey } from "./card-setting-actions";
import { DEAL_WARMTH_WEIGHT_DEFAULTS, FOCUS_RULE_DEFAULTS, STAGE_AGE_SHOWN_DEFAULT, WARMTH_BAND_DEFAULTS } from "@/modules/deals/board-focus";

/** The pencil beside a number a card states about itself, for an admin; nothing for anyone else. */
export async function CardSetting({ setting, title, description, fields, choices, wide }: {
  setting: CardSettingKey;
  title: string;
  description: string;
  fields?: CardSettingField[];
  choices?: CardSettingChoices;
  wide?: boolean;
}) {
  if ((await getCurrentUser())?.role !== "admin") return null;
  const w = await recordWords();
  return (
    <Popup variant="icon" icon={<Pencil className="size-3.5" aria-hidden />} ariaLabel={`Change ${w(title).toLowerCase()}`} title={w(title)} description={w(description)} dialogSize={wide ? "lg" : "md"}>
      <CardSettingForm setting={setting} fields={fields} choices={choices} />
    </Popup>
  );
}

export function ConversationLengthSetting({ seconds }: { seconds: number }) {
  return (
    <CardSetting setting="connected_call_seconds" title="What counts as a conversation"
      description="A call is a conversation from this much talk; shorter is an attempt. Connect rates, talk time and the move to Contacted follow."
      fields={[{ name: "value", label: "Seconds of talk", value: seconds, max: 600 }]} />
  );
}

export function ReplyTaskSourcesSetting({ sources, options, noun, days }: { sources: string[]; options: CardSettingChoices["options"]; noun: LeadNoun; days: number }) {
  return (
    <CardSetting setting="reply_task" title={renameLead("Which new leads get this task, and how fast?", noun)}
      description={renameLead("A new lead from a ticked channel gets a first-response task, due by the close of business that many business days after it came in. Tasks already made stay.", noun)}
      fields={[{ name: "days", label: "Reply within (business days)", value: days, max: 10, hint: "The partner portal tells a partner when their referral will be answered by the same days." }]}
      choices={{ options, checked: sources, hint: "None ticked, none gets one. A repeat enquiry, a CSV import and a capture never do." }} />
  );
}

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

export function OutreachCreditSetting({ days }: { days: number }) {
  return (
    <CardSetting setting="outreach_credit_days" title="Outreach credit"
      description="An opportunity created on a contact or company within this many days of an outreach touch counts as led to by it."
      fields={[{ name: "value", label: "Credit for (days)", value: days, max: 365 }]} />
  );
}

export function TaskRemindersSetting({ minutes }: { minutes: readonly number[] }) {
  return (
    <CardSetting setting="task_reminders" title="Task reminders"
      description="How long before a task is due its owner gets a pop-up; one at the due time always follows."
      fields={[{ name: "minutes", label: "Minutes before it is due", value: minutes.join(", "), max: 1440, list: true, optional: true, hint: "Up to three, comma-separated, such as 60, 15. Blank leaves only the one at the due time." }]} />
  );
}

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

export const READY_WORDS: Record<string, string> = {
  mobile: "A mobile",
  email: "A work email",
  either: "A mobile or a work email",
  both: "A mobile and a work email",
};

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

export function PaperStaleSetting({ days }: { days: number }) {
  return (
    <CardSetting setting="paper_stale_days" title="When a draft is stale"
      description="A draft drawn here and never sent reads Stale after this many days."
      fields={[{ name: "value", label: "Stale after (days unsent)", value: days, max: 365 }]} />
  );
}

/**
 * While Codefox Admin manages people there is no roster here, and the Slack row on Settings, Integrations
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
