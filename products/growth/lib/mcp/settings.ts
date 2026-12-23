import { isRefused } from "@/lib/access/manage";
import { activityPage, systemActor } from "@/lib/audit/read";
import { activitySentence } from "@/lib/audit/words";
import { canManage } from "@/lib/auth/require";
import { serviceGuide } from "@/lib/config/setup-facts";
import { HEAD } from "@/lib/brand/head";
import { COMPANY_NAME_MAX, companyName, ownCompanyName, renameCompany } from "@/lib/company/name";
import { getDb } from "@/lib/db/client";
import { CHOICES, chooseTracks } from "@/lib/home/choices";
import { nextStart, startSteps, type StartStep } from "@/lib/home/start";
import { settingsInAdmin } from "@/lib/settings/in-admin";
import { privacyWhere } from "@/lib/compliance/record";
import { answer, CHANGE, managersOnly, READ, refuse, type Tool } from "./kit";

/**
 * Settings' Workspace and Server parts over MCP, each for a person who can manage Growth, as the pages are: the company's name
 * (`get_company`, `set_company_name`, over `lib/company/name.ts`), the Activity log (`list_activity`, the page's own
 * read and sentences). While Foxden Admin holds the company's name, the change is refused with where it is made.
 */

const getCompany: Tool = {
  def: {
    name: "get_company",
    title: "Get the company",
    description:
      "Read the company's name, as Settings, Sending shows it: the company's name as the app shows it, the name kept here (null when none is set), " +
      "the longest name it keeps, and where the name is managed (here, or Foxden Admin while it is connected). For a " +
      "manager. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async (ctx) => {
    const denied = managersOnly(ctx);
    if (denied) return denied;
    const db = getDb();
    const admin = settingsInAdmin().company;
    return answer({
      name: await companyName(db),
      own_name: await ownCompanyName(db),
      max_length: COMPANY_NAME_MAX,
      managed_in: admin ? { where: "Foxden Admin", url: admin } : { where: HEAD.name },
    });
  },
};

const setCompanyName: Tool = {
  def: {
    name: "set_company_name",
    title: "Rename the company",
    description:
      "Rename the company, as Settings, Sending does: an empty name clears it. For a manager, while the app runs " +
      "alone: while Foxden Admin is connected it holds the name, and this is refused. The name is on every live page, form " +
      "and email, so while asks through a tool wait for a person (get_agent_hold) this is refused too: a person renames " +
      "on Settings, Sending. Returns { name, changed }.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", maxLength: COMPANY_NAME_MAX, description: "The company's name; empty clears it" } },
      required: ["name"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    if (typeof args.name !== "string") return refuse("name is required: the company's name, or an empty string to clear it.");
    const done = await renameCompany(getDb(), ctx.user, args.name, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ name: done.name, changed: done.changed });
  },
};

const listActivity: Tool = {
  def: {
    name: "list_activity",
    title: "List what changed (activity log)",
    description:
      "List what changed lately, as Settings, Activity log shows it: 100 changes at a time, newest first, each with when, " +
      "who (a person, an agent, Foxden Admin, or the app's own background work), the action key and what happened in " +
      "words. more says older entries exist: pass next_cursor back as cursor for them. about: compliance reads only the Privacy filter's " +
      "entries (people's requests, and changes to asking, keeping and consent), as Settings, Activity log shows them. " +
      "For a manager. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        cursor: { type: "string", description: "next_cursor from the previous page" },
        about: { type: "string", enum: ["compliance"], description: "Optional: compliance for the Privacy entries only: people's requests, and changes to asking, keeping and consent" },
      },
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const denied = managersOnly(ctx);
    if (denied) return denied;
    const { entries, more, next } = await activityPage(getDb(), { after: typeof args.cursor === "string" ? args.cursor : null, ...(args.about === "compliance" ? { where: privacyWhere() } : {}) });
    return answer({
      entries: entries.map((e) => ({
        id: e.id,
        at: e.at.toISOString(),
        actor: "system" in e.actor ? { name: systemActor(e.action), agent: false } : e.actor,
        action: e.action,
        what_happened: activitySentence(e),
      })),
      more,
      next_cursor: next,
    });
  },
};

function startRow(s: StartStep) {
  const detail = [s.detail, ...(s.connections ?? []).map((c) => c.finding)].filter(Boolean).join(" ");
  return { step: s.id, label: s.label, done: s.done, detail, page: s.href, optional: !!s.optional,
    ...(s.connections ? { connections: s.connections.map(({ status, checkedAt, finding, incompleteAt, askedAt, optional }) => ({ status, checkedAt, finding, incompleteAt, askedAt, optional: !!optional })) } : {}),
    ...(s.alternative ? { alternative: { label: s.alternative.label, page: s.alternative.href } } : {}) };
}

const getStartSteps: Tool = {
  def: {
    name: "get_start_steps",
    title: "Get the first steps on Home",
    description:
      "Read onboarding for the company's chosen work: email, social posts, outreach, ads, pages and forms, or listening. " +
      "Returns choices, selected tracks with progress, setup pages and dated connection checks, shared steps and over (Home has finished). " +
      "The email steps include company details, brand voice, mail, domain, sender, contacts and the first campaign. Managers can change the selection with set_start_tracks. Set include_services for all service requirements, provider comparisons and setup instructions. Changes nothing.",
    inputSchema: { type: "object", properties: {
      include_services: { type: "boolean", description: "Include every service with its configuration status and setup steps, even outside the selected tracks." },
    } },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const start = await startSteps(getDb(), ctx.user);
    const { steps, shared, tracks, over, lastRun } = start;
    return answer({
      ...(args.include_services === true ? { services: await serviceGuide(getDb(), canManage(ctx.user)) } : {}),
      over, lastRun, next: nextStart(start), steps: steps.map(startRow), choices: CHOICES, selected: tracks.map((t) => t.id),
      shared: shared.map(startRow), tracks: tracks.map((t) => ({ ...t, steps: t.steps.map(startRow) })),
    });
  },
};

const setStartTracks: Tool = {
  def: {
    name: "set_start_tracks",
    title: "Choose the first steps on Home",
    description: "For managers. Replace the company's onboarding choices on Home. Changes only which steps everyone sees, without configuring a service or sending anything.",
    inputSchema: {
      type: "object",
      properties: {
        tracks: { type: "array", items: { type: "string", enum: CHOICES.map((c) => c.id) }, minItems: 1, uniqueItems: true, description: "All choices to keep, by id from get_start_steps." },
      },
      required: ["tracks"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const result = await chooseTracks(getDb(), ctx.user, args.tracks);
    return "error" in result ? refuse(result.error) : answer(result);
  },
};

export const settingsTools: readonly Tool[] = [getCompany, setCompanyName, listActivity, getStartSteps, setStartTracks];
