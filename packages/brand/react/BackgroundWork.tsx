"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import { dismissWork, getServerWork, getWork, subscribeWork, workProgress, workSummary, type WorkItem } from "./background-work";
import { cx } from "./cx";
import { Icon } from "./icons";
import { useLocale } from "./locale";
import { WORK_MESSAGES, type WorkMessages } from "./messages/work";
import { Popover, PopoverContent, PopoverTrigger } from "./Popover";
export { dismissWork, failWork, finishWork, getWork, startWork, updateWork, workNotifications, workSummary, type WorkItem, type WorkState } from "./background-work";

/** The live list of background work, for a product that draws it somewhere of its own. */
export function useBackgroundWork(): readonly WorkItem[] {
  return useSyncExternalStore(subscribeWork, getWork, getServerWork);
}

/**
 * The top bar's one place for background work (G2): an import, a sync, a
 * render, an agent's session. Quiet by design: it draws nothing while nothing
 * runs, then one line in the sync state's register (a spinner and what is
 * running, with its progress), and a failure until it is cleared. Pressing it
 * opens the panel of every piece with its state, progress and next step. Put
 * it in `TopBar`'s `sync` slot; the bell hears each end through
 * `workNotifications`.
 */
export function BackgroundStatus({ work: supplied, onDismiss = dismissWork, words, className }: {
  /** The pieces to draw instead of the shared store's: a product that keeps its own list, or a fixed specimen. */
  work?: readonly WorkItem[];
  /** Clears an ended piece from the panel; defaults to the shared store's. */
  onDismiss?: (id: string) => void;
  /** This family's words; anything not named stays English, or the LocaleProvider's. */
  words?: Partial<WorkMessages>;
  /** Additional classes on the trigger. */
  className?: string;
}) {
  const shared = useBackgroundWork();
  const work = supplied ?? shared;
  const { locale, messages } = useLocale();
  const m = { ...WORK_MESSAGES, ...messages.work, ...words };
  const summary = workSummary(work, m, locale);
  return <span className="fx-work" role="status">
    {summary.state !== "idle" && <Popover>
      <PopoverTrigger className={cx("fx-work-trigger", className)} data-state={summary.state}>
        <span className="fx-work-icon" aria-hidden="true">{summary.state === "busy" ? <span className="fx-kit-spinner" data-size="xs" /> : <Icon name="alert" size={14} />}</span>
        <span className="fx-work-text">{summary.text}</span>
      </PopoverTrigger>
      <PopoverContent className="fx-work-panel" side="bottom" align="end" aria-label={m.title}>
        <p className="fx-work-title">{m.title}</p>
        {work.length ? <ul className="fx-work-list">{[...work].reverse().map(item => <WorkRow key={item.id} item={item} m={m} locale={locale} onDismiss={onDismiss} />)}</ul> : <p className="fx-hint">{m.empty}</p>}
      </PopoverContent>
    </Popover>}
  </span>;
}

function WorkRow({ item, m, locale, onDismiss }: { item: WorkItem; m: WorkMessages; locale: string; onDismiss: (id: string) => void }) {
  const state = item.state === "running" ? m.stateRunning : item.state === "done" ? m.stateDone : m.stateFailed;
  const progress = item.state === "running" ? workProgress(item, m, locale) : "";
  return <li className="fx-work-row" data-state={item.state}>
    <span className="fx-work-icon" aria-hidden="true">{item.state === "running" ? <span className="fx-kit-spinner" data-size="xs" /> : <Icon name={item.state === "done" ? "check" : "alert"} size={14} />}</span>
    <span className="fx-work-body">
      <span className="fx-work-label">{item.label}</span>
      <span className="fx-work-meta">{[state, progress, item.detail].filter(Boolean).join(" · ")}</span>
    </span>
    <span className="fx-work-actions">
      {item.state === "failed" && item.retry && <button type="button" className="fx-btn fx-btn-sm" onClick={item.retry}>{m.retry}</button>}
      {item.href && <Link href={item.href} className="fx-btn fx-btn-ghost fx-btn-sm">{m.open}</Link>}
      {item.state !== "running" && <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm fx-btn-icon" aria-label={m.dismiss(item.label)} onClick={() => onDismiss(item.id)}><Icon name="x" size={14} /></button>}
    </span>
  </li>;
}
