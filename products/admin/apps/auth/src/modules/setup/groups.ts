import type { AppId } from "@codefox/shared/contracts/events.ts";
import { groupConfigState, type ConfigGroups, type ConfigTask } from "@codefox/shared/contracts/config-state.ts";
import type { SetupProduct } from "@/modules/setup/service";

/** One thing to do, said once: the same missing key in four products is one task naming the four. */
export type SetupTask = ConfigTask<AppId>;

export type SetupGroups = ConfigGroups<AppId>;

/**
 * Turn the per-product report into the order a person acts in. The grouping is the suite's
 * (`groupConfigState`), the same one `foxden services` draws.
 */
export function groupSetup(products: readonly SetupProduct[]): SetupGroups {
  return groupConfigState<AppId>(products);
}

/**
 * How many things are left to finish: the length of the To finish list, so Home, the Products banner and the list
 * itself always say the same number. One missing key in four products is one thing to finish, not four.
 */
export function setupProblemCount(products: readonly SetupProduct[]): number {
  return groupSetup(products).todo.length;
}
