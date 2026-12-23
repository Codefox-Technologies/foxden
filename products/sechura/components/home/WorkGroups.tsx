"use client";

import { LoadFailed } from "@/components/ui/LoadFailed";
import { EmptyState } from "@/packages/brand/react/feedback";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Search, X } from "lucide-react";
import type { StageOptions } from "@/lib/ui/stage-options";
import { dueLabel } from "@/lib/ui/home-view";
import { BoardFace } from "@/components/shell/WorkspaceContext";
import { WORK_PAGE as PAGE } from "@/lib/ui/work-page";
import { attempt } from "@/lib/ui/attempt";
import { Checkbox } from "@/packages/brand/react/Choice";
import { toast } from "@/packages/brand/react/Toaster";
import { tickWorkAction } from "@/app/(work)/home-actions";
import { StageButton } from "./StageButton";

export interface WorkRow {
  recordId: string; displayId: string; title: string; typeId: string; typeName: string;
  boardId: string | null; boardName: string | null; due: string | null; dueFieldName: string | null;
  stage: { key: string; label: string; colour: string; category: string } | null; via: string[];
  /** It can be ticked off here. */
  tick?: boolean;
}
export interface WorkGroup { key: string; label: string; items: WorkRow[]; total?: number }

const GROUP_COLOUR: Record<string, string> = {
  overdue: "rose", today: "moss", this_week: "sky", next_week: "indigo", later: "teal", none: "grey", closed: "moss",
  open: "sky", waiting: "clay", done: "moss", cancelled: "grey",
};
const CLOSED = new Set(["done", "cancelled"]);

export function WorkGroups({ groups: all, load, today, options, label, tools, note }: {
  load?: (query: string, key?: string, offset?: number) => Promise<WorkGroup[]>;
  groups: WorkGroup[]; today: string; options: StageOptions;
  /** The list's accessible name prefix (the page or panel it sits in). */
  label?: string;
  tools?: ReactNode;
  note?: ReactNode;
}) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [q, setQ] = useState("");
  // How many rows each group draws; "Show more" adds a page and moves the focus to the first new row.
  const [shown, setShown] = useState<Readonly<Record<string, number>>>({});
  const [focusRow, setFocusRow] = useState<{ group: string; index: number } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusRow) return;
    list.current?.querySelector<HTMLElement>(`[data-group="${focusRow.group}"] .sx-wg-rows > li:nth-child(${focusRow.index + 1}) .sx-wg-link`)?.focus();
    setFocusRow(null);
  }, [focusRow]);
  const toggle = (k: string) => setFolded((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const term = q.trim().toLowerCase();
  const router = useRouter();
  const [remote, setRemote] = useState<WorkGroup[]>(all);
  // A status changed here is read again (the groups, the counts, the day's summary). A row that leaves its group hands
  // the focus it held to the one that takes its place.
  const changed = useRef<{ group: string; index: number } | null>(null);
  useEffect(() => {
    const at = changed.current;
    changed.current = null;
    if (at && document.activeElement === document.body) setFocusRow(at);
  }, [remote]);
  // A row ticked off stays drawn as done until the list is read again.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => setTicked(new Set()), [remote]);
  async function tick(row: WorkRow, at: { group: string; index: number }) {
    const drop = () => setTicked((s) => new Set([...s].filter((id) => id !== row.recordId)));
    setTicked((s) => new Set(s).add(row.recordId));
    const res = await attempt(tickWorkAction({ recordId: row.recordId, done: true }));
    if (!res.ok) {
      drop();
      return void toast(`Not ticked off: ${row.title}`, { id: row.recordId, tone: "danger", description: res.error });
    }
    const back = res.data;
    toast(`Done: ${row.title}`, {
      id: row.recordId, tone: "success", duration: 8_000,
      action: back ? { label: "Undo", onClick: () => void untick(row, back) } : undefined,
    });
    changed.current = at;
    router.refresh();
  }
  async function untick(row: WorkRow, back: string) {
    const res = await attempt(tickWorkAction({ recordId: row.recordId, done: false, back }));
    if (!res.ok) return void toast(`Still ticked off: ${row.title}`, { id: row.recordId, tone: "danger", description: res.error });
    router.refresh();
  }
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState(false);
  const [tries, setTries] = useState(0);
  const request = useRef(0);
  const searched = useRef(term);
  useEffect(() => {
    if (!load) return;
    const seq = ++request.current;
    // The same list read again (a status changed): a group opened past its first page stays as far open.
    const opened = searched.current === term ? shown : {};
    const further = (g: WorkGroup) => Math.min(opened[g.key] ?? 0, g.total ?? 0) > g.items.length;
    if (searched.current !== term) setShown({});
    searched.current = term;
    setError(false);
    if (!term && !all.some(further)) { setWaiting(false); setRemote(all); return; }
    setWaiting(true);
    const read = async () => Promise.all((term ? await load(term) : all).map(async (g) => {
      let now = g;
      while (further(now)) {
        const [next] = await load(term, g.key, now.items.length);
        if (!next?.items.length) break;
        now = { ...now, items: [...now.items, ...next.items] };
      }
      return now;
    }));
    const timer = setTimeout(() => {
      void read().then((result) => {
        if (seq === request.current) setRemote(result);
      }).catch(() => { if (seq === request.current) setError(true); })
        .finally(() => { if (seq === request.current) setWaiting(false); });
    }, term ? 250 : 0);
    return () => clearTimeout(timer);
  }, [term, all, load, tries]); // eslint-disable-line react-hooks/exhaustive-deps
  async function more(g: WorkGroup, cap: number) {
    if (load) {
      const seq = ++request.current;
      setWaiting(true);
      setError(false);
      try {
        const [next] = await load(term, g.key, cap);
        if (seq !== request.current) return;
        setRemote((gs) => gs.map((current) => current.key === g.key
          ? { ...g, total: next?.total ?? cap, items: [...g.items, ...(next?.items ?? [])] } : current));
      } catch {
        if (seq === request.current) setError(true);
        return;
      } finally { if (seq === request.current) setWaiting(false); }
    }
    setShown((m) => ({ ...m, [g.key]: cap + PAGE }));
    setFocusRow({ group: g.key, index: cap });
  }
  const groups = load ? remote : term ? all.map((g) => ({ ...g, items: g.items.filter((i) => `${i.title} ${i.displayId} ${i.boardName ?? ""}`.toLowerCase().includes(term)) })).filter((g) => g.items.length) : all;
  return (
    <>
    {tools && (
      <div className="sx-page-tools" role="toolbar" aria-label="My Work">
        {tools}
        <label className="sx-wg-search" data-filled={q ? "" : undefined}>
          <Search size={16} strokeWidth={1.75} aria-hidden />
          <input type="search" aria-label="Search my work" placeholder="Search my work" data-fx-search="" value={q} onChange={(e) => setQ(e.target.value)} />
          {q && <button type="button" className="sx-search-clear" aria-label="Clear the search" onClick={() => setQ("")}><X size={14} strokeWidth={2} aria-hidden /></button>}
        </label>
      </div>
    )}
    {note}
    {waiting && <p role="status">Loading…</p>}
    {error && <LoadFailed what="Your work" onRetry={() => setTries((n) => n + 1)} />}
    {!waiting && !error && term && groups.length === 0 && (
      <EmptyState filtered bare title="Nothing matches" hint={`Nothing listed here matches “${q.trim()}”.`}
        action={<button type="button" className="fx-btn fx-btn-sm" onClick={() => setQ("")}>Show all my work</button>} />
    )}
    <div ref={list} className="sx-wg-list">
      {groups.map((g) => {
        const shut = folded.has(g.key);
        const id = `wg-${label ?? "work"}-${g.key}`;
        const cap = shown[g.key] ?? PAGE;
        const total = g.total ?? g.items.length;
        const left = total - cap;
        return (
          <section key={g.key} className="sx-wg" data-colour={GROUP_COLOUR[g.key] ?? "grey"} data-group={g.key} aria-labelledby={id}>
            <header className="sx-wg-head">
              <button type="button" className="sx-wg-fold" aria-expanded={!shut} aria-controls={`${id}-rows`} aria-label={shut ? `Show ${g.label}` : `Fold ${g.label}`} onClick={() => toggle(g.key)}>
                <ChevronDown size={16} strokeWidth={2} aria-hidden />
              </button>
              <h2 id={id} className="sx-wg-title">{g.label}</h2>
              <span className="sx-wg-count">{total.toLocaleString("en-GB")} item{total === 1 ? "" : "s"}</span>
            </header>
            {!shut && (
              <div id={`${id}-rows`} className="sx-wg-body">
                <div className="sx-wg-cols" aria-hidden>
                  <span /><span>Item</span><span>Board</span><span>Date</span><span>Status</span>
                </div>
                <ul className="sx-wg-rows" aria-labelledby={id}>
                  {g.items.slice(0, cap).map((i, index) => {
                    const late = !!i.due && i.due < today && !CLOSED.has(i.stage?.category ?? "");
                    return (
                      <li key={i.recordId} className="sx-wg-row" data-done={ticked.has(i.recordId) || undefined}>
                        <span className="sx-wg-tick">
                          {i.tick && <Checkbox round checked={ticked.has(i.recordId)} disabled={ticked.has(i.recordId)} aria-label={`Done: ${i.title}`} onChange={() => void tick(i, { group: g.key, index })} />}
                        </span>
                        <span className="sx-wg-item">
                          <Link href={`/records/${i.recordId}`} className="sx-wg-link">{i.title}</Link>
                          <span className="sx-wg-meta"><span className="wl-mono">{i.displayId}</span>{i.via.length ? ` · ${i.via.join(", ")}` : ""}</span>
                        </span>
                        <span className="sx-wg-board">
                          {i.boardId && i.boardName ? <><BoardFace id={i.boardId} name={i.boardName} typeName={i.typeName} /><span className="sx-wg-board-name">{i.boardName}</span></>
                            : <span className="sx-wg-muted">{i.typeName}</span>}
                        </span>
                        <span className="sx-wg-date" data-tone={late ? "late" : i.due === today ? "today" : undefined} title={i.dueFieldName ?? undefined}>
                          {i.due ? dueLabel(i.due, today) : "No date"}
                        </span>
                        <span className="sx-wg-status">
                          <StageButton recordId={i.recordId} title={i.title} stage={i.stage} options={options[i.typeId]}
                            onChanged={() => { changed.current = { group: g.key, index }; router.refresh(); }} />
                        </span>
                      </li>
                    );
                  })}
                </ul>
                {left > 0 && (
                  <div className="sx-wg-more">
                    <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm"
                      disabled={waiting} onClick={() => void more(g, cap)}>
                      Show {Math.min(PAGE, left)} more
                    </button>
                    <span className="sx-wg-more-left">{cap.toLocaleString("en-GB")} of {total.toLocaleString("en-GB")} shown</span>
                  </div>
                )}
              </div>
            )}
          </section>
        );
      })}
    </div>
    </>
  );
}
