import { Fragment, type ReactNode } from "react";
import { features } from "@/config/env";
import { RECORD_CARDS, tabSlug, type CardModule, type ColumnCardKey, type RecordColumn, type RecordLayout, type RecordObject } from "@/modules/settings/record-cards";
import { RecordTabs } from "./record-tabs";
import { EditColumn } from "./layout-editor";

/**
 * The page hands over every card it can draw by key, each already behind its own gate, and this draws the
 * ones not switched off, in the team's order. The keys are checked against `RECORD_CARDS`, so a card
 * without a key there does not compile. A tab whose cards all draw nothing here is left off. `editing`
 * shows every card, on or off, under its controls (layout-editor.tsx).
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

/** Each column's cards (the side column's above any tabs), then each tab's. */
export type RecordLoadingPlan = { work: string[]; facts: string[]; tabs: { name: string; keys: string[] }[] };

/** Cards a page draws only for some records: the skeleton leaves them out. */
const SOMETIMES: Record<RecordObject, readonly string[]> = {
  lead: ["agreed", "stageTimes", "notes"],
  contact: ["sites", "support", "notes"],
  company: ["meetings", "support"],
  deal: ["winBack", "paper", "meetings", "agreed"],
};

/**
 * The cards not switched off, less those behind a module or integration this box does not run and the
 * cards only some records have. Worked out by the CRM's layout and handed to the skeletons, which never
 * fetch.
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
    // Swift has something to say about every person, and only about some opportunities and companies.
    if (key === "swift" && (!features.growthLink() || layout.object === "deal" || layout.object === "company")) return false;
    // Only a company that is a client in Sechura has the Work card, so the skeleton leaves it out.
    if (key === "sechura") return false;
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
