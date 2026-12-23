import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { companyName } from "@/lib/company/name";
import { getDb } from "@/lib/db/client";
import { EU_MEMBERS } from "@/lib/outbound/regions";
import { PRESET_LINES, PRESET_REGIONS, presetList } from "@/lib/outbound/rules/presets";
import { applyPreset, changeRule, getRule, listRules, noteChecked, ruleVersions } from "@/lib/outbound/rules/store";
import { regionName } from "@/lib/outbound/words";
import type { RegionRule } from "@/lib/outbound/rules/schema";
import { answer, CHANGE, READ, refuse, type Tool } from "./kit";

/**
 * Any tool may switch a preset on (it tightens); a change that allows more is refused: loosening is a person's on the
 * page. A rule applies from the moment it is saved.
 */

const ruleOf = (rule: RegionRule) => ({
  cold_named: rule.electronic.cold_named,
  cold_role: rule.electronic.cold_role,
  cold_individual: rule.electronic.cold_individual,
  unknown_subscriber: rule.electronic.unknown_subscriber,
  customer: rule.electronic.customer,
  enquired_months: rule.electronic.enquired_months,
  tracking: rule.tracking,
  must_carry: rule.must_carry,
  opt_out_days: rule.opt_out_days,
  words: rule.words,
  citations: rule.citations,
});

const followsWords = (region: string): string => {
  if (region !== "*" && region !== "EU" && EU_MEMBERS.has(region)) return `${regionName(region)} has no rule of its own: a European Union member state follows the EU rule while one is on, else the default.`;
  return `${regionName(region)} has no rule of its own: it follows the default.`;
};

const listOutreachRulesTool: Tool = {
  def: {
    name: "list_outreach_rules",
    title: "List the outreach rules that are on",
    description:
      "The rules outreach mail follows, by country, as Settings, Outreach shows them: the default Everywhere rule, " +
      "then each country's own rule, each with its words, what cold email it allows (allowed, about their job, where their " +
      "address was published, one message asking first, only with consent, never), what every message carries (the postal " +
      "address, where their details were found, the objection line, a sales notice), whether tracking is allowed, from " +
      "which preset it started, who last changed it, and the record of who checked it.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const rows = await listRules(getDb());
    return answer({
      rules: rows.map((r) => ({
        region: r.region,
        name: regionName(r.region),
        version: r.version,
        rule: ruleOf(r.rule),
        preset: r.preset,
        switched_on_by: r.switchedOnBy,
        switched_on_at: iso(r.switchedOnAt),
        changed_by: r.changedBy,
        changed_via: r.changedVia,
        changed_at: iso(r.changedAt),
        checked_by: r.checkedBy,
        checked_at: iso(r.checkedAt),
        checked_note: r.checkedNote,
        library_file_id: r.libraryFileId,
      })),
    });
  },
};

const getOutreachRuleTool: Tool = {
  def: {
    name: "get_outreach_rule",
    title: "Read one region's outreach rule",
    description:
      "One region's outreach rule in full: every part of it, its sources with the day each was read, its version history " +
      "(who changed what and through what), and the record of who checked it. For a country with no rule of its own, " +
      "answers the rule that applies there (the EU rule for a member state, else the default) and says so.",
    inputSchema: {
      type: "object",
      properties: { region: { type: "string", description: "A country's two letters (GB, DE), EU, or * for the default" } },
      required: ["region"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const region = strArg(args.region).toUpperCase() || "*";
    const db = getDb();
    const row = await getRule(db, region);
    if (!row) {
      const applies = region !== "*" && region !== "EU" && EU_MEMBERS.has(region) ? (await getRule(db, "EU") ? "EU" : "*") : "*";
      const at = applies === "EU" ? await getRule(db, "EU") : await getRule(db, "*");
      return answer({ region, follows: applies, words: followsWords(region), applies: at ? { region: at.region, version: at.version, rule: ruleOf(at.rule) } : null });
    }
    const versions = await ruleVersions(db, region);
    return answer({
      region,
      name: regionName(region),
      version: row.version,
      rule: ruleOf(row.rule),
      preset: row.preset,
      switched_on_by: row.switchedOnBy,
      switched_on_at: iso(row.switchedOnAt),
      checked_by: row.checkedBy,
      checked_at: iso(row.checkedAt),
      checked_note: row.checkedNote,
      library_file_id: row.libraryFileId,
      versions: versions.map((v) => ({ version: v.version, rule: ruleOf(v.rule), changed_by: v.changedBy, changed_via: v.changedVia, changed_at: iso(v.changedAt), note: v.note, ended_at: iso(v.endedAt) })),
    });
  },
};

const listOutreachPresetsTool: Tool = {
  def: {
    name: "list_outreach_presets",
    title: "List the outreach rules you can switch on",
    description:
      "The ready-made rules by country (United Kingdom, Germany, France, other EU members, United States, Canada, South " +
      "Africa, Australia), each in one sentence with its sources and the day each was read. A manager switches one on " +
      "with apply_outreach_preset. Codefox's reading of a country's rules, with its sources; your company decides " +
      "whether it applies to you.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const presets = presetList(await companyName(getDb()));
    return answer({
      presets: presets.map((rule) => ({ region: rule.region, name: regionName(rule.region), words: PRESET_LINES[rule.region as keyof typeof PRESET_LINES], rule: ruleOf(rule) })),
    });
  },
};

const applyOutreachPresetTool: Tool = {
  def: {
    name: "apply_outreach_preset",
    title: "Switch a country's outreach rule on",
    description:
      "Switch one of the ready-made outreach rules on for its country (list_outreach_presets lists them), as a person " +
      "who can manage the app does on Settings, Outreach. It allows less than the default, so any tool may: it " +
      "applies at once, and people already in a sequence follow it at their next message. Refused where the country " +
      "already has a rule, or where the preset would allow more than a stricter rule the company made there (loosening " +
      "is a person's, on the page). Returns { region, version, direction }.",
    inputSchema: {
      type: "object",
      properties: { region: { type: "string", enum: [...PRESET_REGIONS], description: "The preset's region" } },
      required: ["region"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await applyPreset(getDb(), ctx.user, strArg(args.region).toUpperCase(), "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ region: done.region, version: done.version, direction: done.direction });
  },
};

const changeOutreachRuleTool: Tool = {
  def: {
    name: "change_outreach_rule",
    title: "Change a region's outreach rule",
    description:
      "Change the outreach rule for a region (a country's two letters, EU, or * for the default Everywhere rule), as a " +
      "person who can manage the app does on the rule's page: pass the whole rule as get_outreach_rule answered it, with " +
      "your changes. A change that allows less in any part applies at once; a change that allows more anywhere (a kinder " +
      "kind of cold email, a carried line dropped, tracking allowed again) is refused: loosening is a person's, on the " +
      "page. The same rule again makes no version. Returns { region, version, direction, parts, changed }.",
    inputSchema: {
      type: "object",
      properties: {
        region: { type: "string", description: "A country's two letters (GB, DE), EU, or * for the default" },
        rule: { type: "object", description: "The whole rule, as get_outreach_rule answered it, with the changes" },
        note: { type: "string", maxLength: 500, description: "Why it was changed, kept with the version" },
      },
      required: ["region", "rule"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await changeRule(getDb(), ctx.user, strArg(args.region).toUpperCase() || "*", args.rule, "tool", strArg(args.note) || undefined);
    if (isRefused(done)) return refuse(done.error);
    return answer({ region: strArg(args.region).toUpperCase() || "*", version: done.version, direction: done.direction, parts: done.parts, changed: done.changed });
  },
};

const noteOutreachRuleCheckedTool: Tool = {
  def: {
    name: "note_outreach_rule_checked",
    title: "Record who checked an outreach rule",
    description:
      "Record on a region's outreach rule who read it and what they read, with an optional Library file (a letter, an " +
      "assessment): a record only, shown on the rules table and kept with the versions. It changes nothing about " +
      "sending, and nothing anywhere waits for it. Returns { region, checked_at }.",
    inputSchema: {
      type: "object",
      properties: {
        region: { type: "string", description: "A country's two letters (GB, DE), EU, or * for the default" },
        note: { type: "string", maxLength: 500, description: "Who checked it and what they read, in a line" },
        library_file_id: { type: "string", description: "A Library file kept with the record, if the company keeps one" },
      },
      required: ["region", "note"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await noteChecked(getDb(), ctx.user, strArg(args.region).toUpperCase() || "*", { note: args.note, libraryFileId: args.library_file_id }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ region: done.region, checked_at: iso(done.checkedAt) });
  },
};

export const outboundRuleTools: readonly Tool[] = [
  listOutreachRulesTool,
  getOutreachRuleTool,
  listOutreachPresetsTool,
  applyOutreachPresetTool,
  changeOutreachRuleTool,
  noteOutreachRuleCheckedTool,
];
