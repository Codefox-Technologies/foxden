"use client";

import { attempt } from "@/lib/ui/attempt";
import { Alert } from "@/packages/brand/react/Notice";
import { Select } from "@/packages/brand/react/controls";
import Link from "next/link";
import { useState } from "react";
import { ArrowRight, CheckCircle2, LayoutGrid } from "lucide-react";
import type { BoardRow } from "@/lib/core/types";
import { saveBoardTemplateAction } from "@/app/(work)/templates/actions";
import { TEMPLATE_CATEGORIES, type TemplateCategory } from "@/lib/templates/look";
import { boardIcon, type BoardIcon } from "@/lib/ui/board-look";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { SubmitChordHint, useChordFormSubmit } from "@/packages/brand/react/submit-chord";
import { ICON_SM } from "@/components/ui/icons";
import { Switch } from "./TemplateDetail";

const GUESS: Partial<Record<BoardIcon, TemplateCategory>> = {
  wrench: "operations", truck: "operations", box: "operations", layers: "operations", home: "operations", clipboard: "operations", alert: "operations",
  package: "sales", target: "sales", users: "sales", megaphone: "marketing", calendar: "marketing", receipt: "management", file: "management",
};

/**
 * The board's records go only when asked, and then without people and updates unless those are asked for too.
 * The board itself is untouched.
 */
export function SaveAsTemplate({ board, description, onClose }: { board: BoardRow; description: string | null; onClose: () => void }) {
  const [name, setName] = useState(board.name);
  const [about, setAbout] = useState(description ?? "");
  const [category, setCategory] = useState<TemplateCategory>(() => GUESS[boardIcon(null, board.name)] ?? "projects");
  const [automations, setAutomations] = useState(true);
  const [dashboards, setDashboards] = useState(true);
  const [samples, setSamples] = useState(false);
  const [people, setPeople] = useState(false);
  const [updates, setUpdates] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chord = useChordFormSubmit(!busy);
  const [done, setDone] = useState<{ key: string; name: string; left: string[] } | null>(null);

  async function save() {
    setBusy(true); setError(null);
    const r = await attempt(saveBoardTemplateAction({
      board: board.key, name, description: about, category, automations, dashboards, samples: samples ? { people, updates } : false,
    }));
    setBusy(false);
    if (!r.ok || !r.data) return setError(r.error ?? "The template wasn't saved.");
    setDone(r.data);
  }

  return (
    <Dialog open onClose={onClose}>
      <DialogContent closeLabel="Close" className="sx-tps-dialog">
        {done ? (
          <>
            <DialogTitle><CheckCircle2 size={20} className="sx-tps-ok" aria-hidden /> {done.name} is in Your templates</DialogTitle>
            <DialogDescription>Anyone in the workspace who sets up boards can find it in the template gallery; a manager can use it to make a new board like this one. This board hasn&apos;t changed.</DialogDescription>
            {done.left.length > 0 && (
              <div className="sx-tps-left">
                <b>Left out, so the template stands on its own:</b>
                <ul>{done.left.map((l) => <li key={l}>{l}</li>)}</ul>
              </div>
            )}
            <DialogFooter>
              <button type="button" className="fx-btn fx-btn-ghost" onClick={onClose}>Done</button>
              {/* The form gave way to this, so focus moves here rather than falling to the page. */}
              <Link className="fx-btn fx-btn-primary" href={`/templates?c=yours&t=${done.key}`} autoFocus>See it in the gallery<ArrowRight {...ICON_SM} aria-hidden /></Link>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogTitle>Save as template</DialogTitle>
            <DialogDescription>Make new boards like this one from the template gallery. The template is a copy: changing it, or using it, never touches this board.</DialogDescription>
            <form id="sx-save-tpl" className="sx-tps" noValidate onKeyDown={chord}
              onSubmit={(e) => { e.preventDefault(); if (name.trim()) void save(); else setError("Name the template first."); }}>
              <label className="sx-tps-field"><span>Name</span>
                <input className="fx-input" value={name} maxLength={200} autoFocus aria-required="true" aria-invalid={!!error && !name.trim() || undefined}
                  onChange={(e) => { setName(e.target.value); if (error) setError(null); }} />
              </label>
              <label className="sx-tps-field"><span>What it&apos;s for</span>
                <textarea className="fx-textarea" rows={2} maxLength={2000} value={about} placeholder="One or two lines people read in the gallery" onChange={(e) => setAbout(e.target.value)} />
              </label>
              <label className="sx-tps-field"><span>Show it under</span>
                <Select value={category} onChange={(e) => setCategory(e.target.value as TemplateCategory)}>
                  {TEMPLATE_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
                </Select>
              </label>
              <fieldset className="sx-tps-what">
                <legend>What goes in it</legend>
                <p className="sx-tps-always"><LayoutGrid {...ICON_SM} aria-hidden />Its columns, labels and colours, groups and shared views, always.</p>
                <Switch on={automations} onChange={setAutomations} label="Its automations" />
                <Switch on={dashboards} onChange={setDashboards} label="Dashboards that show only this board" />
                <Switch on={samples} onChange={setSamples} label="Up to 30 of its records, as samples" />
                {samples && (
                  <div className="sx-tps-sub">
                    <Switch on={people} onChange={setPeople} label="Keep the people on them" />
                    <Switch on={updates} onChange={setUpdates} label="Keep their updates" />
                    <p className="sx-tpd-note">Files never go into a template. Whatever you can&apos;t see on the board stays out too.</p>
                  </div>
                )}
              </fieldset>
              {board.visibility === "private" && <p className="sx-tps-warn">This board is private, but its template is seen by everyone who browses templates here.</p>}
              {error && <Alert tone="danger" size="sm" live="assertive">{error}</Alert>}
            </form>
            <DialogFooter>
              <SubmitChordHint className="fx-kbd" />
              <button type="button" className="fx-btn fx-btn-ghost" onClick={onClose}>Cancel</button>
              <button type="submit" form="sx-save-tpl" className="fx-btn fx-btn-primary" disabled={busy}>{busy ? "Saving…" : "Save template"}</button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
