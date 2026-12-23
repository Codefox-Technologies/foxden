"use client";

import { useState } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Menu, MenuButton, MenuContent, MenuRadioGroup, MenuRadioItem } from "@/packages/brand/react/Popover";
import { PERIODS, type Period } from "./figures";
import styles from "./Reports.module.css";

const shortDate = (date: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" }).format(Date.parse(`${date}T12:00:00Z`));

export function PeriodChoice({ period, onPeriod, custom, onCustom }: {
  period: Period; onPeriod: (period: Period) => void;
  custom: { from: string; to: string } | null; onCustom: (dates: { from: string; to: string }) => void;
}) {
  const [draft, setDraft] = useState({ from: "", to: "" });
  const periodLabel = PERIODS.find(p => p.value === period)!.label;
  return <>
    <Menu>
      <MenuButton size="sm" label="Period" value={period === "custom" && custom ? `${shortDate(custom.from)} to ${shortDate(custom.to)}` : periodLabel} />
      <MenuContent>
        <MenuRadioGroup value={period} onValueChange={v => onPeriod(v as Period)}>
          {PERIODS.map(p => <MenuRadioItem key={p.value} value={p.value}>{p.label}</MenuRadioItem>)}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
    {period === "custom" && <form className={styles.custom} onSubmit={event => { event.preventDefault(); if (draft.from && draft.to) onCustom({ ...draft }); }}>
      <label><span>From</span><input className="fx-input fx-input-sm" type="date" required value={draft.from} onChange={e => setDraft(d => ({ ...d, from: e.target.value }))} /></label>
      <label><span>To</span><input className="fx-input fx-input-sm" type="date" required value={draft.to} min={draft.from || undefined} onChange={e => setDraft(d => ({ ...d, to: e.target.value }))} /></label>
      <Button size="sm" type="submit">Show</Button>
    </form>}
  </>;
}
