/** Which apps an install is of (Phase 2, PRD §7 screen 1): named as words, with `--products` or `FOXDEN_PRODUCTS`, or
 * picked by the person (ask.ts). What a script names is validated in steps.ts's batch-report style, every problem at
 * once, exit 2. One rule is applied to all of them: two or more apps need one place for people and sign-in, so Admin
 * joins them; one picked alone gets it too where the server has room, and one a script names with `--products` is
 * exactly what it named. With nothing named, a script means Arctic alone, as it did in Phase 1.
 * `FOXDEN_DISABLED_PRODUCTS` (catalog.ts) takes products out of what is offered and accepted, saying which and why. */

import { ADMIN_APP_ID, canonicalProductId, disabledProducts, displayWord, plainName, productWords, productWordsHint, switchedOffLine } from "../../catalog.ts";
import { INSTALLABLE_IDS, NOT_INSTALLABLE, loadManifest } from "../../manifest/load.ts";
import type { BoxResources } from "../../sizing/engine.ts";
import { clackAsk, type Ask } from "../../term/ask.ts";
import type { Capabilities } from "../../term/capabilities.ts";
import { sentenceList } from "../../term/format.ts";
import { didYouMean } from "../../term/usage.ts";
import { askApps, nothingFits, tooSmall, withAdmin, type Room } from "./ask.ts";
import { NOTHING_INSTALLED, type InstalledOnBox } from "./capacity.ts";

/** The suite's identity plane. */
export const ADMIN_PRODUCT_ID = ADMIN_APP_ID;

interface SelectionOk {
  ok: true;
  /** Manifest ids, catalog order, Admin with them where the rule adds it. */
  ids: string[];
}

interface SelectionFail {
  ok: false;
  exitCode: number;
  message: string;
}

export type SelectionResult = SelectionOk | SelectionFail;

export interface SelectProductsInput {
  args: readonly string[];
  env: Record<string, string | undefined>;
  caps: Capabilities;
  /** What the server has; null where there is none yet and it will be sized for the apps. */
  box: BoxResources | null;
  /** What the box already runs (`readInstalled`): counted in, not offered, and a selection made only of it stops here. */
  installed?: InstalledOnBox;
  /** `--reapply`: the operator means to run over what is installed, so a selection of only that goes on. */
  reapply?: boolean;
  /** Somebody is there to pick. */
  person?: boolean;
  /** The apps were named as words, as somebody picks them. */
  picked?: boolean;
  ask?: Ask;
}

export function parseProductsFlag(args: readonly string[], env: Record<string, string | undefined>): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--products") return args[i + 1];
    if (arg?.startsWith("--products=")) return arg.slice("--products=".length);
  }
  return env.FOXDEN_PRODUCTS;
}

const ordered = (ids: readonly string[]): string[] => INSTALLABLE_IDS.filter((id) => ids.includes(id));

/** The stop for a selection made only of apps the server already runs: before sizing, with nothing written. */
function alreadyInstalled(ids: readonly string[], installed: InstalledOnBox): SelectionFail | null {
  if (ids.length === 0 || !ids.every((id) => installed.ids.includes(id))) return null;
  const one = ids.length === 1;
  return {
    ok: false,
    exitCode: 2,
    message:
      `foxden install: ${sentenceList(ids.map(plainName))} ${one ? "is" : "are"} already installed on this server.\n` +
      `  → foxden status${one ? ` ${displayWord(ids[0]!)}` : ""}   how ${one ? "it is" : "they are"} doing\n` +
      `  → foxden update${one ? ` ${displayWord(ids[0]!)}` : ""}   the newest version\n` +
      `  → foxden install ${one ? displayWord(ids[0]!) : "<app>"} --reapply   install it over itself, keeping what is there`,
  };
}

export async function resolveProducts(input: SelectProductsInput): Promise<SelectionResult> {
  // The install switch (catalog.ts): what this machine offers is INSTALLABLE_IDS less what it switches off.
  const off = disabledProducts(input.env);
  if ("error" in off) return { ok: false, exitCode: 2, message: off.error.replace(/^foxden:/, "foxden install:") };
  const offered = INSTALLABLE_IDS.filter((id) => !off.ids.includes(id));
  const switchedOff = (id: string) => `  ${switchedOffLine(`${loadManifest(id).title} (${id})`)}`;
  const installed = input.installed ?? NOTHING_INSTALLED;
  const room: Room | null = input.box === null ? null : { box: input.box, installed, noAdmin: off.ids.includes(ADMIN_PRODUCT_ID) };
  const joined = (ids: readonly string[]): string[] => ordered(room === null ? [...ids, ADMIN_PRODUCT_ID] : withAdmin(ids, room));
  const fresh = offered.filter((id) => id !== ADMIN_PRODUCT_ID && !installed.ids.includes(id));
  const pick = async (ticked?: readonly string[]): Promise<SelectionResult> => {
    const picked = await askApps({ ask: input.ask ?? clackAsk, caps: input.caps, offered: fresh, room, ...(ticked ? { ticked } : {}) });
    return picked === null ? { ok: false, exitCode: 130, message: "foxden install: stopped. Nothing was installed." } : { ok: true, ids: ordered(picked) };
  };

  const raw = parseProductsFlag(input.args, input.env);
  if (raw !== undefined) {
    const requested = raw.split(",").map((word) => canonicalProductId(word) ?? word.trim().toLowerCase()).filter((s) => s !== "");
    const unknown = requested.filter((id) => !offered.includes(id));
    if (requested.length === 0 || unknown.length > 0) {
      // The §4.2 batch-report style: every problem at once, exit 2.
      const problems =
        unknown.length > 0
          ? unknown.map((id) => {
              // operateOnly: foxden operates it, but init may not install it, a ruling, not a typo.
              if (NOT_INSTALLABLE.includes(id)) {
                return `  ${loadManifest(id).title} (${id}) is not installable with foxden install yet; foxden only operates an existing install`;
              }
              if (off.ids.includes(id)) return switchedOff(id);
              const near = didYouMean(id.trim().toLowerCase(), productWords());
              return `  unknown app "${id}"${near ? `; did you mean \`${near}\`?` : ""}`;
            })
          : ["  --products was given but names no app"];
      return {
        ok: false,
        exitCode: 2,
        message: [
          `foxden install: the app selection has ${problems.length} problem${problems.length === 1 ? "" : "s"}:`,
          ...problems,
          `Known apps: ${productWordsHint(offered)}.`,
          "Supply them as --products <a,b,…> or FOXDEN_PRODUCTS=<a,b,…>, then re-run.",
        ].join("\n"),
      };
    }
    const already = input.reapply ? null : alreadyInstalled(requested, installed);
    if (already !== null) return already;
    if (requested.length > 1 && !requested.includes(ADMIN_PRODUCT_ID) && off.ids.includes(ADMIN_PRODUCT_ID)) {
      const admin = loadManifest(ADMIN_PRODUCT_ID).name;
      return {
        ok: false,
        exitCode: 2,
        message: `foxden install: two or more apps share one sign-in, ${admin}, and it is off:\n  ${switchedOffLine(`${admin} (${ADMIN_PRODUCT_ID})`)}\nOr install one app at a time.`,
      };
    }
    if (input.picked === true) {
      const tooMany = input.person === true && room !== null && requested.every((id) => fresh.includes(id)) && tooSmall(requested, room) !== null;
      if (tooMany && nothingFits(fresh, room) === null) return pick(requested);
      return { ok: true, ids: joined(requested) };
    }
    return { ok: true, ids: ordered(requested.length === 1 ? requested : [...requested, ADMIN_PRODUCT_ID]) };
  }

  if (input.person !== true) {
    // Phase 1's meaning: no selection supplied non-interactively = Arctic alone, unless that is switched off.
    if (off.ids.includes("recall")) {
      return {
        ok: false,
        exitCode: 2,
        message: `foxden install: no --products given, and the default is off:\n${switchedOff("recall")}\nName what to install with --products <a,b,…> or FOXDEN_PRODUCTS=<a,b,…>.`,
      };
    }
    return { ok: true, ids: ["recall"] };
  }

  if (fresh.length === 0) return alreadyInstalled(installed.ids.filter((id) => offered.includes(id)), installed)!;
  const why = room === null ? null : nothingFits(fresh, room);
  return why === null ? pick() : { ok: false, exitCode: 1, message: `foxden install: ${why}` };
}
