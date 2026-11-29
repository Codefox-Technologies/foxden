/**
 * What each installed product has configured, as the suite's one model answers it: `contracts/config-state.ts`, the
 * same `configStateFromEnv` a product's own `/api/admin/mirror` runs and Admin's Setup page reads. The CLI reads each
 * product's `.env` off the box and hands it to that function; it keeps no verdict, sentence or fix of its own (every
 * word comes from `CAPABILITIES` and `describeConfigItem`, never a copy).
 *
 * Pure: values in, statuses out. A value is never returned, only a status, a source and a key name.
 */
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import {
  CAPABILITIES,
  configLine,
  configStateFromEnv,
  describeConfigItem,
  groupConfigState,
  type CapabilityId,
  type ConfigItem,
  type ConfigTask,
} from "@codefox/shared/contracts/config-state.ts";
import type { Capabilities } from "./term/capabilities.ts";
import { asciify, columns, paint, symbol, wrap } from "./term/render.ts";

/** A config-state item with its plain words beside it: `label`, `state`, `off` and `fix` are `describeConfigItem`'s. */
export type CapabilityRow = ConfigItem & ReturnType<typeof describeConfigItem>;

export interface ProductCapabilities {
  product: { id: string; name: string };
  items: CapabilityRow[];
}

/** One product's view, or null for an id the registry does not know (a manifest with no suite row has no model). */
export function capabilitiesOf(
  product: { id: string; name: string },
  env: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): ProductCapabilities | null {
  if (!SUITE_APPS.some((a) => a.id === product.id)) return null;
  const values: Record<string, string> = env instanceof Map ? Object.fromEntries(env) : { ...(env as Record<string, string>) };
  const { items } = configStateFromEnv(product.id as AppId, values, values.CODEFOX_AUTH_FEED_SECRET);
  return { product, items: items.map((item) => ({ ...item, ...describeConfigItem(item) })) };
}

/** The capabilities `foxden suite` and the install hand-over summarise: the optional ones (sign-in and links have their own steps). */
const SUMMARY: readonly CapabilityId[] = ["ai", "email", "calls", "google", "microsoft"];

/** What a finished install says about the shared settings: what is on, and what is optional and off. */
export interface SettingsSummary {
  on: string[];
  off: Array<{ id: CapabilityId; label: string; fix: string }>;
}

/** On when any product that uses a capability has it ready; off, with the model's fix, when none does. */
export function summariseCapabilities(views: readonly ProductCapabilities[]): SettingsSummary {
  const out: SettingsSummary = { on: [], off: [] };
  for (const id of SUMMARY) {
    const rows = views.flatMap((v) => v.items.filter((i) => i.id === id));
    if (rows.length === 0) continue;
    if (rows.some((r) => r.status === "ready")) out.on.push(CAPABILITIES[id].label);
    else out.off.push({ id, label: CAPABILITIES[id].label, fix: CAPABILITIES[id].fix });
  }
  return out;
}

const STATUS_ROLE = { ready: "ok", missing: "warn", misconfigured: "error" } as const;

/** "Email, for Fennec, Corsac and Pampas": the task's label, then the products it holds back. */
function taskHead(task: ConfigTask): string {
  const names = task.products;
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? "");
  return `${task.label}, for ${list}`;
}

/**
 * What is wrong first, as Admin's Setup page says it: "N to finish", one block per task naming its products (the same
 * missing key in four products is one task), what is optional and off, then one count of what is set up. The grid of
 * every product and capability, ready ones included, is reference detail behind `all`.
 */
export function capabilityLines(views: readonly ProductCapabilities[], caps: Capabilities, all = false): string[] {
  const width = Math.max(40, caps.columns - 2);
  const groups = groupConfigState(views.map((v) => ({ app: v.product.id, name: v.product.name, lines: v.items.map((row) => configLine(row, { app: v.product.id as AppId, name: v.product.name })) })));
  const lines: string[] = [];
  const block = (task: ConfigTask, role: "warn" | "dim") => {
    lines.push("");
    for (const l of wrap(asciify(caps, `${taskHead(task)}: ${task.state}`), width)) lines.push(paint(caps, `  ${l}`, role === "warn" ? "heading" : "dim"));
    if (task.turnsOff) for (const l of wrap(asciify(caps, task.turnsOff), width - 2)) lines.push(paint(caps, `    ${l}`, "dim"));
    if (task.fix) for (const l of wrap(asciify(caps, `→ ${task.fix}`), width - 4)) lines.push(paint(caps, `    ${l}`, "dim"));
  };
  lines.push(groups.todo.length === 0 ? "  Nothing to finish" : paint(caps, `  ${groups.todo.length} to finish`, "warn"));
  for (const task of groups.todo) block(task, "warn");
  if (groups.optional.length > 0) {
    lines.push("");
    lines.push(paint(caps, "  Optional, nothing is wrong without these", "dim"));
    for (const task of groups.optional) block(task, "dim");
  }
  const rows = views.flatMap((v) => v.items);
  lines.push("");
  lines.push(paint(caps, `  ${rows.filter((r) => r.status === "ready").length} of ${rows.length} settings are set up`, "dim"));
  if (!all) return lines;

  const grid = views.flatMap((v) =>
    v.items.map((i) => [
      paint(caps, v.product.name, "dim"),
      asciify(caps, i.label),
      paint(caps, `${symbol(caps, i.status === "ready" ? "ok" : i.status === "missing" ? "warn" : "fail")} ${i.status}`, STATUS_ROLE[i.status]),
      asciify(caps, i.state),
    ]),
  );
  return [...lines, "", ...columns(grid, width, true).map((l) => `  ${l}`)];
}
