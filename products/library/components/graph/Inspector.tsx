"use client";

import type { ReactNode } from "react";
import type { GraphModel } from "./model";
import { PageCard, RecordCard } from "./PageCard";
import { recordOf } from "./model";

const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

/**
 * The right-hand side of the map (P1): the card for the focus, or for the page being
 * pointed at (it slides in only when there is one, graph.css), and, with nothing in focus, the pill that is the
 * door to Tend, the pages nothing links yet. `children` is the slot a lens panel (Path, Tend) fills; it takes
 * the place of the card while it has something to say.
 */
export function Inspector({
  model,
  index,
  card,
  records,
  shown,
  unlinked,
  onTend,
  onClose,
  onStep,
  onOpen,
  onConnect,
  children,
}: {
  model: GraphModel;
  index: ReadonlyMap<string, number>;
  /** The item to describe: the one pointed at, else the focus; `pinned` when it is the focus. */
  card: { node: number; pinned: boolean } | null;
  records: Uint8Array;
  shown: Uint8Array;
  /** How many pages in view nothing links. */
  unlinked: number;
  /** The pill's press: on to the Tend lens. */
  onTend: () => void;
  onClose: () => void;
  /** Steps to an item: a page's index, or a record's. */
  onStep: (item: number) => void;
  /** Reads a page beside the map. */
  onOpen: (page: number) => void;
  /** Chooses the focused page as one end of a connection. */
  onConnect: () => void;
  children?: ReactNode;
}) {
  if (children) return <>{children}</>;
  if (card) {
    const record = recordOf(model, card.node);
    return record >= 0 ? (
      <RecordCard model={model} record={record} pinned={card.pinned} shown={shown} onClose={onClose} onStep={onStep} />
    ) : (
      <PageCard model={model} index={index} node={card.node} pinned={card.pinned} records={records} onClose={onClose} onStep={onStep} onOpen={() => onOpen(card.node)} onConnect={onConnect} />
    );
  }
  if (unlinked > 0)
    return (
      <button type="button" className="lib-graph-tray-toggle" onClick={onTend} data-graph-reserve>
        {count(unlinked, "page", "pages")} not linked yet
      </button>
    );
  return null;
}
