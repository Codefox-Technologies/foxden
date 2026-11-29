import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { users } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { checkedWidgets, type Viewer } from "@/modules/dashboards/service";
import { overviewOrder, parseOverviewCardConfigs, parseOverviewCardsOff, parseOverviewOrder, readOverviewCardConfigs, readOverviewLayout, readOverviewWidgets, type OverviewCardKey, type OverviewLayout } from "./overview-cards";
import { getSettings, setSetting, SettingsError, type Settings } from "./registry";

/** What someone's Overview draws, whether it is their own, and the team's starting layout it falls back to. */
type OverviewLayouts = { layout: OverviewLayout; own: boolean; team: OverviewLayout };

function teamOverviewLayout(settings: Pick<Settings, "overviewCardsOrder" | "overviewCardsOff"> & Partial<Pick<Settings, "overviewCardsConfig">>): OverviewLayout {
  // All three already parsed by the registry, which refuses a key that is not a card.
  const cards = readOverviewCardConfigs(JSON.parse(settings.overviewCardsConfig ?? "{}"));
  return { order: overviewOrder(settings.overviewCardsOrder), off: settings.overviewCardsOff as OverviewCardKey[], widgets: [], cards };
}

/** The layout the Overview draws for `userId`: their own once they have saved one, else the team's. */
export async function overviewLayoutFor(db: DbOrTx, userId: string, settings?: Settings): Promise<OverviewLayouts> {
  // One after the other: `db` may be a transaction, whose one connection takes a query at a time.
  const s = settings ?? await getSettings(db);
  const [row] = await db.select({ layout: users.overviewLayout }).from(users).where(eq(users.id, userId)).limit(1);
  const team = teamOverviewLayout(s);
  const own = readOverviewLayout(row?.layout);
  return { layout: own ?? team, own: own !== null, team };
}

export type OverviewLayoutInput = { order?: unknown; off?: unknown; widgets?: unknown; cards?: unknown; reset?: boolean; scope?: "me" | "everyone" };

/**
 * Save an Overview layout. `me` (the default) is the caller's own: `order`,
 * `off`, `widgets` and `cards` (how each of its own cards is set) each replace that part of what they see now, and
 * `reset` drops theirs so the team's shows again. `widgets` are dashboard
 * widgets, checked as a dashboard checks them (Corwin: swap a card for
 * "the existing data that we have"); `order` may name their ids, and a widget
 * it leaves out goes last. `everyone` is the team's starting layout, admins
 * only, written as the settings overview_cards_order, overview_cards_off and
 * overview_cards_config (each with its own audit row); it holds the Overview's own cards only, and
 * changes nothing for anyone who already keeps their own. Returns what the
 * caller now sees.
 */
export async function setOverviewLayout(db: DbOrTx, viewer: Viewer, input: OverviewLayoutInput): Promise<OverviewLayouts> {
  const refuse = (message: string): never => { throw new SettingsError(message); };
  const scope = input.scope ?? "me";
  if (scope === "everyone") {
    if (viewer.role !== "admin") refuse("Only a manager sets the team's starting layout. Your own Overview is scope me.");
    if (input.reset) refuse("reset is for your own layout. Send the team's order and off instead.");
    // ponytail: the team's layout is two settings of card keys; a third for widgets when a team wants them.
    if (input.widgets !== undefined) refuse("Widgets are for your own Overview. The team's starting layout holds the Overview's own cards: send its order and off.");
    if (input.order !== undefined) await setSetting(db, "overview_cards_order", parseOverviewOrder(input.order, refuse), viewer.id);
    if (input.off !== undefined) await setSetting(db, "overview_cards_off", parseOverviewCardsOff(input.off, refuse), viewer.id);
    if (input.cards !== undefined) await setSetting(db, "overview_cards_config", JSON.stringify(parseOverviewCardConfigs(input.cards, refuse)), viewer.id);
    return overviewLayoutFor(db, viewer.id);
  }

  const before = await overviewLayoutFor(db, viewer.id);
  let after: OverviewLayout | null = null;
  if (!input.reset) {
    const widgets = input.widgets === undefined ? before.layout.widgets : readOverviewWidgets(await checkedWidgets(db, input.widgets, before.layout.widgets, viewer));
    const ids = widgets.map((w) => w.id);
    after = {
      order: input.order === undefined ? overviewOrder(before.layout.order, ids) : parseOverviewOrder(input.order, refuse, ids),
      off: input.off === undefined ? before.layout.off.filter((key) => !key.startsWith("wdg_") || ids.includes(key)) : parseOverviewCardsOff(input.off, refuse, ids),
      widgets,
      cards: input.cards === undefined ? (before.layout.cards ?? {}) : parseOverviewCardConfigs(input.cards, refuse),
    };
  }
  await db.update(users).set({ overviewLayout: after }).where(eq(users.id, viewer.id));
  await writeAudit(db, {
    actorUserId: viewer.id,
    action: "overview.layout_set",
    entityType: "user",
    entityId: viewer.id,
    before: { overviewLayout: before.own ? before.layout : null },
    after: { overviewLayout: after },
  });
  return { layout: after ?? before.team, own: after !== null, team: before.team };
}
