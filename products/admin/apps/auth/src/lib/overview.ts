import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { buildName } from "@codefox/shared/updates/build-stamp.ts";
import type { MirrorBuild } from "@codefox/shared/contracts/mirror.ts";
import { identities, invitations, mcpApiKeys, mcpCallEvents } from "@/db/schema";
import type { DbOrTx } from "@/db/client";
import { fillDailySeries, usageByDay, usageTotals } from "@/modules/llm/queries";
import type { IntegrationView } from "@/lib/integrations";
import type { WorkspaceProduct } from "@/lib/workspace-products";
import { resourceTone, usedPercent, type ServerResources } from "@/lib/server-resources";

/** The window every "recent" figure on the home page counts: AI spend. */
export const OVERVIEW_DAYS = 30;

interface OverviewNumbers {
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
}

/** The AI requests of a window, split into the ones that were answered and the ones that were not. */
function answeredCalls(totals: { calls: number; succeededCalls: number }): { calls: number; failed: number } {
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
  const [people, pending, keys, totals, daily, tools] = await Promise.all([
    db
      .select({
        people: sql<number>`count(*) filter (where ${identities.kind} = 'person')::int`,
        agents: sql<number>`count(*) filter (where ${identities.kind} = 'agent')::int`,
        week: sql<number>`count(*) filter (where ${identities.kind} = 'person' and ${identities.lastLoginAt} > now() - interval '7 days')::int`,
      })
      .from(identities)
      .where(eq(identities.status, "active")),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(invitations)
      .where(and(isNull(invitations.acceptedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, sql`now()`))),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(mcpApiKeys)
      .where(and(eq(mcpApiKeys.resource, "suite"), isNull(mcpApiKeys.revokedAt))),
    usageTotals(db, { windowDays: OVERVIEW_DAYS }),
    usageByDay(db, { windowDays: 13 }),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(mcpCallEvents)
      .where(sql`${mcpCallEvents.startedAt} > now() - interval '24 hours'`),
  ]);

  return {
    people: people[0]?.people ?? 0,
    agents: people[0]?.agents ?? 0,
    signedInThisWeek: people[0]?.week ?? 0,
    invitations: pending[0]?.total ?? 0,
    assistantConnected: (keys[0]?.total ?? 0) > 0,
    ai: { ...answeredCalls(totals), costMicroUsd: totals.costMicroUsd, daily: fillDailySeries(daily, 13).map((day) => day.calls) },
    // Every product's record, as the Assistants page counts them, so the two figures agree.
    assistantCalls: tools[0]?.total ?? 0,
  };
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

interface AttentionInput {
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
      href: "/products",
      action: "Check connection",
      restart: { app: product.id, name: product.name },
    });
  }
  const disk = usedPercent(input.server.diskUsed, input.server.diskTotal);
  if (resourceTone(disk) !== "plain") {
    items.push({ id: "disk", tone: resourceTone(disk) === "danger" ? "danger" : "warning", title: `The server's disk is ${disk}% full`, detail: "Backups and updates need free space. Free some, or move to a larger disk.", href: "/server/system", action: "See server" });
  }
  const memory = usedPercent(input.server.memoryUsed, input.server.memoryTotal);
  if (resourceTone(memory) !== "plain") {
    items.push({ id: "memory", tone: resourceTone(memory) === "danger" ? "danger" : "warning", title: `The server's memory is ${memory}% in use`, detail: "Products slow down or restart when memory runs out.", href: "/server/system", action: "See server" });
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
    items.push({ id: "integrations", tone: "warning", title: `${unwired} ${unwired === 1 ? "connection" : "connections"} between your apps ${unwired === 1 ? "needs" : "need"} a step`, detail: "Your apps do more together once these are finished.", href: "/server/connections#links", action: "See how they connect" });
  }
  if (input.needsAi && input.providers !== null && input.providers.length === 0) {
    items.push({ id: "ai", tone: "info", title: "AI features are off", detail: "Add an AI provider key to turn on summaries, drafting and assistants in your products.", href: "/usage#providers", action: input.canWrite ? "Add a key" : "See AI" });
  }
  if (input.invitations > 0) {
    items.push({ id: "invitations", tone: "info", title: `${input.invitations} ${input.invitations === 1 ? "invitation is" : "invitations are"} waiting to be accepted`, detail: "Each link works once. Withdraw one from People.", href: "/people#invited", action: "See invitations" });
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
  /** Whether a copy of every backup leaves this server. Null or left out while Admin cannot ask the server, and so is the step. */
  backupsLeave?: boolean | null;
}): StartStep[] {
  const steps: StartStep[] = [];
  if (input.company !== undefined) {
    steps.push({ id: "company", label: "Name your company", detail: "Its name and logo appear in every product, on emails and on documents.", href: "/settings/company", done: companyNamed(input.company) });
  }
  steps.push(
    // On Connections, where each way in is a form: the Sign-in page says which are on.
    { id: "sign-in", label: "Choose how people sign in", detail: "Google, Microsoft or an email link, for every product at once.", href: "/server/connections", done: input.signIn.length > 0 },
    ...(input.mail === undefined ? [] : [{ id: "email", label: "Set your email sender", detail: "The address invitations, sign-in links and each product's own messages come from.", href: "/server/connections#email", done: input.mail }]),
    { id: "products", label: "Check your products are connected", detail: "Each product you installed should answer Admin.", href: "/products", done: input.products.length > 0 && input.products.every((product) => product.state === "connected") },
    { id: "team", label: "Invite your team", detail: "Choose the products each person can use.", href: "/people?invite", done: input.people > 1 || input.invitations > 0 },
  );
  if (input.needsAi) {
    steps.push({ id: "ai", label: "Turn on AI", detail: "One provider key serves every product, with limits you set.", href: "/usage#providers", done: (input.providers?.length ?? 0) > 0 });
  }
  if (input.backupsLeave !== undefined && input.backupsLeave !== null) {
    steps.push({ id: "backups", label: "Keep backups somewhere else too", detail: "Every product is backed up here each night. A copy in a bucket of yours survives losing this server.", href: "/server/backups", done: input.backupsLeave });
  }
  steps.push({ id: "assistant", label: "Connect your assistant", detail: "One connection lets Claude or another assistant work across your products.", href: "/connections", done: input.assistantConnected });
  return steps;
}

/** The things that need a person which a step of the checklist already asks for, by the item's id. */
const ASKED_BY: Readonly<Record<string, string>> = { "sign-in": "sign-in", ai: "ai", "backups-offsite": "backups" };

/** Backups run each night, so a server this new has not had its turn yet. After it, a missing one is a fault. */
const FIRST_NIGHT_MS = 36 * 60 * 60 * 1000;

/**
 * What Home says needs a person while the checklist is on the page: only what is wrong and is not a step still to do.
 * A server installed ten minutes ago has no way to sign in and no backup yet, and two red alerts about it stood above
 * the welcome that leads to both. How many things are left to set up, and which products could do more
 * together, are counts of mostly the same steps: Home says them once the checklist has left.
 *
 * A product with no backup is hidden for the first night only, never by the step about a second copy: a company of one
 * stays on the checklist for good, and must still be told that its backups do not run.
 */
export function besideSteps(items: readonly AttentionItem[], steps: readonly StartStep[], since: Date | null, now = Date.now()): AttentionItem[] {
  const firstNight = since !== null && now - since.getTime() < FIRST_NIGHT_MS;
  const open = new Set(steps.filter((step) => !step.done).map((step) => step.id));
  return items.filter((item) => item.tone !== "info" && item.id !== "setup" && item.id !== "integrations" && !(item.id === "backups-missing" && firstNight) && !open.has(ASKED_BY[item.id] ?? ""));
}

/** The step to do next: the first one not done, in order. Null when the list is finished. */
export function nextStep(steps: readonly StartStep[]): StartStep | null {
  return steps.find((step) => !step.done) ?? null;
}
