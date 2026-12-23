import type { AreaWords } from "@/lib/audit/words";
import { ADS_SETTING_WORDS, RULE_WORDS } from "@/lib/paid/words";
import type { AdsRule } from "@/lib/db/schema";

const SWITCH: Readonly<Record<string, string>> = {
  yes_names_only: ADS_SETTING_WORDS.yesNamesOnly.label,
  leave_out_eea: ADS_SETTING_WORDS.leaveOutEea.label,
  click_ids_yes_only: ADS_SETTING_WORDS.clickIdsYesOnly.label,
  meta_limited_data_use: ADS_SETTING_WORDS.metaLimitedDataUse.label,
};
const rule = (v: unknown) => (typeof v === "string" && v in RULE_WORDS ? `"${RULE_WORDS[v as AdsRule].label}"` : "another rule");
const SOURCE: Record<string, string> = {
  form: "on a form",
  preferences: "on the preferences page",
  member: "as a member recorded it",
  fennec: "through Fennec",
  tool: "through a tool",
  gpc: "from their browser's privacy signal",
};

const PLATFORM: Record<string, string> = { google: "Google Ads", meta: "Meta", linkedin: "LinkedIn", microsoft: "Microsoft Advertising", practice: "the practice platform", zernio: "Zernio" };
const platform = (v: unknown) => PLATFORM[String(v)] ?? "an ad platform";
const WHY: Record<string, string> = { disconnected: "it was disconnected", reconnected: "its accounts were reconnected through another sign-in", auth_revoked: "the platform ended it", forbidden: "the platform refused it" };

export const paidWords: AreaWords = {
  "paid.permission_recorded": ({ meta }) => `recorded that a contact said ${meta.answer === "yes" ? "yes" : "no"} to ads ${SOURCE[String(meta.source)] ?? ""}`.trim(),
  "paid.rules_changed": ({ meta }) =>
    typeof meta.setting === "string"
      ? `turned ${meta.on ? "on" : "off"} ${SWITCH[meta.setting] ?? "a setting"}, on Settings, Privacy`
      : `changed who may be sent ${meta.purpose === "conversions" ? "as a conversion" : "in an audience"} from ${rule(meta.from)} to ${rule(meta.to)}`,
  "paid.question_changed": ({ meta }) => `changed the ads question (version ${Number(meta.version ?? 0)})`,
  "paid.question_asked": () => "asked for new words for the ads question; they wait for a person",
  "paid.question_sent_back": () => "sent back new words for the ads question, with a reason",
  "paid.sync_time_changed": ({ meta }) => `set audiences to sync each day at ${String(meta.at ?? "")} (${String(meta.zone ?? "")})`,
  "paid.platform_set": ({ meta }) => `set up ${platform(meta.platform)} on Settings, Connections${meta.from === "social" ? ", with the posting service's key" : ""}`,
  "paid.platform_checked": ({ meta }) => `checked ${platform(meta.platform)}'s key: ${meta.works ? "it works" : "it was refused"}`,
  "paid.connection_made": ({ meta }) => `connected ${platform(meta.platform)}: ${Number(meta.accounts ?? 0) === 1 ? "1 ad account" : `${Number(meta.accounts ?? 0)} ad accounts`}`,
  "paid.connection_ended": ({ meta }) => `a ${platform(meta.platform)} sign-in ended: ${WHY[String(meta.why)] ?? "it no longer works"}`,
  "paid.account_added": ({ meta }) => `added a ${platform(meta.platform)} ad account`,
  "paid.account_removed": ({ meta }) => `disconnected a ${platform(meta.platform)} ad account`,
  "paid.account_uses_changed": ({ meta }) => `changed what an ad account is used for (${String(meta.uses ?? "") || "nothing"})`,
  "paid.terms_ticked": ({ meta }) => `said the company accepted ${platform(meta.platform)}'s customer list terms`,
  "paid.audience_created": ({ meta }) => `drafted an ad audience${Number(meta.destinations ?? 0) ? ` to ${Number(meta.destinations)} ${Number(meta.destinations) === 1 ? "ad account" : "ad accounts"}` : ""}`,
  "paid.audience_changed": ({ meta }) => `changed an ad audience (${String(meta.fields ?? "").replace(/_/g, " ").replace(/,/g, ", ")})${meta.sent_back_to_draft ? ": it is a draft again" : ""}`,
  "paid.audience_asked": ({ meta }) => `asked ${meta.for === "resume" ? "to resume" : meta.for === "new_rules" ? "to release the new rules of" : "to start"} an ad audience${meta.by_agent ? ", as an agent" : ""}; it waits for a person`,
  "paid.audience_released": ({ meta }) => `released an ad audience: ${Number(meta.people ?? 0) === 1 ? "1 person" : `${Number(meta.people ?? 0)} people`} to ${Number(meta.destinations ?? 0) === 1 ? "1 ad account" : `${Number(meta.destinations ?? 0)} ad accounts`}`,
  "paid.audience_sent_back": () => "sent back an ad audience someone asked for, with a reason",
  "paid.audience_paused": () => "paused an ad audience",
  "paid.audience_resumed": () => "resumed an ad audience",
  "paid.audience_synced": ({ meta }) => `synced an ad audience: ${Number(meta.added ?? 0)} added, ${Number(meta.removed ?? 0)} removed${Number(meta.held ?? 0) ? `, ${Number(meta.held)} held for a person` : ""}`,
  "paid.audience_size_accepted": ({ meta }) => `accepted ${Number(meta.people ?? 0).toLocaleString("en-GB")} people for an ad audience the ten-times guard paused (${Number(meta.released ?? 0).toLocaleString("en-GB")} were released)`,
  "paid.audience_guarded": ({ meta }) => `paused an ad audience that would have sent ${Number(meta.would ?? 0).toLocaleString("en-GB")} people, ten times the ${Number(meta.released ?? 0).toLocaleString("en-GB")} released`,
  "paid.audience_removed": ({ meta }) => (meta.archived ? "removed an ad audience that was never sent" : `removed an ad audience from ${Number(meta.destinations ?? 0) === 1 ? "1 ad account" : `${Number(meta.destinations ?? 0)} ad accounts`}`),
  "paid.removals_dropped": ({ meta }) => `dropped ${Number(meta.count ?? 0) === 1 ? "1 removal" : `${Number(meta.count ?? 0)} removals`} waiting 30 days on a disconnected ad account`,
  "paid.people_let_in": ({ meta }) => `let ${Number(meta.count ?? 0) === 1 ? "1 person" : `${Number(meta.count ?? 0)} people`} a tool changed into an ad audience`,
  "paid.conversion_created": ({ meta }) => `drafted an ad conversion counting ${meta.source === "deal_won" ? "won deals" : "sign-ups"}`,
  "paid.conversion_changed": ({ meta }) => `changed an ad conversion${meta.sent_back_to_draft ? ": it is a draft again" : ""}`,
  "paid.conversion_asked": ({ meta }) => `asked to ${meta.for === "resume" ? "resume" : meta.for === "past_events" ? "send the past events of" : meta.for === "release_changes" ? "release the new rules of" : "start"} an ad conversion${meta.by_agent ? ", as an agent" : ""}; it waits for a person`,
  "paid.conversion_released": ({ meta }) => `released an ad conversion to ${Number(meta.destinations ?? 0) === 1 ? "1 ad account" : `${Number(meta.destinations ?? 0)} ad accounts`}`,
  "paid.conversion_sent_back": () => "sent back an ad conversion someone asked for, with a reason",
  "paid.conversion_paused": () => "paused an ad conversion",
  "paid.conversion_resumed": () => "resumed an ad conversion",
  "paid.past_events_sent": () => "sent an ad conversion's past events",
  "paid.conversion_sent_again": () => "sent a failed conversion event again",
  "paid.linkedin_rule_made": () => "made a LinkedIn conversion rule",
  "paid.spend_read_asked": () => "asked to read an ad account's spend again",
  "paid.campaign_linked": ({ meta }) => `set the tags an ad campaign joins (${Number(meta.tags ?? 0)})`,
};
