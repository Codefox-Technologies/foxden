/** The wizard's product step (Phase 2, PRD §7 screen 1): which products go on this box.
 * §4.2: `--products crm,admin` / `FOXDEN_PRODUCTS=crm,admin`, validated in steps.ts's batch-report style (every
 * problem at once, exit 2). With neither given, non-interactive keeps Phase 1's meaning (Arctic alone) so existing
 * automations do not shift; interactive gets the catalog multiselect with a per-row fit verdict.
 * Two rules, stated out loud rather than applied silently:
 *  - Admin auto-select: two or more products need one identity plane, so `management` joins at ≥2, and the wizard says so.
 *  - Arctic joins the shared proxy in combined selections. The plan validates
 *    existing topology and measured capacity before mutation.
 * `FOXDEN_DISABLED_PRODUCTS` (catalog.ts) takes products out of what is offered and accepted, saying which and why. */

import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import { MOTION } from "../../term/motion.ts";
import { ADMIN_APP_ID, adminPairable, canonicalProductId, catalog, disabledProducts, productWords, productWordsHint, switchedOffLine, type Family } from "../../catalog.ts";
import { didYouMean } from "../../term/usage.ts";
import { defaultStreams } from "../../term/streams.ts";
import { INSTALLABLE_IDS, NOT_INSTALLABLE, loadManifest } from "../../manifest/load.ts";
import type { Manifest } from "../../manifest/schema.ts";
import type { Capabilities } from "../../term/capabilities.ts";
import { assessProduct, assessSelection, fitLabel, smallestTier, type BoxResources } from "../../sizing/engine.ts";
import { dot, paint, columns as gridColumns, type Role } from "../../term/render.ts";
import { fitMeterWidth, meter } from "../../term/meter.ts";
import { productPrompt } from "./product-prompt.ts";

/** The suite's identity plane: auto-selected at ≥2 products. */
export const ADMIN_PRODUCT_ID = ADMIN_APP_ID;

/** Arctic is the one pairable product that is never offered Admin: it runs its own directory onboarding. */
const OWN_DIRECTORY: readonly string[] = ["recall"];

/** Alone, these get people in only through their own sign-in; Admin is what imports a directory. They are the
 * products `init` pairs with Admin (`adminPairable`, derived from the suite's feed) bar `OWN_DIRECTORY`, so a product
 * that gains a pairing gains this offer with it.
 * Admin is the gate (product owner): picked alone on a terminal, the wizard adds Admin beside it and
 * says so, with no question. A script that names one product still gets exactly what it named, with the one line
 * saying how to add Admin, so no existing automation shifts under it. */
export function adminHinted(id: string): boolean {
  return Object.hasOwn(adminPairable(), id) && !OWN_DIRECTORY.includes(id);
}

/** The one line a scripted lone install gets, and what a terminal is told as Admin joins. */
export const ADMIN_HINT = "  Foxden Admin is recommended beside it: one sign-in for your people, imported from Microsoft 365 or Google Workspace. Add it with --products <product>,admin.";
export function adminJoins(id: string): string {
  return `  + ${loadManifest(ADMIN_PRODUCT_ID).name} added: the suite's front door, where you set up sign-in, people and ${loadManifest(id).name}`;
}
/** What a terminal is told, under the bars and again on Enter, when the server has no room for Admin beside a lone pick. */
export function adminLeftOut(id: string): string {
  return `  ${loadManifest(id).name} goes on alone: this server has no room for Foxden Admin beside it.`;
}

/** Admin is the gate where the server has room for it: a lone pick of a product Admin pairs with takes Admin along
 * when the two fit together. When they do not (Corsac and Admin need 8 GB; a 4 GB server has room for one), the
 * product goes on alone, as a script naming it would, and the picker says so before Enter. The bars and the outcome
 * read this one function, so the screen never shows one product and installs two (launch test). */
export function lonePick(
  ids: readonly string[],
  box: BoxResources,
  off: readonly string[] = [],
): { ids: string[]; withAdmin: boolean; adminLeftOut: boolean } {
  const lone = ids.length === 1 ? ids[0]! : null;
  if (lone === null || !adminHinted(lone) || off.includes(ADMIN_PRODUCT_ID)) return { ids: [...ids], withAdmin: false, adminLeftOut: false };
  const pair = INSTALLABLE_IDS.filter((id) => id === lone || id === ADMIN_PRODUCT_ID);
  if (assessSelection(pair.map((id) => loadManifest(id)), box).verdict === "refuse") {
    return { ids: [lone], withAdmin: false, adminLeftOut: true };
  }
  return { ids: pair, withAdmin: true, adminLeftOut: false };
}

export interface CatalogRow {
  id: string;
  name: string;
  /** `name  vcpu · ramGb · diskGb  <fit>` against THIS box. */
  label: string;
  hint: string;
  /** The catalog's family: the group the row is shown under. */
  family: Family;
}

/** The group headings, in the order `foxden list` prints them. */
export const FAMILY_TITLES: ReadonlyArray<{ family: Family; title: string }> = [
  { family: "den", title: "The den: what your people open" },
  { family: "machine", title: "The machine: what runs underneath" },
];

/** Rows as clack's grouped options, one group per family. Exported so a test can prove the grouping without a terminal. */
export function groupedRows(rows: readonly CatalogRow[]): Record<string, Array<{ value: string; label: string; hint: string }>> {
  const groups: Record<string, Array<{ value: string; label: string; hint: string }>> = {};
  for (const { family, title } of FAMILY_TITLES) {
    const members = rows.filter((r) => r.family === family);
    if (members.length > 0) groups[title] = members.map((r) => ({ value: r.id, label: r.label, hint: r.hint }));
  }
  return groups;
}

export interface SelectionOk {
  ok: true;
  /** Manifest ids, catalog order, admin auto-select already applied. */
  ids: string[];
  /** Set when the admin auto-select rule added `management`. */
  adminAutoAdded: boolean;
}

export interface SelectionFail {
  ok: false;
  exitCode: number;
  message: string;
}

export type SelectionResult = SelectionOk | SelectionFail;

export interface SelectProductsInput {
  args: readonly string[];
  env: Record<string, string | undefined>;
  caps: Capabilities;
  box: BoxResources;
  /** Test seam: defaults to the clack multiselect. */
  prompt?: (rows: CatalogRow[]) => Promise<string[] | symbol>;
  /** The wizard's visible lines (auto-select reason, footer) land here. */
  note?: (line: string) => void;
  /** The caller's `motion(caps, argv, env)`, gating the budget's first-draw reveal. Default: allowed. */
  motion?: boolean;
}

export function parseProductsFlag(args: readonly string[], env: Record<string, string | undefined>): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--products") return args[i + 1];
    if (arg?.startsWith("--products=")) return arg.slice("--products=".length);
  }
  return env.FOXDEN_PRODUCTS;
}

/** The alias table lives in catalog.ts: `--products`, `--product` and `foxden list` take the same words. */
function canonical(raw: string): string {
  return canonicalProductId(raw) ?? raw.trim().toLowerCase();
}

/** Catalog rows in manifest order, each judged standalone against the box. */
export function catalogRows(box: BoxResources, ids: readonly string[] = INSTALLABLE_IDS, unicode = true): CatalogRow[] {
  const families = new Map(catalog().map((e) => [e.id, e.family]));
  return ids.map((id) => {
    const manifest = loadManifest(id);
    const tier = smallestTier(manifest);
    const fit = fitLabel(assessProduct(manifest, box), unicode);
    return {
      id,
      name: manifest.name,
      label: `${manifest.name}  ${tier.vcpu} vCPU · ${tier.ramGb} GB RAM · ${tier.diskGb} GB disk  ${fit}`,
      // What it is for, in the suite's own words ("Calls and contact centre"): the manifest id ("communications") is
      // not a word a person picking products knows (launch test).
      hint: id === ADMIN_PRODUCT_ID ? "added with two or more, or one (not Arctic) if it fits" : (SUITE_APPS.find((a) => a.id === id)?.tagline ?? manifest.name),
      family: families.get(id) ?? "den",
    };
  });
}

/** `selected N of M · X vCPU of Y · X GB RAM of Y · X GB disk of Y`. */
export function selectionFooter(manifests: readonly Manifest[], box: BoxResources, catalogSize: number): string {
  const { totals } = assessSelection(manifests, box);
  const of = (used: number, have: number | null, unit: string) =>
    have === null ? `${used} ${unit}` : `${used} ${unit} of ${Math.round(have)}`;
  return [
    `selected ${manifests.length} of ${catalogSize}`,
    of(totals.vcpu, box.vcpu, "vCPU"),
    of(totals.ramGb, box.ramGb, "GB RAM"),
    of(totals.diskGb, box.freeDiskGb, "GB disk"),
  ].join(" · ");
}

/** The admin auto-select rule as a pure function: catalog order, duplicates dropped, `management` added at ≥2.
 * Separate from `applyRules` because the LIVE budget applies it too: ticking two products commits three products' worth. */
export function withAdminRule(ids: readonly string[]): { ids: string[]; adminAutoAdded: boolean } {
  const ordered = INSTALLABLE_IDS.filter((id) => ids.includes(id));
  if (ordered.length >= 2 && !ordered.includes(ADMIN_PRODUCT_ID)) {
    return { ids: INSTALLABLE_IDS.filter((id) => ordered.includes(id) || id === ADMIN_PRODUCT_ID), adminAutoAdded: true };
  }
  return { ids: ordered, adminAutoAdded: false };
}

/** Past this share of a dimension the bar turns amber, before it turns red at full. */
const BUDGET_WARN_FRACTION = 0.8;

/** The meters' one animation (UX plan §6 step 3, M2): the FIRST draw fills from empty over this long, eased, and
 * never again: a later toggle snaps. Belongs in `MOTION` next time that table is opened. */
export const BUDGET_REVEAL_MS = MOTION.budgetRevealMs;

/** Ease-out: fast off the mark, settling into the value, `t` in [0, 1]. */
export function budgetReveal(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - (1 - c) ** 3;
}

/** What the CURRENT tick-list commits of the whole box, as three labelled meters: the line the per-row `fitLabel`
 * verdicts cannot give, since four rows can all say `✓ fits` over nine tenths of the machine. Admin auto-select is
 * applied first, so the totals are what will be installed rather than what was ticked. A wrapped bar reads as two
 * bars, so a terminal too narrow for one whole gets `selectionFooter`'s one-liner instead of a shaved meter. */
export function selectionBudget(
  ids: readonly string[],
  box: BoxResources,
  caps: Capabilities,
  catalogSize: number,
  /** How much of each meter is drawn (1 = the value; the first draw passes `budgetReveal(elapsed / BUDGET_REVEAL_MS)`).
   * Numbers and colour always read the true value. */
  reveal = 1,
  /** The install switch's list: Admin switched off is never counted in for a lone pick. */
  off: readonly string[] = [],
): string[] {
  const lone = lonePick(ids, box, off);
  const { ids: full, adminAutoAdded: ruleAdded } = withAdminRule(lone.ids);
  const adminAutoAdded = ruleAdded || lone.withAdmin;
  if (full.length === 0) {
    return [paint(caps, `committed  nothing yet (space to select)`, "dim")];
  }

  const manifests = full.map((id) => loadManifest(id));
  const { totals } = assessSelection(manifests, box);

  const dims: ReadonlyArray<{ label: string; used: number; have: number | null; unit: string }> = [
    { label: "vCPU", used: totals.vcpu, have: box.vcpu, unit: "" },
    { label: "RAM", used: totals.ramGb, have: box.ramGb, unit: " GB" },
    { label: "disk", used: totals.diskGb, have: box.freeDiskGb, unit: " GB" },
  ];

  // A box that would not answer `nproc` has nothing to draw a fraction against; `assessSelection` also declines to judge it.
  if (dims.some((d) => d.have === null)) {
    return [selectionFooter(manifests, box, catalogSize)];
  }

  const numbers = dims.map((d) => `${Math.round(d.used)} of ${Math.round(d.have!)}${d.unit}`);
  const labelWidth = Math.max(...dims.map((d) => d.label.length));
  const numberWidth = Math.max(...numbers.map((n) => n.length));
  // 2 indent + label + 2 gap + 2 gap + numbers is what the row spends on text.
  const width = fitMeterWidth(caps, 2 + labelWidth + 2 + 2 + numberWidth);
  if (width === 0) return [selectionFooter(manifests, box, catalogSize)];

  const head =
    `committed  ${full.length} of ${catalogSize} products` +
    (adminAutoAdded ? ` ${dot(caps)} ${loadManifest(ADMIN_PRODUCT_ID).name} added` : "");

  const rows = dims.map((d, i) => {
    const fraction = d.have! > 0 ? d.used / d.have! : 1;
    const role: Role = fraction >= 1 ? "error" : fraction >= BUDGET_WARN_FRACTION ? "warn" : "ok";
    return [`  ${d.label}`, meter(caps, fraction * reveal, role, width), paint(caps, numbers[i]!, role)];
  });

  const leftOut = lone.adminLeftOut ? [paint(caps, adminLeftOut(lone.ids[0]!).trim(), "warn")] : [];
  return [paint(caps, head, "heading"), ...gridColumns(rows, caps.columns), ...leftOut];
}

/** The two selection rules, applied to an already-validated id list. `off` is the install switch: Admin joining a
 * selection it switches off is refused, not installed anyway. */
function applyRules(ids: string[], noteLine: (line: string) => void, off: readonly string[] = [], asked = false): SelectionResult {
  const { ids: ordered, adminAutoAdded } = withAdminRule(ids);
  if (adminAutoAdded && off.includes(ADMIN_PRODUCT_ID)) {
    const admin = loadManifest(ADMIN_PRODUCT_ID).name;
    return {
      ok: false,
      exitCode: 2,
      message: `foxden init: two or more products share one sign-in, ${admin}, and it is off:\n  ${switchedOffLine(`${admin} (${ADMIN_PRODUCT_ID})`)}\nOr install one product at a time.`,
    };
  }
  if (adminAutoAdded) {
    noteLine(`  + ${loadManifest(ADMIN_PRODUCT_ID).name} added (identity for the products above)`);
  }
  // Asked on the terminal already: a "no" is an answer, not something to repeat.
  if (!asked && ordered.length === 1 && adminHinted(ordered[0]!)) {
    noteLine(ADMIN_HINT);
  }

  const shared = ordered.filter((id) => loadManifest(id).ingress.mode === "shared");
  if (ordered.includes("recall") && shared.length > 0) {
    noteLine("  Arctic uses the shared proxy. Existing standalone installations require an explicit migration.");
  }

  return { ok: true, ids: ordered, adminAutoAdded };
}

export async function resolveProducts(input: SelectProductsInput): Promise<SelectionResult> {
  const noteLine = input.note ?? ((line: string) => defaultStreams().err(`${line}\n`));

  // The install switch (catalog.ts): what this machine offers is INSTALLABLE_IDS less what it switches off.
  const off = disabledProducts(input.env);
  if ("error" in off) return { ok: false, exitCode: 2, message: off.error.replace(/^foxden:/, "foxden init:") };
  const offered = INSTALLABLE_IDS.filter((id) => !off.ids.includes(id));
  const switchedOff = (id: string) => `  ${switchedOffLine(`${loadManifest(id).name} (${id})`)}`;

  const raw = parseProductsFlag(input.args, input.env);

  if (raw !== undefined) {
    const requested = raw.split(",").map(canonical).filter((s) => s !== "");
    const unknown = requested.filter((id) => !offered.includes(id));
    if (requested.length === 0 || unknown.length > 0) {
      // The §4.2 batch-report style: every problem at once, exit 2.
      const problems =
        unknown.length > 0
          ? unknown.map((id) => {
              // operateOnly: foxden operates it, but init may not install it, a ruling, not a typo.
              if (NOT_INSTALLABLE.includes(id)) {
                return `  ${loadManifest(id).name} (${id}) is not installable with foxden init yet; foxden only operates an existing install`;
              }
              if (off.ids.includes(id)) return switchedOff(id);
              const near = didYouMean(id.trim().toLowerCase(), productWords());
              return `  unknown product "${id}"${near ? `; did you mean \`${near}\`?` : ""}`;
            })
          : ["  --products was given but names no product"];
      return {
        ok: false,
        exitCode: 2,
        message: [
          `foxden init: the product selection has ${problems.length} problem${problems.length === 1 ? "" : "s"}:`,
          ...problems,
          `Known products: ${productWordsHint(offered)}.`,
          "Supply them as --products <a,b,…> or FOXDEN_PRODUCTS=<a,b,…>, then re-run.",
        ].join("\n"),
      };
    }
    return applyRules(requested, noteLine, off.ids);
  }

  if (!input.caps.interactive) {
    // Phase 1's meaning: no selection supplied non-interactively = Arctic alone, unless that is switched off.
    if (off.ids.includes("recall")) {
      return {
        ok: false,
        exitCode: 2,
        message: `foxden init: no --products given, and the default is off:\n${switchedOff("recall")}\nName what to install with --products <a,b,…> or FOXDEN_PRODUCTS=<a,b,…>.`,
      };
    }
    return { ok: true, ids: ["recall"], adminAutoAdded: false };
  }

  const rows = catalogRows(input.box, offered, input.caps.unicode);
  // Grouped, not flat: the den and the machine are the catalog's own families (§8.2), and the identity plane reads as
  // itself under its own heading rather than as one more row: auto-select rule stated in the hint.
  const promptFn =
    input.prompt ??
    ((r: CatalogRow[]) =>
      productPrompt({
        options: groupedRows(r),
        budget: (picked, reveal) => selectionBudget(picked, input.box, input.caps, r.length, reveal, off.ids),
        caps: input.caps,
        message: "Which products go on this box?  (space to select · enter to continue)",
        ...(input.motion !== undefined ? { motion: input.motion } : {}),
      }));

  const picked = await promptFn(rows);
  if (typeof picked === "symbol") {
    return { ok: false, exitCode: 130, message: "foxden init: cancelled; nothing has been applied." };
  }

  // Admin is the gate (product owner): a product picked alone on a terminal gets Foxden Admin with it,
  // said and not asked, where the server has room for both (`lonePick`, which the bars above drew from). It is where
  // the suite is set up from: sign-in, people, the company's name and brand.
  const lone = lonePick(picked.map(canonical), input.box, off.ids);
  if (lone.withAdmin) noteLine(adminJoins(lone.ids.find((id) => id !== ADMIN_PRODUCT_ID)!));
  if (lone.adminLeftOut) noteLine(adminLeftOut(lone.ids[0]!));
  const result = applyRules(lone.ids, noteLine, off.ids, lone.withAdmin || lone.adminLeftOut);
  if (result.ok) {
    const manifests = result.ids.map((id) => loadManifest(id));
    noteLine(`  ${selectionFooter(manifests, input.box, rows.length)}`);
  }
  return result;
}
