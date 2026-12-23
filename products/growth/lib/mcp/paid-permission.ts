import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getRevenueSettings } from "@/lib/revenue/rules";
import { getDb } from "@/lib/db/client";
import { ADS_RULES, adsAnswerOf, getAdsSettings, recordAdsNo, updateAdsSettings } from "@/lib/paid/permission";
import { ADS_REFUSE, ASSISTANT_SENTENCE, RULE_WORDS } from "@/lib/paid/words";
import { contacts } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { answer, CHANGE, READ, refuse, type Tool } from "./kit";

/**
 * No tool records a yes (a yes is the person's own), and no tool widens who may be sent (a person does, on Settings,
 * Privacy).
 */

const settingsOut = async () => {
  const [s, { honourGpc }] = await Promise.all([getAdsSettings(getDb()), getRevenueSettings(getDb())]);
  return {
    audience_rule: s.audienceRule,
    audience_rule_words: RULE_WORDS[s.audienceRule].label,
    conversion_rule: s.conversionRule,
    conversion_rule_words: RULE_WORDS[s.conversionRule].label,
    rules_offered: [...ADS_RULES],
    yes_names_only: s.yesNamesOnly,
    leave_out_eea: s.leaveOutEea,
    click_ids_yes_only: s.clickIdsYesOnly,
    meta_limited_data_use: s.metaLimitedDataUse,
    // The workspace's one Global Privacy Control switch, set with set_tracking_rules' honour_gpc.
    honour_gpc: honourGpc,
    question: s.question.words,
    question_version: s.question.version,
    question_is_default: s.question.isDefault,
    question_names: s.question.named,
    sync_at: s.syncAt,
    sync_zone: s.syncZone,
    assistant_may: ASSISTANT_SENTENCE,
  };
};

const getAdsSettingsTool: Tool = {
  def: {
    name: "get_ads_settings",
    title: "Get the ads settings",
    description:
      "Read Settings, Privacy: who may be sent to an ad platform for audiences and for conversions (by default everyone who has " +
      "not said no to ads; a person may choose only people who said yes, or customers too) and the settings that narrow it, " +
      "whose click ids are kept, the question forms and the preferences page ask with its version and the platforms it " +
      "names, when audiences sync each day, and what an assistant may do. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => answer(await settingsOut()),
};

const updateAdsSettingsTool: Tool = {
  def: {
    name: "update_ads_settings",
    title: "Change the ads settings",
    description:
      "Change Settings, Privacy, as a person who can manage the app: the question's words (blank puts back the default in the " +
      "company's name; a change makes a new version, and every earlier yes keeps the words it was given to), the daily " +
      "sync time and its zone, a stricter rule, or a setting that narrows who is sent turned on. Widening who may be sent " +
      "is refused through a tool: a person widens it on Settings, Privacy. New words for the question are public words on every asking form, so through a " +
      "tool they wait for a person who can manage the app to release them on Settings, Privacy (waiting names them). Returns " +
      "the settings as they now stand.",
    inputSchema: {
      type: "object",
      properties: {
        audience_rule: { type: "string", enum: [...ADS_RULES], description: "Who audiences may send: said_yes (the strictest), customers_unless_no or unless_no (the default). Only a stricter rule is taken through a tool." },
        conversion_rule: { type: "string", enum: [...ADS_RULES], description: "Who conversions may send, the same words. Only a stricter rule is taken through a tool." },
        question: { type: "string", description: "The question's words, naming the platforms used (Google, Facebook, Instagram, LinkedIn, Bing). Blank for the default." },
        sync_at: { type: "string", description: "The daily sync time, HH:MM" },
        sync_zone: { type: "string", description: "The sync time's zone, such as Europe/London" },
        yes_names_only: { type: "boolean", description: "true: a yes covers only the platforms its words named; false (the default): every connected platform. Only true is taken through a tool." },
        leave_out_eea: { type: "boolean", description: "true: under a wider rule, people in the EEA, the UK and Switzerland are sent only after a yes; false (the default): like everyone. Only true is taken through a tool." },
        click_ids_yes_only: { type: "boolean", description: "true: a form's click ids are kept only beside a yes to ads; false (the default): for every sign-up without a no, or Global Privacy Control while it is read as a no (a tick yes keeps them). Only true is taken through a tool." },
        meta_limited_data_use: { type: "boolean", description: "true: nobody is added to Meta lists through Zernio, which cannot carry Meta's Limited Data Use (removals still run); false (the default): Meta lists are filled as usual. Only true is taken through a tool." },
      },
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateAdsSettings(getDb(), ctx.user, { audienceRule: args.audience_rule, conversionRule: args.conversion_rule, question: args.question, syncAt: args.sync_at, syncZone: args.sync_zone, yesNamesOnly: args.yes_names_only, leaveOutEea: args.leave_out_eea, clickIdsYesOnly: args.click_ids_yes_only, metaLimitedDataUse: args.meta_limited_data_use }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ changed: done.changed, waiting: done.waiting ?? [], settings: await settingsOut() });
  },
};

const CONTACT_ID = { type: "string", description: "The contact's id (con_...), from list_contacts" } as const;

const getAdsPermissionTool: Tool = {
  def: {
    name: "get_ads_permission",
    title: "Get a contact's answer about ads",
    description:
      "Read whether a contact said yes or no to their email address being used for ads, where it came from (a form, the " +
      "preferences page, a member, an assistant's no), the day, and the platforms their yes names. Never the words of a " +
      "person's note. Changes nothing.",
    inputSchema: { type: "object", properties: { contact_id: CONTACT_ID }, required: ["contact_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const id = strArg(args.contact_id);
    const [c] = await getDb().select({ id: contacts.id }).from(contacts).where(eq(contacts.id, id)).limit(1);
    if (!c) return refuse(ADS_REFUSE.noContact);
    const a = await adsAnswerOf(getDb(), id);
    return answer({ contact_id: id, answer: a.answer ?? "not_asked", source: a.source, since: iso(a.since), names: a.named, form_id: a.form?.id ?? null });
  },
};

const recordAdsNoTool: Tool = {
  def: {
    name: "record_ads_no",
    title: "Record that a contact said no to ads",
    description:
      "Record that a contact said no to their email address being used for ads, with an optional note of how they said " +
      "it. They are left out of every audience and conversion from then on. A tool can record a no, never a yes: a yes " +
      "is the person's own, recorded by a person on the contact's page. Returns whether anything changed.",
    inputSchema: { type: "object", properties: { contact_id: CONTACT_ID, note: { type: "string", description: "Optional: how they said no, up to 500 characters" } }, required: ["contact_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await recordAdsNo(getDb(), ctx.user, { contactId: strArg(args.contact_id), note: args.note }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ contact_id: strArg(args.contact_id), answer: "no", recorded: done.recorded });
  },
};

export const paidPermissionTools: readonly Tool[] = [getAdsSettingsTool, updateAdsSettingsTool, getAdsPermissionTool, recordAdsNoTool];
