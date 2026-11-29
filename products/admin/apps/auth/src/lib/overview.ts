import { and, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { buildName } from "@codefox/shared/updates/build-stamp.ts";
import type { MirrorBuild } from "@codefox/shared/contracts/mirror.ts";
import { appGrants, authCodes, identities, invitations, mcpApiKeys, mcpCallEvents, suiteEvents } from "@/db/schema";
import type { DbOrTx } from "@/db/client";
import { fillDailySeries, usageByApp, usageByDay, usageTotals } from "@/modules/llm/queries";
import type { IntegrationView } from "@/lib/integrations";
import type { WorkspaceProduct } from "@/lib/workspace-products";
import { resourceTone, usedPercent, type ServerResources } from "@/lib/server-resources";

/** The window every "recent" figure on the home page counts: sign-ins and AI spend. */
export const OVERVIEW_DAYS = 30;

/** What Admin itself knows about one product's use: nothing here is asked of the product. */
export interface ProductUse {
  /** People and agents holding a live grant. */
  access: number;
  /** People who signed in to it through Admin in the window. A product keeps its own sessions, so this is sign-ins, not visits. */
  signedIn: number;
  aiCalls: number;
  aiCostMicroUsd: number;
  /** Tool calls by assistants in the last day. */
  assistantCalls: number;
}

export interface OverviewNumbers {
  people: number;
  agents: number;
  /** People who signed in to anything in the last seven days. */
  signedInThisWeek: number;
  invitations: number;
  /** Whether anyone holds a live key to the assistant gateway. */
  assistantConnected: boolean;
  /**
   * `calls` are the AI requests that were answered. `failed` are the ones that were not (a wrong key, a provider
   * error, one that never finished): they are said beside the figure, never counted in it, so "1 AI call" cannot
   * mean a request a provider turned away (a made-up key, one refused request, "1 AI call").
   */
  ai: { calls: number; failed: number; costMicroUsd: number; daily: number[] };
  /** Tool calls by assistants through the gateway in the last 24 hours, the gateway's own tools included. */
  assistantCalls: number;
  byApp: Partial<Record<AppId, ProductUse>>;
}

const EMPTY_USE: ProductUse = { access: 0, signedIn: 0, aiCalls: 0, aiCostMicroUsd: 0, assistantCalls: 0 };

export function productUse(numbers: OverviewNumbers, app: AppId): ProductUse {
  return numbers.byApp[app] ?? EMPTY_USE;
}

/** The AI requests of a window, split into the ones that were answered and the ones that were not. */
export function answeredCalls(totals: { calls: number; succeededCalls: number }): { calls: number; failed: number } {
  return { calls: totals.succeededCalls, failed: Math.max(0, totals.calls - totals.succeededCalls) };
}

/** What the AI figure says under its amount: the answered requests, and the others only when there are some. */
export function aiCallsLine(ai: { calls: number; failed: number }): string {
  const answered = `${ai.calls.toLocaleString("en-GB")} AI call${ai.calls === 1 ? "" : "s"}`;
  return ai.failed > 0 ? `${answered} · ${ai.failed.toLocaleString("en-GB")} did not go through` : answered;
}

/**
 * Who is here, in the one set every screen counts (`lib/headcount.ts`): people and agents who are not suspended,
 * apart. Home's People figure, the People badge and the People table all say this, so they never disagree.
 */
export async function activeHeadcount(db: DbOrTx): Promise<{ people: number; agents: number }> {
  const [row] = await db
    .select({
      people: sql<number>`count(*) filter (where ${identities.kind} = 'person')::int`,
      agents: sql<number>`count(*) filter (where ${identities.kind} = 'agent')::int`,
    })
    .from(identities)
    .where(eq(identities.status, "active"));
  return { people: row?.people ?? 0, agents: row?.agents ?? 0 };
}

/** Every count the home page shows, in one round of queries. */
export async function loadOverviewNumbers(db: DbOrTx): Promise<OverviewNumbers> {
  const windowStart = sql`now() - (${OVERVIEW_DAYS}::int * interval '1 day')`;
  const [people, grants, signIns, pending, keys, totals, perApp, daily, tools] = await Promise.all([
    db
      .select({
        people: sql<number>`count(*) filter (where ${identities.kind} = 'person')::int`,
        agents: sql<number>`count(*) filter (where ${identities.kind} = 'agent')::int`,
        week: sql<number>`count(*) filter (where ${identities.kind} = 'person' and ${identities.lastLoginAt} > now() - interval '7 days')::int`,
      })
      .from(identities)
      .where(eq(identities.status, "active")),
    db
      .select({ app: appGrants.app, total: sql<number>`count(*)::int` })
      .from(appGrants)
      .innerJoin(identities, eq(appGrants.identityId, identities.id))
      .where(and(isNull(appGrants.revokedAt), eq(identities.status, "active")))
      .groupBy(appGrants.app),
    db
      .select({ app: authCodes.app, total: sql<number>`count(distinct ${authCodes.identityId})::int` })
      .from(authCodes)
      .where(and(isNotNull(authCodes.consumedAt), gt(authCodes.consumedAt, windowStart)))
      .groupBy(authCodes.app),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(invitations)
      .where(and(isNull(invitations.acceptedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, sql`now()`))),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(mcpApiKeys)
      .where(and(eq(mcpApiKeys.resource, "suite"), isNull(mcpApiKeys.revokedAt))),
    usageTotals(db, { windowDays: OVERVIEW_DAYS }),
    usageByApp(db, { windowDays: OVERVIEW_DAYS }),
    usageByDay(db, { windowDays: 13 }),
    db
      .select({ app: mcpCallEvents.app, total: sql<number>`count(*)::int` })
      .from(mcpCallEvents)
      .where(sql`${mcpCallEvents.startedAt} > now() - interval '24 hours'`)
      .groupBy(mcpCallEvents.app),
  ]);

  const byApp: Partial<Record<AppId, ProductUse>> = {};
  const at = (app: AppId) => (byApp[app] ??= { ...EMPTY_USE });
  for (const row of grants) at(row.app).access = row.total;
  for (const row of signIns) at(row.app).signedIn = row.total;
  for (const row of perApp) Object.assign(at(row.app), { aiCalls: row.calls, aiCostMicroUsd: row.costMicroUsd });
  for (const row of tools) at(row.app as AppId).assistantCalls = row.total;

  return {
    people: people[0]?.people ?? 0,
    agents: people[0]?.agents ?? 0,
    signedInThisWeek: people[0]?.week ?? 0,
    invitations: pending[0]?.total ?? 0,
    assistantConnected: (keys[0]?.total ?? 0) > 0,
    ai: { ...answeredCalls(totals), costMicroUsd: totals.costMicroUsd, daily: fillDailySeries(daily, 13).map((day) => day.calls) },
    // The gateway's own row, not the sum: each call through it is also reported by the product that ran it.
    // Every product's record, as the Assistants page counts them, so the two figures agree.
    assistantCalls: tools.reduce((sum, row) => sum + row.total, 0),
    byApp,
  };
}

/** How far back the business figures look. Admin keeps a product's events for seven days (`EVENT_RETENTION_DAYS`). */
export const BUSINESS_DAYS = 7;

/**
 * What the company did, as its products told Admin: the suite's events (`contracts/suite-events.ts`), counted. Each
 * is one thing that happened in one product, written there in the transaction it happened in, so these are the
 * products' own figures and not an estimate. A figure is shown only for a product that is installed.
 */
export const BUSINESS_FIGURES: readonly { type: string; app: AppId; label: string; one: string; many: string }[] = [
  { type: "fennec.lead.created", app: "fennec", label: "New leads", one: "lead", many: "leads" },
  { type: "fennec.deal.stage_changed", app: "fennec", label: "Deals moved", one: "stage change", many: "stage changes" },
  { type: "arctic.meeting.ended", app: "recall", label: "Meetings held", one: "meeting", many: "meetings" },
  { type: "cape.call.ended", app: "cape", label: "Calls made", one: "call", many: "calls" },
  { type: "corsac.document.completed", app: "corsac", label: "Documents completed", one: "document", many: "documents" },
];

export interface BusinessFigure {
  type: string;
  app: AppId;
  label: string;
  unit: string;
  total: number;
  /** One count a day, oldest first, today last. */
  daily: number[];
}

/** Count rows per event type and day into the figures, zero days included. Pure, so the shape is tested without a database. */
export function businessFigures(rows: readonly { type: string; day: string; total: number }[], installed: readonly AppId[], today: Date = new Date()): BusinessFigure[] {
  const days = Array.from({ length: BUSINESS_DAYS }, (_, index) => {
    const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - (BUSINESS_DAYS - 1 - index)));
    return day.toISOString().slice(0, 10);
  });
  return BUSINESS_FIGURES.filter((figure) => installed.includes(figure.app)).map((figure) => {
    const daily = days.map((day) => rows.find((row) => row.type === figure.type && row.day === day)?.total ?? 0);
    const total = daily.reduce((sum, n) => sum + n, 0);
    return { type: figure.type, app: figure.app, label: figure.label, unit: total === 1 ? figure.one : figure.many, total, daily };
  });
}

export async function loadBusinessWeek(db: DbOrTx, installed: readonly AppId[]): Promise<BusinessFigure[]> {
  const rows = await db
    .select({
      type: suiteEvents.type,
      day: sql<string>`to_char(${suiteEvents.occurredAt} at time zone 'UTC', 'YYYY-MM-DD')`,
      total: sql<number>`count(*)::int`,
    })
    .from(suiteEvents)
    .where(sql`${suiteEvents.occurredAt} > now() - (${BUSINESS_DAYS}::int * interval '1 day')`)
    .groupBy(suiteEvents.type, sql`2`);
  return businessFigures(rows, installed);
}

/** "Version 0.2.0.139", "Build 42", or null from a product that does not say. */
export function buildLabel(build: MirrorBuild | null): string | null {
  if (!build) return null;
  const name = buildName({ release: build.release, build: build.number, version: build.sha, builtAt: null });
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : null;
}

/** One thing on the home page that needs a person, with the one place to deal with it. */
export interface AttentionItem {
  id: string;
  tone: "danger" | "warning" | "info";
  title: string;
  detail: string;
  href: string;
  action: string;
  /** A product that is not answering: Home offers its Restart beside the link, where the server offers it. */
  restart?: { app: string; name: string };
}

export interface AttentionInput {
  products: readonly WorkspaceProduct[];
  integrations: readonly IntegrationView[];
  setupProblems: number;
  signIn: readonly string[];
  /** Configured AI providers; null when they could not be read. */
  providers: readonly string[] | null;
  /** Whether any installed product has AI features. */
  needsAi: boolean;
  server: ServerResources;
  invitations: number;
  canWrite: boolean;
  /**
   * What the server said about its backups, when Admin can ask it (`modules/server-control`): the products with no
   * backup at all, and the ones whose backups stay on this server only. Left out while server actions are off.
   */
  backups?: { missing: readonly string[]; onsiteOnly: readonly string[] } | null;
}

/**
 * Everything that needs a person, most urgent first: what is broken, then what is half set up, then what is waiting.
 * The home page shows this list in place of a card per subsystem, so a quiet workspace shows one calm line.
 */
export function attentionItems(input: AttentionInput): AttentionItem[] {
  const items: AttentionItem[] = [];
  const down = input.products.filter((product) => product.state === "attention");
  for (const product of down) {
    items.push({
      id: `product-${product.id}`,
      tone: "danger",
      title: `${product.name} is not answering`,
      detail: product.mirror?.status === "unreachable" ? "Admin could not reach it. Check that it is running." : "Its connection to Admin is incomplete.",
      href: "/#products",
      action: "Check connection",
      restart: { app: product.id, name: product.name },
    });
  }
  const disk = usedPercent(input.server.diskUsed, input.server.diskTotal);
  if (resourceTone(disk) !== "plain") {
    items.push({ id: "disk", tone: resourceTone(disk) === "danger" ? "danger" : "warning", title: `The server's disk is ${disk}% full`, detail: "Backups and updates need free space. Free some, or move to a larger disk.", href: "/#server", action: "See server" });
  }
  const memory = usedPercent(input.server.memoryUsed, input.server.memoryTotal);
  if (resourceTone(memory) !== "plain") {
    items.push({ id: "memory", tone: resourceTone(memory) === "danger" ? "danger" : "warning", title: `The server's memory is ${memory}% in use`, detail: "Products slow down or restart when memory runs out.", href: "/#server", action: "See server" });
  }
  if (input.signIn.length === 0) {
    items.push({ id: "sign-in", tone: "danger", title: "No way to sign in is set up", detail: "Set up Google, Microsoft or email links before you sign out.", href: "/server/connections", action: "Set up sign-in" });
  }
  // Data nobody could put back is the next thing after people who cannot get in.
  if (input.backups && input.backups.missing.length > 0) {
    const n = input.backups.missing.length;
    items.push({ id: "backups-missing", tone: "danger", title: `${n} ${n === 1 ? "product has" : "products have"} no backup`, detail: "If this server were lost today, that data could not be put back.", href: "/server/backups", action: "Back up now" });
  } else if (input.backups && input.backups.onsiteOnly.length > 0) {
    items.push({ id: "backups-offsite", tone: "warning", title: "Backups are kept on this server only", detail: "A copy somewhere else is what survives losing the server itself.", href: "/server/backups", action: "See backups" });
  }
  // A product that is down is already named above; count what is left so the two never say the same thing twice.
  const setup = Math.max(0, input.setupProblems - down.length);
  if (setup > 0) {
    items.push({ id: "setup", tone: "warning", title: `${setup} ${setup === 1 ? "thing" : "things"} to set up`, detail: "See what is missing, what it turns off and how to fix it.", href: "/products#to-finish", action: "Open Products" });
  }
  const unwired = input.integrations.filter((item) => item.state === "off" || item.state === "step").length;
  if (unwired > 0) {
    items.push({ id: "integrations", tone: "warning", title: `${unwired} ${unwired === 1 ? "connection" : "connections"} between products ${unwired === 1 ? "needs" : "need"} a step`, detail: "Your products can do more together once these are finished.", href: "/products#links", action: "See how they connect" });
  }
  if (input.needsAi && input.providers !== null && input.providers.length === 0) {
    items.push({ id: "ai", tone: "info", title: "AI features are off", detail: "Add an AI provider key to turn on summaries, drafting and assistants in your products.", href: "/usage#providers", action: input.canWrite ? "Add a key" : "See AI" });
  }
  if (input.invitations > 0) {
    items.push({ id: "invitations", tone: "info", title: `${input.invitations} ${input.invitations === 1 ? "invitation is" : "invitations are"} waiting to be accepted`, detail: "Each link works once. Withdraw one from Invitations.", href: "/invitations", action: "See invitations" });
  }
  return items;
}

/** The first-run checklist: what a new workspace does once, in the order that makes each next step possible. */
export interface StartStep {
  id: string;
  label: string;
  detail: string;
  href: string;
  done: boolean;
}

/**
 * A workspace that still wears the name it was created with. The home organization is named after its email domain
 * (or "Home organization" with none) until somebody types the company's name, so that name is the one fact that says
 * nobody has yet.
 */
export function companyNamed(org: { name: string; domain: string | null } | null): boolean {
  if (!org) return false;
  const name = org.name.trim().toLowerCase();
  return name !== "" && name !== "home organization" && name !== (org.domain ?? "").trim().toLowerCase();
}

/**
 * Whether the workspace is still being set up: no way to sign in, or nobody but its first owner and nobody invited.
 * The checklist leaves Home once this is false, and the guide strip leaves every page with it.
 */
export function stillStarting(input: { signIn: readonly string[]; people: number; invitations: number }): boolean {
  return input.signIn.length === 0 || (input.people <= 1 && input.invitations === 0);
}

export function startSteps(input: {
  /** The home organization, for the first step. Left out, the step is too (a caller with no organization to name). */
  company?: { name: string; domain: string | null } | null;
  signIn: readonly string[];
  products: readonly WorkspaceProduct[];
  people: number;
  invitations: number;
  providers: readonly string[] | null;
  needsAi: boolean;
  assistantConnected: boolean;
  /** Whether an email sender is set. Left out by a caller that cannot tell, and the step is left out with it. */
  mail?: boolean;
}): StartStep[] {
  const steps: StartStep[] = [];
  if (input.company !== undefined) {
    steps.push({ id: "company", label: "Name your company", detail: "Its name and logo appear in every product, on emails and on documents.", href: "/settings/company", done: companyNamed(input.company) });
  }
  steps.push(
    // On Connections, where each way in is a form: the Sign-in page says which are on.
    { id: "sign-in", label: "Choose how people sign in", detail: "Google, Microsoft or an email link, for every product at once.", href: "/server/connections", done: input.signIn.length > 0 },
    ...(input.mail === undefined ? [] : [{ id: "email", label: "Set your email sender", detail: "The address invitations, sign-in links and each product's own messages come from.", href: "/server/connections#email", done: input.mail }]),
    { id: "products", label: "Check your products are connected", detail: "Each product you installed should answer Admin.", href: "/#products", done: input.products.length > 0 && input.products.every((product) => product.state === "connected") },
    { id: "team", label: "Invite your team", detail: "Choose the products each person can use.", href: "/invitations", done: input.people > 1 || input.invitations > 0 },
  );
  if (input.needsAi) {
    steps.push({ id: "ai", label: "Turn on AI", detail: "One provider key serves every product, with limits you set.", href: "/usage#providers", done: (input.providers?.length ?? 0) > 0 });
  }
  steps.push({ id: "assistant", label: "Connect your assistant", detail: "One connection lets Claude or another assistant work across your products.", href: "/connections", done: input.assistantConnected });
  return steps;
}

/** The step to do next: the first one not done, in order. Null when the list is finished. */
export function nextStep(steps: readonly StartStep[]): StartStep | null {
  return steps.find((step) => !step.done) ?? null;
}
