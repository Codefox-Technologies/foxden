import { originFor } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { capabilitiesFor, configLine, providerItem, type ConfigItem } from "@codefox/shared/contracts/config-state.ts";
import { canonicalSuiteFacts, suiteMembers } from "@codefox/shared/env/suite.ts";
import { configuredProviders, emailSignInConfig } from "@/config/env";
import { db } from "@/db/client";
import { loadStoredProviderKeys } from "@/modules/llm/keys";
import { loadSuiteReadiness } from "@/modules/llm/readiness";
import { readAppMirror, type AppMirror, type MirroredApp } from "@/modules/mirror/service";
import { presentHere } from "@/lib/console-apps";
import { productName } from "@/lib/workspace-products";
import { sayOnce } from "./groups";

/**
 * The product reports statuses only; the sentences come from the one catalogue in
 * `@codefox/shared/contracts/config-state.ts`. Reads the products' mirrors, never on their request path.
 */

export interface SetupLine {
  label: string;
  /** `optional`: an integration nobody has asked for, which does not count as a thing to set up. */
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
  /** Null for Admin's own row. The bell tells "stopped answering" apart from "older version". */
  mirror: AppMirror["status"] | null;
  lines: SetupLine[];
}

const MIRRORED: readonly MirroredApp[] = [
  "recall", "fennec", "corsac", "pampas", "communications", "cape", "library",
  "growth",
  "sechura",
];
const nameOf = (app: AppId): string => productName(app);

function toLine(item: ConfigItem, override?: { fix?: string; turnsOff?: string }): SetupLine {
  return configLine(item, { app: "admin" as AppId, name: "Admin" }, override);
}

/** With none of the three nobody can sign in, so it is the line an operator should see first. */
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

function adminProduct(providers: readonly string[]): SetupProduct {
  const facts = canonicalSuiteFacts("management", process.env);
  const items: SetupLine[] = [
    toLine(
      { id: "ai", status: providers.length ? "ready" : "missing", ...(providers.length ? { via: "own" as const } : {}) },
      {
        turnsOff: "AI is off in every product, because they all reach their model through Admin",
        fix: "Add a provider key on the AI page",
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
    // The clients the whole suite uses; here they sign people in and read the directory.
    ...(["google", "microsoft"] as const).map((id) => {
      return toLine(providerItem(id, facts), {
        turnsOff: `${id === "google" ? "Google Workspace" : "Microsoft 365"} is off: nobody can sign in with it, be brought in from it, or connect a calendar or mailbox`,
      });
    }),
  ];
  return { app: "management", name: "Admin", unavailable: null, mirror: null, lines: items };
}

/**
 * The AI page's own check (`modules/llm/readiness.ts`), so both pages say the same. A switched-off product or
 * a reached ceiling is that page's business, not setup. Optional tiers never count.
 */
async function unservedTiers(providers: readonly string[]): Promise<Map<AppId, string[]>> {
  const rows = await loadSuiteReadiness(db, providers).catch(() => []);
  return new Map(rows.map((r): [AppId, string[]] => [r.app, [...new Set(r.checks.flatMap((c) => (c.severity === "blocked" && c.tier ? [c.tier] : [])))]]));
}

/**
 * A product reports AI ready whenever it is wired to Admin, since it cannot see Admin's keys or routing. Admin
 * can, so the line says when its gateway would refuse.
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
  // An old build may still report something its product no longer uses.
  const uses = capabilitiesFor(app);
  return { app, name, unavailable: null, mirror: mirror.status, lines: mirror.config.items.filter((raw) => uses.includes(raw.id)).map((raw) => {
    const i = honestAi(raw, unserved);
    return configLine(i, { app, name });
  }) };
}

/**
 * Those `CODEFOX_SUITE` names, else every product `originFor` places: an apex alone lists no product it does not
 * place (`fromApex: false`).
 */
export function setupApps(env: Record<string, string | undefined> = process.env): MirroredApp[] {
  const named = suiteMembers(env);
  return MIRRORED.filter((app) => (named.size ? named.has(app) && presentHere(app, env) : originFor(app, env) !== null));
}

export async function readSetup(env: Record<string, string | undefined> = process.env): Promise<SetupProduct[]> {
  const apps = setupApps(env);
  const providers = configuredProviders(await loadStoredProviderKeys(db).catch(() => undefined));
  const unserved = await unservedTiers(providers);
  return sayOnce([adminProduct(providers), ...(await Promise.all(apps.map((app) => product(app, unserved.get(app) ?? []))))]);
}

export { setupProblemCount } from "./groups";
