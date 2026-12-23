"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { applyPreset, changeRule, getRule, noteChecked, turnOffRule } from "@/lib/outbound/rules/store";
import { RULE_PAGE, RULES_COPY, regionName } from "@/lib/outbound/words";

/**
 * Run with `via: "screen"`, so the loosening side of a change (and turning a rule off) is a manager's here and
 * refused through a tool.
 */

export type RulesState = ActionState;

const said = (form: FormData, name: string): string => (form.has(name) ? String(form.get(name)).trim() : "");
const on = (form: FormData, name: string): boolean => form.get(name) === "on";
const number = (form: FormData, name: string, fallback: number): number => {
  const n = Number(form.get(name));
  return Number.isFinite(n) ? n : fallback;
};

function refresh(): void {
  revalidatePath("/settings/outreach", "layout");
}

export async function applyPresetAction(_prev: RulesState, form: FormData): Promise<RulesState> {
  try {
    const region = said(form, "region").toUpperCase();
    const done = await applyPreset(getDb(), await requireActionUser(), region, "screen");
    if (isRefused(done)) return done;
    refresh();
    return { notice: `${regionName(region)} is on, from its preset. Change it part by part on its page.` };
  } catch (err) {
    return actionError(err, "The rule could not be switched on. Try again.");
  }
}

export async function changeRuleAction(_prev: RulesState, form: FormData): Promise<RulesState> {
  try {
    const region = said(form, "region").toUpperCase() || "*";
    const by = await requireActionUser();
    const db = getDb();
    const was = await getRule(db, region);
    if (!was) return { error: RULES_COPY.notOn(region) };
    const kind = (name: "cold_named" | "cold_role" | "cold_individual", current: string): string => {
      const saidKind = said(form, name);
      return saidKind === current || ["opt_out", "role_relevant", "published_relevant", "ask_once", "consent", "never"].includes(saidKind) ? saidKind : current;
    };
    const monthsSaid = said(form, "enquired_months");
    const months = monthsSaid === "none" || !monthsSaid ? null : Number(monthsSaid);
    const next = {
      ...was.rule,
      electronic: {
        cold_named: kind("cold_named", was.rule.electronic.cold_named),
        cold_role: kind("cold_role", was.rule.electronic.cold_role),
        cold_individual: kind("cold_individual", was.rule.electronic.cold_individual),
        unknown_subscriber: said(form, "unknown_subscriber") === "as_individual" ? ("as_individual" as const) : ("as_corporate" as const),
        customer: said(form, "customer") === "not_allowed" ? ("not_allowed" as const) : ("allowed" as const),
        enquired_months: months !== null && Number.isFinite(months) && months >= 1 ? months : null,
      },
      tracking: said(form, "tracking") === "never" ? ("never" as const) : ("allowed" as const),
      must_carry: {
        ...was.rule.must_carry,
        postal_address: on(form, "postal_address"),
        contact_details: on(form, "contact_details"),
        source_line: on(form, "source_line"),
        objection_line: on(form, "objection_line"),
        privacy_link: on(form, "privacy_link"),
        ad_notice: said(form, "ad_notice") || null,
        consent_ask: said(form, "consent_ask") || null,
      },
      opt_out_days: Math.max(0, Math.min(60, Math.trunc(number(form, "opt_out_days", was.rule.opt_out_days)))),
    };
    const done = await changeRule(db, by, region, next, "screen", said(form, "note") || undefined);
    if (isRefused(done)) return done;
    refresh();
    return { notice: done.changed ? `Saved as version ${done.version}.` : "Nothing changed, so no version was made." };
  } catch (err) {
    return actionError(err, "The rule could not be changed. Try again.");
  }
}

export async function noteCheckedAction(_prev: RulesState, form: FormData): Promise<RulesState> {
  try {
    const region = said(form, "region").toUpperCase() || "*";
    const done = await noteChecked(getDb(), await requireActionUser(), region, { note: form.get("note"), libraryFileId: form.get("library_file_id") }, "screen");
    if (isRefused(done)) return done;
    refresh();
    return { notice: "The record is kept with the rule's versions." };
  } catch (err) {
    return actionError(err, "The note could not be saved. Try again.");
  }
}

export async function turnOffRuleAction(_prev: RulesState, form: FormData): Promise<RulesState> {
  try {
    const region = said(form, "region").toUpperCase();
    const done = await turnOffRule(getDb(), await requireActionUser(), region, "screen");
    if (isRefused(done)) return done;
    refresh();
    return { notice: RULE_PAGE.turnOffLine(region) };
  } catch (err) {
    return actionError(err, "The rule could not be turned off. Try again.");
  }
}
