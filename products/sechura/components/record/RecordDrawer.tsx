"use client";

import { attempt } from "@/lib/ui/attempt";
import { EmptyState } from "@/packages/brand/react/feedback";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Maximize2, X } from "lucide-react";
import { ICON } from "@/components/ui/icons";
import { PartBoundary } from "@/components/ui/LoadFailed";
import type { Id, RecordRow } from "@/lib/core/types";
import type { RecordCardData } from "@/lib/ui/record-card";
import type { UiState } from "@/lib/ui/run";
import { RECORDS_CHANGED, type RecordsChangedDetail } from "@/lib/ui/undo-keys";
import { DialogTitle, Drawer, useDialogClose } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/Toaster";
import { Tooltip } from "@/packages/brand/react/Popover";
import { inPopover, isTypingTarget } from "@/packages/brand/react/keys";
import { Skeleton, SkeletonText } from "@/packages/brand/react/Skeleton";
import { RecordCard, type RecordCardApi, type Tab } from "./RecordCard";
import { useCardSlots } from "./CardExtras";
import { useLive } from "@/lib/ui/live";

/** Previous and next walk the items in the order the view shows them. */
/** Which arrow button stepped to the card now arriving, so the new card can hand it the focus. */
let navFocus: "Previous item" | "Next item" | null = null;

/** The view's next page, for the step past the last item it has loaded (a list, a group or a kanban column). */
export interface DrawerPaging {
  /** Does the view hold more items right after `id` than it has loaded? */
  has: (id: Id) => boolean;
  /** Loads them and answers the item that now follows `id` (null: nothing more after all). */
  load: (id: Id) => Promise<Id | null>;
}

export function RecordDrawer({ recordId, initial, load, api, onClose, onChange, sequence, onNavigate, paging }: {
  recordId: Id | null;
  initial: RecordCardData | null;
  load: (id: Id) => Promise<UiState<RecordCardData>>;
  api: RecordCardApi;
  onClose: () => void;
  onChange: (row: RecordRow) => void;
  /** The view's items in the order it shows them, for previous / next. */
  sequence?: readonly Id[];
  /** Shows another record in this drawer (previous / next, a sub-item, a link). */
  onNavigate?: (id: Id) => void;
  paging?: DrawerPaging;
}) {
  const [data, setData] = useState<RecordCardData | null>(initial?.record.id === recordId ? initial : null);
  // The tab you were reading stays open as previous / next steps to another item.
  const [tab, setTab] = useState<Tab | null>(null);
  // What had the focus when the card opened gets it back. Close unmounts the drawer before the native dialog
  // could restore it.
  const [opener] = useState(() => (typeof document === "undefined" ? null : document.activeElement as HTMLElement | null));
  useEffect(() => () => {
    requestAnimationFrame(() => {
      const now = document.activeElement;
      if (opener?.isConnected && (!now || now === document.body || !now.isConnected)) opener.focus({ preventScroll: true });
    });
  }, [opener]);
  // `gone`: it doesn't exist or can't be seen. Anything else is a read that failed, and can be tried again.
  const [error, setError] = useState<{ gone: boolean; text: string } | null>(null);
  const refusal = (res: UiState<RecordCardData>) => ({ gone: res.code === "not_found" || res.code === "forbidden", text: res.error ?? "That record doesn't exist or you can't see it." });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!recordId) return;
    if (data?.record.id === recordId) return;
    let live = true;
    // The card you were on stays, dimmed and inert, until the next one arrives; only a first open shows the
    // skeleton.
    setError(null);
    void attempt(load(recordId)).then((res) => {
      if (!live) return;
      if (res.ok && res.data) setData(res.data);
      else { setData(null); setError(refusal(res)); }
    });
    return () => { live = false; };
  }, [recordId, tries]); // eslint-disable-line react-hooks/exhaustive-deps

  // Losing access empties the card.
  const [liveTick, setLiveTick] = useState(0);
  const current = useRef(recordId);
  current.current = recordId;
  const reload = () => {
    if (!recordId) return;
    const id = recordId;
    void attempt(load(id)).then((res) => {
      if (id !== current.current) return;
      if (res.ok && res.data) { setData(res.data); setError(null); setLiveTick((t) => t + 1); return; }
      const why = refusal(res);
      // A re-read that failed leaves the card, and anything being typed in it, as it was.
      if (data?.record.id === id && !why.gone) toast("This record didn't refresh.", { id: "record-refresh", tone: "danger", description: why.text });
      else { setData(null); setError(why); }
    });
  };
  useLive({
    onChange: (changes) => { if (recordId && changes.some((c) => c.id === recordId)) reload(); },
    onRevoked: (ids) => { if (recordId && ids.includes(recordId)) { setData(null); setError({ gone: true, text: "You can no longer see this record." }); } },
    onReload: reload,
  }, recordId ? [recordId] : []);
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => {
    if (!recordId) return;
    function onChanged(e: Event) {
      if ((e as CustomEvent<RecordsChangedDetail>).detail.recordIds.includes(recordId!)) reloadRef.current();
    }
    window.addEventListener(RECORDS_CHANGED, onChanged);
    return () => window.removeEventListener(RECORDS_CHANGED, onChanged);
  }, [recordId]);

  const at = recordId && sequence ? sequence.indexOf(recordId) : -1;
  const prev = at > 0 ? sequence![at - 1]! : null;
  const after = at >= 0 && at < sequence!.length - 1 ? sequence![at + 1]! : null;
  // Past the last loaded item of its list, group or column, next loads the view's next page first.
  const pageable = at >= 0 && !!recordId && !!paging?.has(recordId);
  const [stepping, setStepping] = useState(false);
  const goNext = async () => {
    if (!onNavigate || stepping) return;
    if (!pageable) { if (after) onNavigate(after); return; }
    setStepping(true);
    const to = await paging!.load(recordId!).catch(() => null).finally(() => setStepping(false));
    if (to ?? after) onNavigate((to ?? after)!);
  };
  const next = pageable || !!after;
  const step = useRef({ prev, next, goNext, onNavigate });
  step.current = { prev, next, goNext, onNavigate };
  useEffect(() => {
    if (!recordId || !onNavigate) return;
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || isTypingTarget(e.target) || inPopover(e.target)) return;
      // Only when the card is the top-most dialog (not under a confirm or a preview).
      const top = [...document.querySelectorAll("dialog[open]")].pop();
      if (!top?.classList.contains("sx-record-drawer")) return;
      const k = e.key.toLowerCase();
      if (k === "j" && step.current.next) { e.preventDefault(); void step.current.goNext(); return; }
      if (k !== "k" || !step.current.prev) return;
      e.preventDefault();
      step.current.onNavigate?.(step.current.prev);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [recordId, onNavigate]);

  const nav = onNavigate && at >= 0 && (sequence!.length > 1 || pageable) ? (
    <div className="sx-rec-nav" role="group" aria-label="Previous and next item">
      <Tooltip content="Previous item (K)">
        <button type="button" className="sx-icon-btn" aria-label="Previous item" disabled={!prev} onClick={() => { if (!prev) return; navFocus = "Previous item"; onNavigate(prev); }}><ChevronUp {...ICON} aria-hidden /></button>
      </Tooltip>
      <Tooltip content="Next item (J)">
        <button type="button" className="sx-icon-btn" aria-label="Next item" disabled={!next} aria-busy={stepping || undefined} onClick={() => { navFocus = "Next item"; void goNext(); }}><ChevronDown {...ICON} aria-hidden /></button>
      </Tooltip>
    </div>
  ) : null;

  const openPage = recordId ? (
    <Tooltip content="Open as a page">
      <Link className="sx-icon-btn" href={`/records/${recordId}`} aria-label="Open page"><Maximize2 {...ICON} aria-hidden /></Link>
    </Tooltip>
  ) : null;
  const pending = (error: { gone: boolean; text: string } | null, retry: () => void) => (
    <div className="sx-rec sx-rec-pending" aria-busy={!error}>
      <header className="sx-rec-head">
        <div className="sx-rec-bar">{nav}<span className="wl-spacer" />{openPage}<CloseButton /></div>
        <DialogTitle className="sx-rec-title"><span className="fx-sr-only">{!error ? "Loading…" : error.gone ? "Not found" : "Not loaded"}</span></DialogTitle>
        {!error && <div className="sx-rec-facts"><Skeleton width={120} height={32} /><Skeleton width={80} height={32} /></div>}
      </header>
      <div className="sx-rec-pending-body">{!error ? <SkeletonText lines={8} />
        : error.gone ? <EmptyState bare moment="notFound" title="Not found" hint={error.text} />
          : <EmptyState bare moment="error" title="This record didn't load" hint={error.text} action={<button type="button" className="fx-btn fx-btn-sm" onClick={retry}>Try again</button>} />}</div>
    </div>
  );
  return (
    <Drawer open={recordId !== null} onClose={onClose} size="xl" className="sx-record-drawer" aria-label="Record">
      {data && !error ? <PartBoundary key={data.record.id} what="This record" onRetry={reload} draw={(retry) => pending({ gone: false, text: "Something went wrong on our side." }, retry)}><CardWithExtras data={data} api={api} onChange={onChange} liveTick={liveTick} actions={openPage} nav={nav} onOpenRecord={onNavigate} tab={tab} onTab={setTab} onReread={reload}
        stale={data.record.id !== recordId} /></PartBoundary>
        : pending(error, () => setTries((n) => n + 1))}
    </Drawer>
  );
}

function CloseButton() {
  const close = useDialogClose();
  return <button type="button" className="sx-icon-btn" aria-label="Close" title="Close (Esc)" onClick={close}><X {...ICON} aria-hidden /></button>;
}

function CardWithExtras({ data, api, onChange, liveTick, actions, nav, onOpenRecord, tab, onTab, onReread, stale }: {
  data: RecordCardData; api: RecordCardApi; onChange: (row: RecordRow) => void; liveTick: number; actions: ReactNode; nav: ReactNode; onOpenRecord?: (id: Id) => void;
  tab: Tab | null; onTab: (tab: Tab) => void;
  /** Reads the card again (what the viewer may do changes when it is archived or restored). */
  onReread: () => void;
  /** The card previous / next is leaving, shown until the next one arrives. */
  stale: boolean;
}) {
  const { slots, refresh } = useCardSlots(data);
  useEffect(() => { if (liveTick) refresh(); }, [liveTick, refresh]);
  // A card that arrives after the drawer opened (a first load, previous / next) takes the focus the
  // loading state held, so the keyboard stays in the drawer rather than falling back to the page.
  useEffect(() => {
    const drawer = document.querySelector<HTMLDialogElement>("dialog.sx-record-drawer[open]");
    // Lane PL-RC: stepped with an arrow button, the keyboard stays on that arrow in the new card, so Enter steps again.
    const arrow = navFocus && drawer?.querySelector<HTMLButtonElement>(`.sx-rec-nav button[aria-label="${navFocus}"]:not(:disabled)`);
    navFocus = null;
    if (arrow && (!document.activeElement || document.activeElement === document.body)) return void arrow.focus({ preventScroll: true });
    if (drawer && !drawer.contains(document.activeElement)) drawer.querySelector<HTMLElement>("article.sx-rec[data-autofocus]")?.focus({ preventScroll: true });
  }, []);
  return <RecordCard data={data} api={api} slots={slots} onReread={onReread} titleAs={DialogTitle} actions={actions} close={<CloseButton />} nav={nav} onOpenRecord={onOpenRecord} tab={tab} onTab={onTab} stale={stale}
    onChange={(row) => { onChange(row); refresh(); if (!!row.archivedAt !== !!data.record.archivedAt) onReread(); }} />;
}
