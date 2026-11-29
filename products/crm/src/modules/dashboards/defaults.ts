/**
 * Which dashboard /dashboard opens (Bastian's PRD, section 6: a user
 * chooses a dashboard as their default, and Fennec ships one so nobody starts
 * from an empty page). Pure, so the order is tested without a database; the
 * service reads the facts and the page redirects.
 *
 * 1. `?view=overview` is the built-in, asked for by name (the switcher's
 *    link, and every link the built-in page makes to itself).
 * 2. The person's own default, while they can still see it.
 * 3. The workspace's default, while they can still see it: one narrowed to
 *    private keeps opening for its owner and falls back for everyone else,
 *    and admins follow one narrowed to admins-level. The Sales cycle
 *    dashboard (`sales_cycle`) can be it, which every viewer sees.
 * 4. Otherwise the built-in Sales overview, a neutral starter, so nobody
 *    starts from an empty page (configuration plan, Day 3, REP-02: the Sales
 *    cycle dashboard was the fallback in code; an instance that opened it
 *    keeps it as its default_dashboard row, migration 0166).
 *
 * Null is the built-in.
 */

/** A chosen default as the service found it: null when none is set or the row is gone. */
export interface DefaultChoice {
  id: string;
  /** Whether the person opening /dashboard may see it now. */
  visible: boolean;
}

export function openingDashboard(input: {
  view: string | undefined;
  mine: DefaultChoice | null;
  workspace: DefaultChoice | null;
}): string | null {
  if (input.view === "overview") return null;
  if (input.mine?.visible) return input.mine.id;
  if (input.workspace?.visible) return input.workspace.id;
  return null;
}

/** What set_default_dashboard and the menu send to clear a choice; ?view= names the built-in by it. */
export const BUILT_IN = "overview";

/**
 * The defaults Done writes when an admin changes "Save for" on a dashboard
 * that opens by default (Corwin): Everyone makes it the team's default;
 * Just me makes it the admin's own and takes it off the team, which goes back
 * to the built-in. Each is one set_default_dashboard call, in order.
 */
export function defaultScopeWrites(dashboardId: string, from: "me" | "everyone", to: "me" | "everyone"): Array<{ dashboardId: string; scope: "me" | "everyone" }> {
  if (from === to) return [];
  if (to === "everyone") return [{ dashboardId, scope: "everyone" }];
  return [{ dashboardId, scope: "me" }, { dashboardId: BUILT_IN, scope: "everyone" }];
}
