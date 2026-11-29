import { Fragment, type ReactNode } from "react";
import { features } from "@/config/env";
import { RECORD_CARDS, tabSlug, type CardModule, type ColumnCardKey, type RecordColumn, type RecordLayout, type RecordObject } from "@/modules/settings/record-cards";
import { RecordTabs } from "./record-tabs";
import { EditColumn } from "./layout-editor";

/**
 * One column of a record page as the team laid it out (Corwin): the
 * page hands over every card it can draw by key, each already behind its own
 * gate, and this draws the ones not switched off, in the team's order. The
 * keys are checked against that column of `RECORD_CARDS`, so a card added to
 * a page without a key there does not compile.
 *
 * In the side column, cards put in a tab go under a tab strip and the rest
 * stay above it. A tab whose cards all draw nothing here (no notes, no
 * partner) is left off the strip.
 *
 * `editing` is the page in Customise mode (Corwin, layout-editor.tsx):
 * every card of the column, on or off, under its controls.
 */
export function recordColumn<O extends RecordObject, C extends RecordColumn>(
  layout: RecordLayout<O>,
  column: C,
  cards: Record<ColumnCardKey<O, C>, ReactNode>,
  editing = false,
): ReactNode {
  if (editing) {
    return <EditColumn column={column} cards={Object.entries<ReactNode>(cards).map(([key, node]) => ({ key, node: node === false || node === undefined ? null : node }))} />;
  }
  const drawn = layout.order
    .filter((key) => Object.hasOwn(cards, key) && !layout.off.includes(key))
    .map((key) => [key, (cards as Record<string, ReactNode>)[key]] as const)
    .filter(([, card]) => card !== null && card !== undefined && card !== false);
  const draw = (list: typeof drawn) => list.map(([key, card]) => <Fragment key={key}>{card}</Fragment>);
  const tabOf = (key: string) => (column === "facts" ? layout.tabs[key] : undefined);

  const tabs = tabGroups(drawn.map(([key]) => key), tabOf);
  if (tabs.length === 0) return draw(drawn);
  return (
    <>
      {draw(drawn.filter(([key]) => !tabOf(key)))}
      <RecordTabs tabs={tabs.map((tab) => ({ slug: tab.slug, name: tab.name, content: draw(drawn.filter(([key]) => tab.keys.includes(key))) }))} />
    </>
  );
}

/** The cards that sit in a tab, grouped by tab in the order of each tab's first card. */
function tabGroups(keys: readonly string[], tabOf: (key: string) => string | undefined) {
  const tabs: { slug: string; name: string; keys: string[] }[] = [];
  for (const key of keys) {
    const name = tabOf(key);
    if (!name) continue;
    const slug = tabSlug(name);
    const tab = tabs.find((t) => t.slug === slug);
    if (tab) tab.keys.push(key);
    else tabs.push({ slug, name, keys: [key] });
  }
  return tabs;
}

/** What a record page's skeleton draws: each column's cards (the side column's above any tabs), then each tab's. */
export type RecordLoadingPlan = { work: string[]; facts: string[]; tabs: { name: string; keys: string[] }[] };

/**
 * Cards a page draws only for some records (a person's notes, a lost
 * opportunity's win-back, documents once there are any): the skeleton leaves
 * them out, as most records have none.
 */
const SOMETIMES: Record<RecordObject, readonly string[]> = {
  lead: ["stageTimes", "notes"],
  contact: ["sites", "notes"],
  company: [],
  deal: ["winBack", "paper"],
};

/**
 * A record type's page as its skeleton draws it (Corwin: the skeleton
 * follows the team's layout): the cards not switched off, in the team's order
 * and tabs, less those behind a module or integration this box does not run
 * and the cards only some records have. Fields is on every record (Corwin),
 * with or without fields of the team's own. Worked out by the CRM's layout, which has the settings
 * already, and handed to the skeletons, which never fetch.
 */
export function recordLoadingPlan(layout: RecordLayout): RecordLoadingPlan {
  const defs: readonly { key: string; column: RecordColumn; module?: CardModule }[] = RECORD_CARDS[layout.object];
  const draws = (key: string) => {
    const def = defs.find((d) => d.key === key);
    if (!def || layout.off.includes(key) || SOMETIMES[layout.object].includes(key)) return false;
    if (def.module && !features.module(def.module)) return false;
    if (key === "forecast" && !features.llm()) return false;
    // The mail and calendar card, whichever provider runs it (key kept "google").
    if (key === "google" && !features.mailSync()) return false;
    return true;
  };
  const column = (c: RecordColumn) => layout.order.filter((key) => draws(key) && defs.find((d) => d.key === key)?.column === c);
  const facts = column("facts");
  return {
    work: column("work"),
    facts: facts.filter((key) => !layout.tabs[key]),
    tabs: tabGroups(facts, (key) => layout.tabs[key]).map(({ name, keys }) => ({ name, keys })),
  };
}
