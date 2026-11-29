"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { CloseIcon } from "@/components/icons";
import type { GraphModel } from "./model";

/**
 * The pages nothing links to and that link to nothing (§7.4: orphans shown apart), grouped by space,
 * newest first: knowledge nobody will reach by following links. The map draws them as dust unless
 * the reader asks it not to; here they are a list to work through.
 */
const PAGE = 60;

export function Tray({ model, shown, dust, onDust, onClose }: { model: GraphModel; shown: Uint8Array; dust: boolean; onDust: (d: boolean) => void; onClose: () => void }) {
  const { nodes, spaces } = model.payload;
  const [more, setMore] = useState(PAGE);
  // Pages first, files after: a file nobody links to is often an attachment, a page nobody links to is lost.
  const [groups, files] = useMemo(() => {
    const by = new Map<number, number[]>();
    const loose: number[] = [];
    for (let i = 0; i < model.n; i++) {
      if (!shown[i] || !model.unlinked[i]) continue;
      if (nodes.kind[i] === 1) {
        loose.push(i);
        continue;
      }
      const s = nodes.space[i]!;
      by.set(s, [...(by.get(s) ?? []), i]);
    }
    const newest = (a: number, b: number) => nodes.born[b]! - nodes.born[a]!;
    return [[...by.entries()].map(([s, list]) => ({ space: s, pages: list.sort(newest) })).sort((a, b) => b.pages.length - a.pages.length), loose.sort(newest)] as const;
  }, [model, shown, nodes]);
  const total = groups.reduce((n, g) => n + g.pages.length, 0);
  let budget = more;
  return (
    <section className="lib-graph-tray" aria-labelledby="graph-tray-title" data-graph-reserve>
      <header>
        <h2 id="graph-tray-title">Not linked yet <span>{total.toLocaleString("en-GB")}</span></h2>
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-icon fx-btn-xs" aria-label="Close" onClick={onClose}>
          <CloseIcon size={14} />
        </button>
      </header>
      <p className="lib-graph-tray-note">Pages that link to nothing and that nothing links to. Link one from a page that should mention it, and it joins the map.</p>
      <label className="lib-graph-tray-dust">
        <input type="checkbox" checked={dust} onChange={(e) => onDust(e.target.checked)} /> Show them on the map
      </label>
      <div className="lib-graph-tray-list">
        {groups.map((g) => {
          if (budget <= 0) return null;
          const take = g.pages.slice(0, budget);
          budget -= take.length;
          return (
            <div key={g.space} role="group" aria-label={spaces[g.space]!.name}>
              <h3>{spaces[g.space]!.name} <span>{g.pages.length}</span></h3>
              <ul>
                {take.map((i) => (
                  <li key={i}>
                    <Link href={`/p/${nodes.id[i]}`}>{nodes.title[i]}</Link>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
        {total > more && (
          <button type="button" className="fx-btn fx-btn-sm" onClick={() => setMore((m) => m + PAGE * 3)}>
            Show more
          </button>
        )}
        {files.length > 0 && (
          <details className="lib-graph-tray-files">
            <summary>
              Files nothing links to <span>{files.length.toLocaleString("en-GB")}</span>
            </summary>
            <ul>
              {files.slice(0, PAGE * 3).map((i) => (
                <li key={i}>
                  <Link href={`/p/${nodes.id[i]}`}>{nodes.title[i]}</Link>
                  <span> · {spaces[nodes.space[i]!]!.name}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}
