"use client";

import { useEffect, useState } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { HEAD } from "@/lib/brand/head";
import type { PickItem } from "@/app/(app)/studio/actions";
import { isGrowth, isMaterial, isQuote, PRESS_ICON, type PressKind, type PressLimits, type PressSource } from "./sources";
import "./press.css";

export type PickTab = "call" | "meeting" | "page" | "inside" | "quote";
const TAB_LABEL: Record<PickTab, string> = { call: "Calls", meeting: "Meetings", page: "Pages", inside: `Inside ${HEAD.place}`, quote: "Quote a customer" };

const kindOf = (item: PickItem): PressKind => (item.id.startsWith("growth:page/") ? "growth-page" : item.kind);

/** Nothing is read until the press is pressed. */
export function MaterialPicker({
  open,
  onClose,
  tabs,
  picked,
  limits,
  onAdd,
  pick,
}: {
  open: boolean;
  onClose: () => void;
  tabs: PickTab[];
  picked: PressSource[];
  limits: PressLimits;
  onAdd: (s: PressSource) => void;
  pick: (tab: PickTab, q: string) => Promise<{ items: PickItem[]; unavailable: string[] }>;
}) {
  const [tab, setTab] = useState<PickTab>(tabs[0] ?? "inside");
  const [q, setQ] = useState("");
  const [items, setItems] = useState<PickItem[] | null>(null);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setItems(null);
    const t = setTimeout(() => {
      void pick(tab, q).then((r) => {
        if (!live) return;
        setItems(r.items);
        setUnavailable(r.unavailable);
      }, () => {
        if (!live) return;
        setItems([]);
        setUnavailable(["The list could not be read. Check your connection and search again."]);
      });
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [open, tab, q, pick]);
  const counts = { material: picked.filter(isMaterial).length, growth: picked.filter(isGrowth).length, quotes: picked.filter(isQuote).length };
  const full = (kind: PressKind) => (kind === "testimonial" ? counts.quotes >= limits.quotes : kind === "call" || kind === "meeting" || kind === "page" ? counts.material >= limits.material : counts.growth >= limits.growth);
  const allowed = [
    tabs.some((t) => t === "call" || t === "meeting" || t === "page") ? `up to ${limits.material === 5 ? "five" : limits.material} calls, meetings and pages` : null,
    `one thing from ${HEAD.place}`,
    tabs.includes("quote") ? (limits.quotes === 1 ? "one customer" : `up to ${limits.quotes === 3 ? "three" : limits.quotes} customers`) : null,
  ].filter(Boolean);
  return (
    <Drawer open={open} onClose={onClose} size="sm" aria-label="What it writes from">
      <DrawerHeader title="What it writes from" subtitle={`${allowed.join(", ").replace(/^./, (c) => c.toUpperCase())}.`} />
      <div className="growth-pick">
        {tabs.length > 1 ? <Segmented label="Kind" size="sm" value={tab} onValueChange={(v) => setTab(v as PickTab)} options={tabs.map((t) => ({ value: t, label: TAB_LABEL[t] }))} /> : null}
        <Input type="search" aria-label="Search by title" placeholder="Search by title" value={q} onValueChange={setQ} />
        {unavailable.length ? <p className="growth-muted">{unavailable.join(" ")}</p> : null}
        {items === null ? (
          <p className="growth-muted">Looking…</p>
        ) : items.length === 0 ? (
          <p className="growth-muted">Nothing here you can open.</p>
        ) : (
          <ul className="growth-pick-list" aria-label={TAB_LABEL[tab]}>
            {items.map((item) => {
              const kind = kindOf(item);
              const added = picked.some((p) => p.id === item.id);
              return (
                <li key={item.id} className="growth-pick-row">
                  <span className="growth-press-chip-mark" aria-hidden="true">
                    <Icon name={PRESS_ICON[kind]} size={14} />
                  </span>
                  <span className="growth-pick-text">
                    <span className="growth-pick-title">{item.title}</span>
                    <span className="growth-pick-sub">
                      {item.sub}
                      {item.sub && item.at ? ", " : null}
                      {item.at ? <LocalTime at={item.at} format="date" /> : null}
                    </span>
                  </span>
                  <Button type="button" size="sm" variant={added ? "ghost" : "secondary"} disabled={added || full(kind)} onClick={() => onAdd({ id: item.id, kind, title: item.title, sub: item.sub })} aria-label={`${added ? "Added" : "Add"} ${item.title}`}>
                    {added ? "Added" : "Add"}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Drawer>
  );
}
