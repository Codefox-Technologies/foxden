import { principalUses } from "@/lib/config/principals";
import { parseTemplateFile } from "@/lib/templates/package";
import projectsFile from "./client-projects/template.json";
import projectsSample from "./client-projects/fixtures.json";
import ordersFile from "./orders-fulfilment/template.json";
import ordersSample from "./orders-fulfilment/fixtures.json";
import requestsFile from "./requests-approvals/template.json";
import requestsSample from "./requests-approvals/fixtures.json";
import serviceFile from "./service-jobs/template.json";
import serviceSample from "./service-jobs/fixtures.json";
import clientOnboardingFile from "./client-onboarding/template.json";
import clientOnboardingSample from "./client-onboarding/fixtures.json";
import projectTrackerFile from "./project-tracker/template.json";
import projectTrackerSample from "./project-tracker/fixtures.json";
import productRoadmapFile from "./product-roadmap/template.json";
import productRoadmapSample from "./product-roadmap/fixtures.json";
import sprintsBugsFile from "./sprints-bugs/template.json";
import sprintsBugsSample from "./sprints-bugs/fixtures.json";
import hiringPipelineFile from "./hiring-pipeline/template.json";
import hiringPipelineSample from "./hiring-pipeline/fixtures.json";
import employeeOnboardingFile from "./employee-onboarding/template.json";
import employeeOnboardingSample from "./employee-onboarding/fixtures.json";
import itHelpdeskFile from "./it-helpdesk/template.json";
import itHelpdeskSample from "./it-helpdesk/fixtures.json";
import assetInventoryFile from "./asset-inventory/template.json";
import assetInventorySample from "./asset-inventory/fixtures.json";
import vendorManagementFile from "./vendor-management/template.json";
import vendorManagementSample from "./vendor-management/fixtures.json";
import eventPlanningFile from "./event-planning/template.json";
import eventPlanningSample from "./event-planning/fixtures.json";
import okrsGoalsFile from "./okrs-goals/template.json";
import okrsGoalsSample from "./okrs-goals/fixtures.json";
import budgetExpensesFile from "./budget-expenses/template.json";
import budgetExpensesSample from "./budget-expenses/fixtures.json";
import serviceDeskFile from "./service-desk/template.json";
import serviceDeskSample from "./service-desk/fixtures.json";
import recruitingFile from "./recruiting-onboarding/template.json";
import recruitingSample from "./recruiting-onboarding/fixtures.json";
import procurementFile from "./procurement/template.json";
import procurementSample from "./procurement/fixtures.json";
import { momentFor } from "@/lib/suite-events/moments";
import { categoryName, type TemplateLook } from "@/lib/templates/look";
import type { Fixtures } from "./sample";

/**
 * Each is `templates/<dir>/template.json`, installed through lib/templates/install.ts like any other, and its
 * synthetic `fixtures.json`.
 */
export interface BundledTemplate {
  dir: string;
  key: string;
  name: string;
  version: string;
  description: string;
  file: unknown;
  fixtures: Fixtures;
  /** The teams it routes work to, by the key it names them with: an install maps each to one of the workspace's. */
  teams: string[];
  counts: TemplateCounts;
  /** The description's first sentence when the package names none. */
  summary: string;
  look: TemplateLook;
  /**
   * A Solution: its sample records wait until its policies and automations are approved (they stamp accounts,
   * start SLAs, need its portal). A Starter loads them as it installs.
   */
  deep: boolean;
  /**
   * A Solution is many connected boards with flows, policies and a portal; a Starter is one job on a board or
   * two.
   */
  tier: "solution" | "starter";
}

export interface TemplateCounts {
  boards: number; views: number; automations: number; dashboards: number;
  portal?: number; sla?: number; approvals?: number; documents?: number;
}

/** The four business packages' files predate the gallery fields. */
const DEEP_LOOK: Record<string, TemplateLook> = {
  projects: { category: "projects", icon: "folder", colour: "plum" },
  service: { category: "operations", icon: "wrench", colour: "teal" },
  orders: { category: "operations", icon: "package", colour: "clay" },
  requests: { category: "management", icon: "clipboard", colour: "sky" },
};

const DEEP_SUMMARY: Record<string, string> = {
  projects: "Client work with phases, milestones, time against budget, change requests and a client portal.",
  service: "Field service: assets, agreements, jobs, visits, dispatch, SLAs and charges, with a client portal.",
  orders: "Orders with lines, credit holds, partial fulfilments and invoices, and order KPIs.",
  requests: "Purchases, expenses, leave and access requests, each with its form and approval policy.",
};

const firstSentence = (s: string) => (/^.*?[.!?](\s|$)/.exec(s)?.[0] ?? s).trim();

function bundle(dir: string, file: unknown, fixtures: unknown, tier: "solution" | "starter" = "starter"): BundledTemplate {
  const deep = tier === "solution";
  const { meta, file: core } = parseTemplateFile(file);
  for (const a of core.automations ?? []) {
    const t = (a.definition as { trigger: { kind: string; source?: string; event?: string } }).trigger;
    if (t.kind === "suite.event" && !momentFor(t.source, t.event)) throw new Error(`templates/${dir}: "${a.key}" starts from ${t.source}.${t.event}, which Sechura never hears, so it would never run.`);
  }
  const look = DEEP_LOOK[meta.key] ?? { category: meta.category ?? "projects", icon: meta.icon ?? "grid", colour: meta.colour ?? "plum" };
  return {
    summary: meta.summary ?? DEEP_SUMMARY[meta.key] ?? firstSentence(meta.description ?? ""), look, deep, tier,
    dir, key: meta.key, name: meta.name, version: meta.version, description: meta.description ?? "", file, fixtures: fixtures as Fixtures,
    teams: principalUses(core).filter((u) => u.kind === "team").map((u) => u.ref).sort(),
    counts: {
      boards: core.boards?.length ?? 0, views: (core.boards ?? []).reduce((n, b) => n + (b.views?.length ?? 0), 0),
      automations: core.automations?.length ?? 0, dashboards: core.dashboards?.length ?? 0,
      portal: (file as { portal?: unknown[] }).portal?.length ?? 0, sla: core.slaPolicies?.length ?? 0, approvals: core.approvalPolicies?.length ?? 0, documents: core.documentTemplates?.length ?? 0,
    },
  };
}

let cache: BundledTemplate[] | null = null;

export function bundledTemplates(): BundledTemplate[] {
  cache ??= [
    bundle("client-projects", projectsFile, projectsSample, "solution"),
    bundle("service-jobs", serviceFile, serviceSample, "solution"),
    bundle("orders-fulfilment", ordersFile, ordersSample, "solution"),
    bundle("requests-approvals", requestsFile, requestsSample, "solution"),
    bundle("service-desk", serviceDeskFile, serviceDeskSample, "solution"),
    bundle("recruiting-onboarding", recruitingFile, recruitingSample, "solution"),
    bundle("procurement", procurementFile, procurementSample, "solution"),
    bundle("client-onboarding", clientOnboardingFile, clientOnboardingSample),
    bundle("project-tracker", projectTrackerFile, projectTrackerSample),
    bundle("product-roadmap", productRoadmapFile, productRoadmapSample),
    bundle("sprints-bugs", sprintsBugsFile, sprintsBugsSample),
    bundle("hiring-pipeline", hiringPipelineFile, hiringPipelineSample),
    bundle("employee-onboarding", employeeOnboardingFile, employeeOnboardingSample),
    bundle("it-helpdesk", itHelpdeskFile, itHelpdeskSample),
    bundle("asset-inventory", assetInventoryFile, assetInventorySample),
    bundle("vendor-management", vendorManagementFile, vendorManagementSample),
    bundle("event-planning", eventPlanningFile, eventPlanningSample),
    bundle("okrs-goals", okrsGoalsFile, okrsGoalsSample),
    bundle("budget-expenses", budgetExpensesFile, budgetExpensesSample),
  ];
  return cache;
}

export const bundledTemplate = (key: string): BundledTemplate | undefined => bundledTemplates().find((t) => t.key === key);

/** In the order they are offered. */
export const FEATURED_TEMPLATES = ["projects", "desk", "tracker", "orders", "service", "requests"];
export const featuredTemplates = (n = FEATURED_TEMPLATES.length): BundledTemplate[] =>
  FEATURED_TEMPLATES.slice(0, n).map((k) => bundledTemplate(k)).filter((t): t is BundledTemplate => !!t);

export function stageColours(t: BundledTemplate): string[] {
  const types = (t.file as { types?: Array<{ fields?: Array<{ type: string; stages?: Array<{ colour?: string }> }> }> }).types ?? [];
  const status = types[0]?.fields?.find((f) => f.type === "status");
  return (status?.stages ?? []).map((s) => s.colour ?? "grey").filter((c) => c !== "grey").slice(0, 3);
}

export { categoryName };

export const roleLabel = (team: string): string => team.charAt(0).toUpperCase() + team.slice(1).replace(/_/g, " ");
