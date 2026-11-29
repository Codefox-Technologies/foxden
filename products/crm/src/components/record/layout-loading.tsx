"use client";

import { cx } from "@/components/ui";
import { useWorkspaceLayouts } from "@/components/workspace-layouts";
import { RECORD_CARDS, type RecordObject } from "@/modules/settings/record-cards";
import { CardSkeleton, RecordColumns } from "./parts";

/**
 * Each card's usual height on its record page at 1440 wide, measured on the
 * copy of production (Corwin), and whether its body is a card of facts.
 * Next steps carries its button in the head.
 */
const SHAPES: Record<RecordObject, Record<string, [height: number, facts?: true]>> = {
  lead: { commitments: [203], meetings: [157], about: [160, true], customFields: [192, true], stageTimes: [200], company: [220, true], referralPartner: [114], notes: [120], google: [200] },
  contact: { commitments: [296], opportunities: [133], details: [160, true], customFields: [192, true], company: [220, true], leads: [128], sites: [128], referralPartner: [114], notes: [120], google: [200] },
  company: { commitments: [296], opportunities: [117], people: [258], salesCycle: [155], about: [757, true], customFields: [192, true], referralPartner: [114], sites: [117], brandKit: [321] },
  deal: { commitments: [405], winBack: [200], milestones: [230], paper: [367], quotes: [307], details: [498, true], customFields: [192, true], stageTimes: [363], people: [290], partner: [114], forecast: [784], google: [200] },
};

function Card({ object, card }: { object: RecordObject; card: string }) {
  const [height, facts] = SHAPES[object][card] ?? [160];
  const lines = facts ? Math.max(1, Math.floor((height - 69) / 41)) : Math.max(1, Math.floor((height - 85) / 26));
  return <CardSkeleton height={height} lines={lines} facts={facts} action={card === "commitments"} />;
}

/**
 * A record page's columns while it loads, as the team laid them out (Corwin):
 * the cards switched off are absent, the rest in the team's order,
 * and where the side column has tabs, the strip with the tabs' own names at
 * their own widths (the classes `RecordTabs` draws), the first tab's cards
 * under it. The plan comes from the CRM's layout; nothing is fetched here.
 */
export function RecordLayoutColumns({ object }: { object: RecordObject }) {
  const plan = useWorkspaceLayouts()?.record[object] ?? {
    work: RECORD_CARDS[object].filter((c) => c.column === "work").map((c) => c.key),
    facts: RECORD_CARDS[object].filter((c) => c.column === "facts").map((c) => c.key),
    tabs: [],
  };
  return (
    <RecordColumns
      work={plan.work.map((card) => <Card key={card} object={object} card={card} />)}
      facts={
        <>
          {plan.facts.map((card) => <Card key={card} object={object} card={card} />)}
          {plan.tabs.length ? (
            <div className="space-y-4">
              <div data-tabs-skel aria-hidden className="flex overflow-x-auto rounded-xl bg-secondary p-1">
                {plan.tabs.map((tab, i) => (
                  <span
                    key={tab.name}
                    className={cx("flex-1 rounded-lg px-3 py-1.5 text-center text-xs font-semibold whitespace-nowrap", i === 0 ? "bg-card text-foreground shadow-sm" : "text-muted-foreground")}
                  >
                    {tab.name}
                  </span>
                ))}
              </div>
              {plan.tabs[0]!.keys.map((card) => <Card key={card} object={object} card={card} />)}
            </div>
          ) : null}
        </>
      }
      history={<CardSkeleton lines={4} />}
    />
  );
}
