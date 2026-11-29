"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { EmptyState } from "@/packages/brand/react/feedback";
import { neighboursOf } from "./keyboard";
import { itemDegree, itemTitle, recordItem, recordOf, recordPlace, type GraphModel } from "./model";

/**
 * The graph as a list (§7.4, and the screen's accessible alternative): every linked page in view, the
 * best connected first, with what it links to and what links to it, each a link. Pages with no links
 * are counted at the end and listed in the tray. The records pages link to in Fennec, Arctic and Corsac
 * are listed among them, each with where it is and the pages that link it, and open in their product.
 */
const PAGE = 100;

export function GraphList({ model, shown, records }: { model: GraphModel; shown: Uint8Array; records?: Uint8Array }) {
  const { nodes, spaces } = model.payload;
  const [more, setMore] = useState(PAGE);
  const linked = useMemo(() => {
    const out: number[] = [];
    const suite = model.suite;
    const linksRecord = (i: number) => !!suite && !!records && (suite.byPage.get(i) ?? []).some((k) => records[suite.pairs[k]!.record]);
    for (let i = 0; i < model.n; i++) if (shown[i] && (model.degree[i]! > 0 || linksRecord(i))) out.push(i);
    if (suite && records) for (let r = 0; r < suite.m; r++) if (records[r]) out.push(recordItem(model, r));
    return out.sort((a, b) => itemDegree(model, b) - itemDegree(model, a) || itemTitle(model, a).localeCompare(itemTitle(model, b)));
  }, [model, shown, records]);
  if (!linked.length) return <EmptyState bare headingLevel={2} title="No links in view" hint="Pages appear here once one links to another." />;
  const name = (i: number) => {
    const r = recordOf(model, i);
    if (r < 0)
      return (
        <Link href={`/p/${nodes.id[i]}`} key={i}>
          {nodes.title[i]}
        </Link>
      );
    return (
      <a href={model.suite!.payload.records.url[r]} target="_blank" rel="noopener noreferrer" key={i}>
        {itemTitle(model, i)}
      </a>
    );
  };
  const join = (items: number[]) => items.flatMap((i, k) => (k ? [", ", name(i)] : [name(i)]));
  return (
    <div className="lib-graph-list">
      <ul aria-label="Linked pages">
        {linked.slice(0, more).map((i) => {
          const around = neighboursOf(model, i, shown, records);
          const to = around.filter((n) => n.direction !== "from").map((n) => n.node);
          const from = around.filter((n) => n.direction !== "to").map((n) => n.node);
          const r = recordOf(model, i);
          return (
            <li key={i}>
              <div className="lib-graph-list-head">
                {r < 0 ? (
                  <Link href={`/p/${nodes.id[i]}`} className="lib-graph-list-title">{nodes.title[i]}</Link>
                ) : (
                  <a href={model.suite!.payload.records.url[r]} target="_blank" rel="noopener noreferrer" className="lib-graph-list-title">{itemTitle(model, i)}</a>
                )}
                <span className="lib-graph-list-meta">{r < 0 ? spaces[nodes.space[i]!]!.name : recordPlace(model, r)} · {itemDegree(model, i)} linked</span>
              </div>
              {to.length > 0 && <p><span>Links to</span> {join(to)}</p>}
              {from.length > 0 && <p><span>Linked from</span> {join(from)}</p>}
            </li>
          );
        })}
      </ul>
      {linked.length > more && (
        <button type="button" className="fx-btn fx-btn-sm" onClick={() => setMore((m) => m + PAGE)}>
          Show {Math.min(PAGE, linked.length - more)} more
        </button>
      )}
    </div>
  );
}
