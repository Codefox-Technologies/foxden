"use client";

import { attempt } from "@/lib/ui/attempt";
import { Alert } from "@/packages/brand/react/Notice";
import { PageHead } from "@/components/shell/PageHead";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight, Bookmark, BriefcaseBusiness, FolderKanban, Gauge, Globe, Layers, LayoutGrid, Megaphone, Search, Target, Upload, Users, WandSparkles, Workflow, Wrench, X,
} from "lucide-react";
import type { GalleryCard } from "@/templates/gallery";
import { TEMPLATE_CATEGORIES } from "@/lib/templates/look";
import { archiveTemplateAction, importTemplateAction } from "@/app/(work)/templates/actions";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { EmptyState } from "@/packages/brand/react/feedback";
import { toast } from "@/packages/brand/react/Toaster";
import { TemplateTile } from "./TemplateTile";
import { ICON_SM } from "@/components/ui/icons";
import { MiniBoard } from "./Preview";
import { insideLine, TemplateDetail } from "./TemplateDetail";
import { Describe } from "./Describe";
import { useStart } from "./start";

const CATEGORY_ICON: Record<string, typeof Target> = {
  sales: Target, projects: FolderKanban, marketing: Megaphone, people: Users, operations: Wrench, management: Gauge,
};

export interface GalleryProps {
  cards: GalleryCard[];
  admin: boolean;
  teams: Array<{ key: string; name: string }>;
  ai: { available: boolean; reason: string | null; off: boolean };
  initial: { category: string; query: string; preview: string | null; describe: boolean };
}

export function TemplateGallery({ cards, admin, teams, ai, initial }: GalleryProps) {
  const router = useRouter();
  const confirm = useConfirm();
  const [category, setCategory] = useState(initial.category);
  const [query, setQuery] = useState(initial.query);
  const [open, setOpen] = useState<string | null>(initial.preview);
  const [focus, setFocus] = useState<"how" | null>(null);
  const [describing, setDescribing] = useState(initial.describe);
  const [brief, setBrief] = useState("");
  const [importing, setImporting] = useState(false);
  const search = useRef<HTMLInputElement>(null);

  // The address follows what's on screen (a link to a template opens it), without a round trip.
  useEffect(() => {
    const p = new URLSearchParams();
    if (category !== "all") p.set("c", category);
    if (query.trim()) p.set("q", query.trim());
    if (open) p.set("t", open);
    if (describing) p.set("describe", "1");
    const next = `/templates${p.size ? `?${p}` : ""}`;
    if (`${location.pathname}${location.search}` !== next) history.replaceState(history.state, "", next);
  }, [category, query, open, describing]);

  const q = query.trim().toLowerCase();
  const shown = useMemo(() => cards.filter((c) => {
    if (q) return [c.name, c.summary, c.description, ...c.preview.boards.map((b) => b.name)].some((t) => t.toLowerCase().includes(q));
    if (category === "all") return true;
    if (category === "yours") return c.kind === "workspace";
    if (category === "solutions") return c.tier === "solution";
    return c.look.category === category && c.kind !== "workspace";
  }), [cards, category, q]);
  const counts = useMemo(() => Object.fromEntries([
    ["all", cards.length], ["yours", cards.filter((c) => c.kind === "workspace").length], ["solutions", cards.filter((c) => c.tier === "solution").length],
    ...TEMPLATE_CATEGORIES.map((cat) => [cat.key, cards.filter((c) => c.look.category === cat.key && c.kind !== "workspace").length]),
  ]), [cards]);
  const current = cards.find((c) => c.key === open) ?? null;
  const heading = q ? `Templates matching "${query.trim()}"` : category === "all" ? "All templates" : category === "yours" ? "Your templates"
    : category === "solutions" ? "Solutions" : TEMPLATE_CATEGORIES.find((c) => c.key === category)?.name ?? "Templates";
  const solutions = shown.filter((c) => c.tier === "solution");
  const starters = shown.filter((c) => c.tier === "starter");
  const yours = shown.filter((c) => c.tier === "workspace");
  const openCard = (key: string, at: "how" | null = null) => { setFocus(at); setOpen(key); };

  async function archive(id: string) {
    const card = cards.find((c) => c.own?.id === id);
    if (!(await confirm({ title: `Remove ${card?.name ?? "this template"}?`, message: "It goes from the gallery. Boards already made from it stay as they are.", confirmLabel: "Remove" }))) return;
    const r = await attempt(archiveTemplateAction({ id }));
    if (!r.ok) return void toast(r.error ?? "It wasn't removed.", { tone: "danger" });
    setOpen(null);
    toast(`${card?.name ?? "The template"} is gone from the gallery.`, { tone: "success" });
    router.refresh();
  }

  return (
    <div className="sx-tg">
      <PageHead title="Templates" description="Preview a board with sample records, then adapt it to your team."
        actions={<>
          <button type="button" className="fx-btn" onClick={() => setImporting(true)}><Upload {...ICON_SM} aria-hidden />Import</button>
          <button type="button" className="fx-btn fx-btn-primary" onClick={() => setDescribing(true)}><WandSparkles {...ICON_SM} aria-hidden />Describe what you need</button>
        </>} />

      <div className="sx-tg-body">
        <nav className="sx-tg-side" aria-label="Template categories">
          <label className="sx-tg-search">
            <Search size={16} strokeWidth={2} aria-hidden />
            <input ref={search} type="search" data-fx-search placeholder="Search templates" aria-label="Search templates" value={query} onChange={(e) => setQuery(e.target.value)} />
            {query && <button type="button" aria-label="Clear the search" onClick={() => { setQuery(""); search.current?.focus(); }}><X size={14} aria-hidden /></button>}
          </label>
          <ul className="sx-tg-cats">
            {[{ key: "all", name: "All templates", Icon: LayoutGrid }, { key: "solutions", name: "Solutions", Icon: Layers }, { key: "yours", name: "Your templates", Icon: Bookmark },
              ...TEMPLATE_CATEGORIES.map((c) => ({ key: c.key as string, name: c.name, Icon: CATEGORY_ICON[c.key] ?? BriefcaseBusiness })).filter((c) => counts[c.key])].map(({ key, name, Icon }) => (
              <li key={key}>
                <button type="button" className="sx-tg-cat" aria-current={!q && category === key ? "true" : undefined} onClick={() => { setCategory(key); setQuery(""); }}>
                  <Icon size={16} strokeWidth={1.9} aria-hidden /><span>{name}</span><small>{counts[key]}</small>
                </button>
                {key === "yours" && <hr className="sx-tg-rule" />}
              </li>
            ))}
          </ul>
        </nav>

        <section className="sx-tg-main" aria-labelledby="tg-heading">
          <div className="sx-tg-mainhead">
            <h2 id="tg-heading" className="sx-tg-h">{heading}</h2>
            <span className="sx-tg-count">{shown.length} {shown.length === 1 ? "template" : "templates"}</span>
          </div>

          {category === "yours" && !q && !shown.length ? (
            <EmptyState bare moment="empty" title="No templates of your own yet"
              hint="Save any board as a template from its … menu, describe one, or import a template file from another install." />
          ) : !shown.length ? (
            <EmptyState bare filtered title={`No templates match "${query.trim()}"`} hint="Try another word, or describe what you need and get one made."
              action={<button type="button" className="fx-btn fx-btn-primary" onClick={() => { setBrief(query); setDescribing(true); }}><WandSparkles {...ICON_SM} aria-hidden />Describe it instead</button>} />
          ) : category === "yours" ? (
            <ul className="sx-tg-grid">{yours.map((c) => <Card key={c.key} card={c} admin={admin} onOpen={() => openCard(c.key)} />)}</ul>
          ) : (
            <>
              {solutions.length > 0 && (
                <section className="sx-tg-tier" aria-labelledby="tg-solutions">
                  {category !== "solutions" && (
                    <div className="sx-tg-tierhead">
                      <h3 id="tg-solutions" className="sx-tg-tiername"><Layers size={16} strokeWidth={2} aria-hidden />Solutions</h3>
                      <p className="sx-tg-tierwhy">Connected boards with automations, approvals, dashboards and a portal.</p>
                    </div>
                  )}
                  <ul className="sx-tg-grid sx-tg-grid-sol">
                    {solutions.map((c) => <SolutionCard key={c.key} card={c} onOpen={(at) => openCard(c.key, at)} />)}
                  </ul>
                </section>
              )}
              {starters.length > 0 && (
                <section className="sx-tg-tier" aria-labelledby="tg-starters">
                  <div className="sx-tg-tierhead">
                    <h3 id="tg-starters" className="sx-tg-tiername"><LayoutGrid size={16} strokeWidth={2} aria-hidden />Starters</h3>
                    <p className="sx-tg-tierwhy">One job on a board or two, ready in a click.</p>
                  </div>
                  <ul className="sx-tg-grid">{starters.map((c) => <Card key={c.key} card={c} admin={admin} onOpen={() => openCard(c.key)} />)}</ul>
                </section>
              )}
              {yours.length > 0 && (
                <section className="sx-tg-tier" aria-labelledby="tg-yours">
                  <div className="sx-tg-tierhead"><h3 id="tg-yours" className="sx-tg-tiername"><Bookmark size={16} strokeWidth={2} aria-hidden />Your templates</h3></div>
                  <ul className="sx-tg-grid">{yours.map((c) => <Card key={c.key} card={c} admin={admin} onOpen={() => openCard(c.key)} />)}</ul>
                </section>
              )}
            </>
          )}
        </section>
      </div>

      <Dialog open={!!current} onOpenChange={(o) => { if (!o) setOpen(null); }}>
        <DialogContent size="xl" closeLabel="Close" className="sx-tpd-dialog">
          {current && <>
            <DialogTitle className="fx-sr-only">{current.name}</DialogTitle>
            <TemplateDetail key={current.key} card={current} admin={admin} teams={teams} onArchive={archive} focus={focus} />
          </>}
        </DialogContent>
      </Dialog>

      <Dialog open={describing} onOpenChange={(o) => { if (!o) setDescribing(false); }}>
        <DialogContent size="xl" closeLabel="Close" className="sx-tpx-dialog">
          <DialogTitle>Describe what you need</DialogTitle>
          {describing && <Describe ai={ai} admin={admin} initialBrief={brief}
            onKept={(key) => { setDescribing(false); setQuery(""); setCategory("yours"); setOpen(key); router.refresh(); }} />}
        </DialogContent>
      </Dialog>

      <ImportTemplate open={importing} onClose={() => setImporting(false)} onDone={(key) => { setImporting(false); setCategory("yours"); setOpen(key); router.refresh(); }} />
    </div>
  );
}

function Card({ card, admin, onOpen }: { card: GalleryCard; admin: boolean; onOpen: () => void }) {
  const { state, start } = useStart();
  const quick = admin && !card.inUse && card.kind !== "package" && !card.roles.length;
  return (
    <li className="sx-tg-cell">
      <article className="sx-tg-card" data-colour={card.look.colour} data-template={card.key}>
        <button type="button" className="sx-tg-hit" onClick={onOpen} aria-label={`${card.name}: preview`} />
        <MiniBoard preview={card.preview} colour={card.look.colour} icon={card.look.icon} />
        <div className="sx-tg-cardbody">
          <div className="sx-tg-cardname"><TemplateTile colour={card.look.colour} icon={card.look.icon} size="md" /><h3>{card.name}</h3></div>
          <p className="sx-tg-summary">{card.summary}</p>
          <p className="sx-tg-inside">{insideLine(card)}</p>
        </div>
        <div className="sx-tg-cardfoot">
          {card.inUse ? <span className="sx-tg-badge" data-colour="moss">In use</span>
            : card.kind === "package" ? <span className="sx-tg-badge" data-colour="indigo">Solution</span>
            : card.kind === "workspace" ? <span className="sx-tg-badge" data-colour="plum">Yours</span>
            : card.preview.samples ? <span className="sx-tg-badge-quiet">{card.preview.samples} sample records</span> : <span />}
          {quick ? (
            <button type="button" className="fx-btn fx-btn-primary fx-btn-sm sx-tg-use" disabled={state.status === "busy"}
              onClick={() => void start({ key: card.key, name: card.name, samples: card.preview.samples > 0 })}>
              {state.status === "busy" ? "Setting up…" : "Use"}
            </button>
          ) : card.inUse?.board ? (
            <a className="fx-btn fx-btn-sm sx-tg-use" href={`/b/${card.inUse.board}`}>Open</a>
          ) : <span className="sx-tg-more">Preview<ArrowRight size={14} aria-hidden /></span>}
        </div>
        {state.status === "error" && <p role="alert" className="sx-tg-err">{state.message}{state.reauth && <> <Link href="/reauth" target="_blank">Confirm it&apos;s you</Link></>}</p>}
      </article>
    </li>
  );
}

const n = (x: number | undefined) => x ?? 0;

function SolutionCard({ card, onOpen }: { card: GalleryCard; onOpen: (at: "how" | null) => void }) {
  const boards = card.preview.boards.map((b) => b.name);
  const stats = [
    { Icon: LayoutGrid, n: card.counts.boards, one: "board" }, { Icon: Workflow, n: card.counts.automations, one: "automation" },
    { Icon: Gauge, n: card.counts.dashboards, one: "dashboard" }, { Icon: Globe, n: n(card.counts.portal), one: "portal section" },
  ].filter((x) => x.n > 0);
  return (
    <li className="sx-tg-cell">
      <article className="sx-tg-card sx-tg-sol" data-colour={card.look.colour} data-template={card.key}>
        <button type="button" className="sx-tg-hit" onClick={() => onOpen(null)} aria-label={`${card.name}: preview`} />
        <MiniBoard preview={card.preview} colour={card.look.colour} icon={card.look.icon} />
        <div className="sx-tg-solbody">
          <div className="sx-tg-solname">
            <TemplateTile colour={card.look.colour} icon={card.look.icon} size="md" />
            <div><p className="sx-tg-solcat">Solution · {TEMPLATE_CATEGORIES.find((c) => c.key === card.look.category)?.name ?? "Templates"}</p><h3>{card.name}</h3></div>
          </div>
          <p className="sx-tg-solsummary">{card.summary}</p>
          <ul className="sx-tg-stats" aria-label="What's inside">
            {stats.map(({ Icon, n: x, one }) => <li key={one}><Icon size={14} strokeWidth={2} aria-hidden /><b>{x}</b> {x === 1 ? one : `${one}s`}</li>)}
          </ul>
          <p className="sx-tg-solboards" title={boards.join(", ")}>{boards.slice(0, 6).join(" · ")}{boards.length > 6 ? ` · ${boards.length - 6} more` : ""}</p>
          <div className="sx-tg-cardfoot sx-tg-solfoot">
            {card.inUse && <span className="sx-tg-badge" data-colour="moss">In use</span>}
            {card.guide && <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm sx-tg-use" onClick={() => onOpen("how")}>How it works</button>}
            <span className="sx-tg-more">Preview<ArrowRight size={14} aria-hidden /></span>
          </div>
        </div>
      </article>
    </li>
  );
}

function ImportTemplate({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (key: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  const [file, setFile] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    if (!text) return;
    setBusy(true); setError(null);
    const r = await attempt(importTemplateAction({ text }));
    setBusy(false);
    if (!r.ok || !r.data) return setError(r.error ?? "That template wasn't imported.");
    toast(`${r.data.name} is in Your templates.`, { tone: "success" });
    setText(null); setFile("");
    onDone(r.data.key);
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent closeLabel="Close">
        <DialogTitle>Import a template</DialogTitle>
        <DialogDescription>A template file downloaded from another install, or a template package&apos;s template.json. It goes into Your templates; nothing is made until someone uses it.</DialogDescription>
        <label className="sx-tg-drop">
          <Upload size={20} aria-hidden />
          <span>{file || "Choose a template file (.json)"}</span>
          <input type="file" accept="application/json,.json" className="fx-sr-only" onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            setFile(f.name); setError(null); setText(await f.text());
          }} />
        </label>
        {error && <Alert tone="danger" size="sm" live="assertive">{error}</Alert>}
        <DialogFooter>
          <button type="button" className="fx-btn fx-btn-ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="fx-btn fx-btn-primary" disabled={!text || busy} title={!text ? "Choose a template file first." : undefined} onClick={() => void go()}>{busy ? "Importing…" : "Import"}</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
