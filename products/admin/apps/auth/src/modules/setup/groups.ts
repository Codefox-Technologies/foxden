import type { AppId } from "@codefox/shared/contracts/events.ts";
import { CAPABILITIES, groupConfigState, type ConfigGroups, type ConfigTask } from "@codefox/shared/contracts/config-state.ts";
import type { SetupLine, SetupProduct } from "@/modules/setup/service";

/** The same missing key in four products is one task naming the four. */
export type SetupTask = ConfigTask<AppId>;

type SetupGroups = ConfigGroups<AppId>;

/** The grouping is the suite's (`groupConfigState`), the same one `foxden services` draws. */
export function groupSetup(products: readonly SetupProduct[]): SetupGroups {
  return groupConfigState<AppId>(products);
}

const SHARED: readonly string[] = [CAPABILITIES.ai, CAPABILITIES.email, CAPABILITIES.google, CAPABILITIES.microsoft].map((words) => words.label);

/**
 * While Admin itself lacks a shared key, a product's own line about it takes Admin's, so the list has one
 * thing to finish. A product's line stands when Admin has the thing and the product does not, or has half of
 * it.
 */
export function sayOnce(products: readonly SetupProduct[]): SetupProduct[] {
  const admin = products.find((product) => product.app === "management");
  const missing = new Map<string, SetupLine>((admin?.lines ?? []).filter((line) => SHARED.includes(line.label) && line.tone !== "ready").map((line) => [line.label, line]));
  const same = (line: SetupLine) => { const said = missing.get(line.label); return said && said.tone === line.tone ? said : line; };
  return products.map((product) => ({ ...product, lines: product.lines.map(same) }));
}

/** The length of the To finish list, so Home, the banner and the list say the same number. */
export function setupProblemCount(products: readonly SetupProduct[]): number {
  return groupSetup(products).todo.length;
}
