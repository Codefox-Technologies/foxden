"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { LocalGraphPayload } from "@/lib/graph/payload";
import { MachineIcon } from "@/packages/brand/react/MachineLine";
import { CloseIcon } from "@/components/icons";
import { loadLocal } from "./data";
import type { GraphModel } from "./model";
import { pathOf, recordItem, recordPlace, recordTypeWord } from "./model";

/**
 * The card for the page being pointed at or focused (§7.4): where it is, how connected, whether an
 * agent wrote it, and its links each with the sentence it sits in (the context an agent reads in
 * `related`), so why two pages are linked is answered before either is opened. The records it links to in
 * Fennec, Arctic and Corsac follow its pages; a record has a card of its own (`RecordCard`). Past the first
 * few, the rest of its links open in place. Open page reads it beside the map (components/preview), as does a
 * click on a linked page, which also moves the focus to it.
 */
const SHOWN = 5;

export function PageCard({
  model,
  index,
  node,
  pinned,
  records,
  onClose,
  onStep,
  onOpen,
  onConnect,
}: {
  model: GraphModel;
  /** Each page's index by id, made once by the screen rather than on every card. */
  index: ReadonlyMap<string, number>;
  node: number;
  pinned: boolean;
  /** The suite layer's shown records (`visibleRecords`). */
  records?: Uint8Array;
  onClose: () => void;
  /** Steps to an item: a page's index, or a record's (`recordItem`). */
  onStep: (item: number) => void;
  /** Reads this page beside the map. */
  onOpen: () => void;
  /** Chooses this page as one end of a connection (the Connection lens). */
  onConnect: () => void;
}) {
  const { nodes } = model.payload;
  const id = nodes.id[node]!;
  const [local, setLocal] = useState<LocalGraphPayload | null>(null);
  const [all, setAll] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    setLocal(null);
    setFailed(false);
    setAll(false);
    // A moment's pause, so sweeping the pointer across the map does not ask for every page it crosses.
    const t = setTimeout(() => {
      loadLocal(id).then((l) => live && setLocal(l), () => live && setFailed(true));
    }, pinned ? 0 : 120);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [id, pinned, tries]);

  // One row per page it connects to: which way, the typed links' names, and the plain links' sentences.
  // A typed link's sentence is its frontmatter line ("supersedes: [[Price book]]"), which its name says better.
  const rows = new Map<string, { other: string; out: boolean; into: boolean; types: string[]; context: string | null }>();
  for (const e of local?.edges ?? []) {
    if (e.from !== id && e.to !== id) continue;
    const other = e.from === id ? e.to : e.from;
    const row = rows.get(other) ?? { other, out: false, into: false, types: [], context: null };
    if (e.from === id) row.out = true;
    else row.into = true;
    if (e.type && !row.types.includes(e.type)) row.types.push(e.type);
    if (!e.type && e.context && !row.context) row.context = e.context;
    rows.set(other, row);
  }
  const links = [...rows.values()];
  const titleOf = (pid: string) => local?.nodes.find((n) => n.id === pid)?.title ?? nodes.title[index.get(pid) ?? -1] ?? "";
  const ai = nodes.ai[node]!;
  const degree = model.degree[node]!;
  const suite = model.suite;
  const linked = suite && records ? (suite.byPage.get(node) ?? []).map((k) => suite.pairs[k]!).filter((p) => records[p.record]) : [];
  const counted = [degree === 1 ? "1 linked page" : degree > 1 ? `${degree} linked pages` : null, linked.length === 1 ? "1 linked record" : linked.length > 1 ? `${linked.length} linked records` : null].filter(Boolean);
  return (
    <section className="lib-graph-card" aria-label={`About ${nodes.title[node]}`} data-pinned={pinned || undefined} data-graph-reserve>
      <header>
        <p className="lib-graph-card-path">{pathOf(model, node).join(" / ")}</p>
        <h2>
          <Link href={`/p/${id}`}>{nodes.title[node]}</Link>
        </h2>
        <p className="lib-graph-card-meta">
          {counted.length ? counted.join(", ") : "Not linked yet"}
          {ai > 0 && <span className="lib-graph-card-ai"><MachineIcon />{ai === 1 ? "An agent wrote a version" : `Agents wrote ${ai} versions`}</span>}
        </p>
        {pinned && (
          <button type="button" className="fx-btn fx-btn-ghost fx-btn-icon fx-btn-xs lib-graph-card-close" aria-label="Close" onClick={onClose}>
            <CloseIcon size={14} />
          </button>
        )}
      </header>
      {/* The title and path above are the card already; the links come in below, said plainly while they do. */}
      {degree > 0 && local === null && !failed && (
        <p className="lib-graph-card-status" role="status">Loading</p>
      )}
      {degree > 0 && failed && (
        <p className="lib-graph-card-status" role="alert">
          Couldn&rsquo;t load.{" "}
          <button type="button" className="lib-graph-card-retry" onClick={() => setTries((n) => n + 1)}>
            Retry
          </button>
        </p>
      )}
      {(links.length > 0 || linked.length > 0) && (
        <ul className="lib-graph-card-links">
          {(all ? links : links.slice(0, SHOWN)).map((row) => {
                const at = index.get(row.other);
                const way = row.out && row.into ? "Linked both ways" : row.out ? "Links to" : "Linked from";
                return (
                  <li key={row.other}>
                    <span className="lib-graph-card-way" aria-label={way} title={way}>{row.out && row.into ? "↔" : row.out ? "→" : "←"}</span>
                    {at !== undefined ? (
                      <button type="button" className="lib-graph-card-other" onClick={() => onStep(at)}>
                        {titleOf(row.other)}
                      </button>
                    ) : (
                      <Link href={`/p/${row.other}`} className="lib-graph-card-other">{titleOf(row.other)}</Link>
                    )}
                    {row.types.length > 0 && (
                      <span className="lib-graph-card-types">
                        {row.types.map((t) => (
                          <span key={t} className="lib-graph-card-type">{t}</span>
                        ))}
                      </span>
                    )}
                    {row.context && <q>{row.context}</q>}
                  </li>
                );
              })}
          {linked.slice(0, SHOWN).map((p) => (
            <li key={`record:${p.record}`}>
              <span className="lib-graph-card-way" aria-label="Links to" title="Links to">→</span>
              <button type="button" className="lib-graph-card-other" onClick={() => onStep(recordItem(model, p.record))}>
                {suite!.payload.records.title[p.record]}
              </button>
              <span className="lib-graph-card-place">{recordPlace(model, p.record)}</span>
              {p.types.length > 0 && (
                <span className="lib-graph-card-types">
                  {p.types.map((t) => (
                    <span key={t} className="lib-graph-card-type">{suite!.payload.types[t]}</span>
                  ))}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {local && links.length > SHOWN && (
        <button type="button" className="lib-graph-card-more" aria-expanded={all} onClick={() => setAll((a) => !a)}>
          {all ? "Show fewer" : `and ${links.length - SHOWN} more linked pages`}
        </button>
      )}
      {pinned && (
        <footer>
          <button type="button" className="fx-btn fx-btn-sm fx-btn-primary" onClick={onOpen}>
            Open page
          </button>
          <button type="button" className="fx-btn fx-btn-sm" title="See how this page is linked to another one" onClick={onConnect}>
            Connect to another page
          </button>
        </footer>
      )}
    </section>
  );
}

/**
 * The card for a record in Fennec, Arctic or Corsac (§7.6): the product's own title and detail for it, the pages
 * here that link it, and the record in its product. Everything on it is what the product said this reader may see
 * just now, or a page they can open.
 */
export function RecordCard({
  model,
  record,
  pinned,
  shown,
  onClose,
  onStep,
}: {
  model: GraphModel;
  record: number;
  pinned: boolean;
  shown: Uint8Array;
  onClose: () => void;
  onStep: (item: number) => void;
}) {
  const suite = model.suite!;
  const { records, apps, types } = suite.payload;
  const title = records.title[record]!;
  const url = records.url[record]!;
  const product = apps[records.app[record]!]!.name;
  const type = recordTypeWord(records.type[record]!);
  const state = records.state[record];
  const from = suite.incident[record]!.map((k) => suite.pairs[k]!).filter((p) => shown[p.page]);
  const { nodes } = model.payload;
  return (
    <section className="lib-graph-card" aria-label={`About ${title}`} data-pinned={pinned || undefined} data-graph-reserve>
      <header>
        <p className="lib-graph-card-path">
          {product} / {type[0]!.toUpperCase() + type.slice(1)}
        </p>
        <h2>
          <a href={url} target="_blank" rel="noopener noreferrer">
            {title}
          </a>
        </h2>
        <p className="lib-graph-card-meta">
          {records.detail[record] && <span>{records.detail[record]}</span>}
          {state && <span className="lib-graph-card-type">{state}</span>}
          <span>{from.length === 1 ? "Linked from 1 page" : `Linked from ${from.length} pages`}</span>
        </p>
        {pinned && (
          <button type="button" className="fx-btn fx-btn-ghost fx-btn-icon fx-btn-xs lib-graph-card-close" aria-label="Close" onClick={onClose}>
            <CloseIcon size={14} />
          </button>
        )}
      </header>
      {from.length > 0 && (
        <ul className="lib-graph-card-links">
          {from.slice(0, SHOWN).map((p) => (
            <li key={p.page}>
              <span className="lib-graph-card-way" aria-label="Linked from" title="Linked from">←</span>
              <button type="button" className="lib-graph-card-other" onClick={() => onStep(p.page)}>
                {nodes.title[p.page]}
              </button>
              {p.types.length > 0 && (
                <span className="lib-graph-card-types">
                  {p.types.map((t) => (
                    <span key={t} className="lib-graph-card-type">{types[t]}</span>
                  ))}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {from.length > SHOWN && <p className="lib-graph-card-more">and {from.length - SHOWN} more pages</p>}
      {pinned && (
        <footer>
          <a className="fx-btn fx-btn-sm fx-btn-primary" href={url} target="_blank" rel="noopener noreferrer">
            Open in {product}
          </a>
        </footer>
      )}
    </section>
  );
}
