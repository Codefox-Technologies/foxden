"use client";

import Link from "next/link";
import { Fragment, useEffect, useMemo, useState } from "react";
import { safeLocal } from "@/packages/brand/react/storage";
import { ChevronIcon } from "@/components/icons";
import { DayMonth } from "@/components/LocalTime";
import type { SpaceTreeNode } from "./SpaceTree";
import { LogoTile } from "@/packages/brand/react/Marks";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { PageGlyphIcon, pageGlyphLabel } from "./PageGlyph";
import { BulkPick, BulkPickAll } from "@/components/bulk/Bulk";
import { PageRowActions, type PageRowOptions } from "./PageRowActions";

const OPEN_WHOLE = 30;

export function PageTable({ label, nodes, match, foot, storageKey, toolbar, rowActions }: {
  label: string;
  toolbar?: React.ReactNode;
  nodes: readonly SpaceTreeNode[];
  match?: (n: SpaceTreeNode) => boolean;
  foot?: React.ReactNode;
  storageKey: string;
  rowActions?: PageRowOptions;
}) {
  const [toggled, setToggled] = useState<Record<string, boolean>>({});

  const children = useMemo(() => {
    const ids = new Set(nodes.map((n) => n.id));
    const map = new Map<string | null, SpaceTreeNode[]>();
    // A page whose parent is not listed (the list's root, or a parent in the trash) stands at the top.
    for (const n of nodes) {
      const parent = n.parentId && ids.has(n.parentId) ? n.parentId : null;
      map.set(parent, [...(map.get(parent) ?? []), n]);
    }
    return map;
  }, [nodes]);

  const size = useMemo(() => {
    const count = new Map<string, number>();
    const walk = (id: string): number => {
      if (count.has(id)) return count.get(id)!;
      const n = (children.get(id) ?? []).reduce((sum, c) => sum + 1 + walk(c.id), 0);
      count.set(id, n);
      return n;
    };
    for (const n of nodes) walk(n.id);
    return count;
  }, [children, nodes]);

  useEffect(() => {
    try {
      const saved: unknown = JSON.parse(safeLocal.get(storageKey) ?? "{}");
      if (saved && typeof saved === "object") setToggled(Object.fromEntries(Object.entries(saved).filter(([, v]) => typeof v === "boolean")) as Record<string, boolean>);
    } catch {
    }
  }, [storageKey]);

  const narrowed = useMemo(() => {
    if (!match) return null;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const hits = new Set<string>();
    const above = new Set<string>();
    for (const n of nodes) {
      if (!match(n)) continue;
      hits.add(n.id);
      for (let p = n.parentId ? byId.get(n.parentId) : undefined; p && !above.has(p.id); p = p.parentId ? byId.get(p.parentId) : undefined) above.add(p.id);
    }
    return { hits, above };
  }, [match, nodes]);
  const [narrowToggled, setNarrowToggled] = useState<Record<string, boolean>>({});
  useEffect(() => setNarrowToggled({}), [match]);

  const openByDefault = nodes.length <= OPEN_WHOLE;
  const isOpen = (id: string) => (narrowed ? (narrowToggled[id] ?? narrowed.above.has(id)) : (toggled[id] ?? openByDefault));
  const toggle = (id: string) =>
    narrowed
      ? setNarrowToggled((prev) => ({ ...prev, [id]: !isOpen(id) }))
      : setToggled((prev) => {
          const next = { ...prev, [id]: !(prev[id] ?? openByDefault) };
          safeLocal.set(storageKey, JSON.stringify(next));
          return next;
        });

  const rows = (list: readonly SpaceTreeNode[], depth: number, all = !narrowed): React.ReactNode[] =>
    list.filter((n) => all || narrowed!.hits.has(n.id) || narrowed!.above.has(n.id)).map((n) => {
      const kids = size.get(n.id) ?? 0;
      const open = kids > 0 && isOpen(n.id);
      // Above a match, only the way to what matched shows; a match with none under it unfolds to all it holds.
      const under = all || (narrowed!.hits.has(n.id) && !narrowed!.above.has(n.id));
      return (
        <Fragment key={n.id}>
          <Tr href={`/p/${n.id}`} data-depth={depth || undefined} style={{ "--fx-table-indent": `${70 + depth * 14}px` } as React.CSSProperties}>
            <Td>
              <div className="lib-tree-cell" style={depth ? ({ "--lib-depth": depth } as React.CSSProperties) : undefined}>
                {kids > 0 ? (
                  <button type="button" className="lib-page-twisty" aria-expanded={open} aria-label={n.title} onClick={() => toggle(n.id)}>
                    <ChevronIcon size={14} />
                  </button>
                ) : (
                  <span className="lib-page-twisty" aria-hidden />
                )}
                <IdentCell
                  lead={<LogoTile kind="form" hue="grey" name={n.title} aria-label={pageGlyphLabel(n.glyph, n.template)} icon={<PageGlyphIcon glyph={n.glyph} template={n.template} named={false} />} />}
                  pick={<BulkPick id={n.id} name={n.title} />}
                  title={<Link href={`/p/${n.id}`}>{n.title}</Link>}
                  titleText={n.title}
                />
              </div>
            </Td>
            <Td>{kids ? (kids === 1 ? "1 page" : `${kids} pages`) : n.glyph === "folder" ? "Empty" : ""}</Td>
            <Td>{n.changedAt ? <DayMonth at={n.changedAt} /> : null}</Td>
            {rowActions && (
              <Td align="end">
                <PageRowActions page={{ id: n.id, title: n.title, folder: n.glyph === "folder" }} inside={kids} options={rowActions} />
              </Td>
            )}
          </Tr>
          {open && rows(children.get(n.id) ?? [], depth + 1, under)}
        </Fragment>
      );
    });

  const body = rows(children.get(null) ?? [], 0);
  return (
    <Table caption={label} layout="fixed" density="compact" stack="line" toolbar={toolbar} footer={foot || undefined}>
      <THead>
        <Tr>
          <Th>
            <BulkPickAll label="Select every page" />
            Page
          </Th>
          <Th width={130}>Inside</Th>
          <Th width={110}>Changed</Th>
          {rowActions && (
            <Th width={56}>
              <span className="fx-sr-only">Actions</span>
            </Th>
          )}
        </Tr>
      </THead>
      <TBody>
        {body}
        {!foot && !body.length && <TableEmpty columns={rowActions ? 4 : 3} filtered headingLevel={3} title="Nothing here matches" hint="Clear the filter to see every page." />}
      </TBody>
    </Table>
  );
}
