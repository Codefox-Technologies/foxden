import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { capabilitiesFor, configLine, providerItem, type ConfigItem } from "@codefox/shared/contracts/config-state.ts";
import { canonicalSuiteFacts, suiteMembers } from "@codefox/shared/env/suite.ts";
import { configuredProviders, emailSignInConfig } from "@/config/env";
import { db } from "@/db/client";
import { loadStoredProviderKeys } from "@/modules/llm/keys";
import { loadSuiteReadiness } from "@/modules/llm/readiness";
import { readAppMirror, type AppMirror, type MirroredApp } from "@/modules/mirror/service";
import { productName } from "@/lib/workspace-products";

/**
 * The Setup page's facts: for each installed product, what is configured, what is missing, what the missing thing
 * turns off, and the exact fix. The product's own words never travel; it reports statuses
 * (`@codefox/shared/contracts/config-state.ts`) and the sentences come from that module's one catalogue.
 *
 * Reads the products' mirror endpoints, never on their request path (see `modules/mirror/service.ts`).
 */

export interface SetupLine {
  label: string;
  /**
   * ready: nothing to do. attention: something is off or half set. optional: an integration nobody has asked for
   * (Google, Microsoft not connected): shown with what it turns off, but it does not count as a thing to set up.
   */
  tone: "ready" | "attention" | "optional";
  state: string;
  /** What is switched off while it stays that way. Null when ready. */
  turnsOff: string | null;
  /** The exact key or command. Null when ready. */
  fix: string | null;
}

export interface SetupProduct {
  app: AppId;
  name: string;
  /** Why there is nothing to read ("Fennec did not answer: ..."), or null when its facts came back. */
  unavailable: string | null;
  /** How the product's mirror answered (null for Admin's own row): the bell tells "stopped answering" apart from "older version". */
  mirror: AppMirror["status"] | null;
  lines: SetupLine[];
}

const MIRRORED: readonly MirroredApp[] = ["recall", "fennec", "corsac", "pampas", "communications", "cape", "library"];
const nameOf = (app: AppId): string => productName(app);

function toLine(item: ConfigItem, override?: { fix?: string; turnsOff?: string }): SetupLine {
  return configLine(item, { app: "admin" as AppId, name: "Admin" }, override);
}

/**
 * Admin's way in: Google, Microsoft or a sign-in link by mail. With none of the three nobody can sign in, and the
 * installer's own address cannot either, so it is the line an operator should see first.
 */
function wayInLine(google: boolean, microsoft: boolean, mail: boolean): SetupLine {
  const ready = google || microsoft || mail;
  return toLine(
    { id: "signin", status: ready ? "ready" : "missing", ...(ready ? { via: "own" as const } : {}) },
    {
      turnsOff: "Nobody can sign in to this console, the installer's own address included, and the products on this box sign in through it",
      fix: "Set up Email on Server › Connections to send sign-in links by mail, or set up Google or Microsoft there to sign in with it",
    },
  );
}

/** Admin's own row: the gateway's provider key and the mail it sends sign-in links with. */
function adminProduct(providers: readonly string[]): SetupProduct {
  const facts = canonicalSuiteFacts("management", process.env);
  const items: SetupLine[] = [
    toLine(
      { id: "ai", status: providers.length ? "ready" : "missing", ...(providers.length ? { via: "own" as const } : {}) },
      {
        turnsOff: "AI is off for every product on this box, because they all reach their model through this gateway",
        fix: "Add a provider key under AI providers on the AI page",
      },
    ),
    wayInLine(
      providerItem("google", facts).status === "ready",
      providerItem("microsoft", facts).status === "ready",
      emailSignInConfig() !== null,
    ),
    toLine(
      { id: "email", status: emailSignInConfig() ? "ready" : "missing", ...(emailSignInConfig() ? { via: "own" as const } : {}) },
      { turnsOff: "Mail is off: Admin cannot send sign-in links, and nothing on this server can be emailed until it has a sender (Email on Server › Connections)" },
    ),
    // The same Google client and Entra registration the whole suite uses; here they sign people in and read the
    // Workspace or Microsoft 365 directory.
    ...(["google", "microsoft"] as const).map((id) => {
      return toLine(providerItem(id, facts), {
        turnsOff: `${id === "google" ? "Google Workspace" : "Microsoft 365"} sign-in and directory sync are off: nobody can sign in with it and its groups cannot grant product access`,
      });
    }),
  ];
  return { app: "management", name: "Admin", unavailable: null, mirror: null, lines: items };
}

/**
 * The tiers this gateway would refuse for each product: no key for the vendor its model routes to, or a model the
 * table does not know. The AI page's own readiness check (`modules/llm/readiness.ts`), so both pages say the same;
 * a switched-off product or a reached ceiling is that page's business, not setup. Optional tiers never count.
 */
async function unservedTiers(providers: readonly string[]): Promise<Map<AppId, string[]>> {
  const rows = await loadSuiteReadiness(db, providers).catch(() => []);
  return new Map(rows.map((r): [AppId, string[]] => [r.app, [...new Set(r.checks.flatMap((c) => (c.severity === "blocked" && c.tier ? [c.tier] : [])))]]));
}

/**
 * A product reports AI ready whenever it is wired to Admin, since it cannot see Admin's keys or routing. Admin can:
 * when its gateway would refuse the product's tiers, the line says so, with the fix on Admin's AI page.
 */
function honestAi(item: ConfigItem, unserved: readonly string[]): ConfigItem {
  if (item.id !== "ai" || item.status !== "ready" || unserved.length === 0) return item;
  return { id: "ai", status: "misconfigured", detail: `${unserved.join(" and ")} tier${unserved.length > 1 ? "s" : ""}` };
}

async function product(app: MirroredApp, unserved: readonly string[]): Promise<SetupProduct> {
  const mirror: AppMirror = await readAppMirror(app);
  const name = nameOf(app);
  if (mirror.status !== "ok") {
    return { app, name, unavailable: `Admin cannot read ${name}: ${mirror.detail ?? mirror.status.replace("_", " ")}.`, mirror: mirror.status, lines: [] };
  }
  if (!mirror.config) {
    return { app, name, unavailable: `${name} is running an older version that does not report its setup yet. Update it on Server › Products.`, mirror: mirror.status, lines: [] };
  }
  // Only what the product uses: a build from before a row was dropped (Cape's email, which it never sends) still reports it.
  const uses = capabilitiesFor(app);
  return { app, name, unavailable: null, mirror: mirror.status, lines: mirror.config.items.filter((raw) => uses.includes(raw.id)).map((raw) => {
    const i = honestAi(raw, unserved);
    return configLine(i, { app, name });
  }) };
}

/** The installed products: those `CODEFOX_SUITE` names, else every product Admin can place an origin for. */
export async function readSetup(env: Record<string, string | undefined> = process.env): Promise<SetupProduct[]> {
  const named = suiteMembers(env);
  const apps = MIRRORED.filter((app) => (named.size ? named.has(app) : Boolean(env[SUITE_APPS.find((a) => a.id === app)!.originEnvVar]?.trim() || env.CODEFOX_APEX?.trim())));
  const providers = configuredProviders(await loadStoredProviderKeys(db).catch(() => undefined));
  const unserved = await unservedTiers(providers);
  return [adminProduct(providers), ...(await Promise.all(apps.map((app) => product(app, unserved.get(app) ?? []))))];
}

// How many things are left to finish: one count, beside the list it counts (`./groups`).
export { setupProblemCount } from "./groups";
