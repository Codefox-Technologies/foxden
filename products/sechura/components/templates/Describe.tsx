"use client";

import { attempt } from "@/lib/ui/attempt";
import { Alert } from "@/packages/brand/react/Notice";
import { Select } from "@/packages/brand/react/controls";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Loader2, Plus, Sparkles, WandSparkles, X } from "lucide-react";
import { describeDraftAction, guidedDraftAction, keepDraftAction, type Draft } from "@/app/(work)/templates/actions";
import { GUIDED_COLUMNS, SPEC_FIELD_TYPES, type GuidedAnswers, type SpecView } from "@/lib/templates/spec";
import { TEMPLATE_CATEGORIES, type TemplateCategory } from "@/lib/templates/look";
import { SubmitChordHint, useChordSubmit } from "@/packages/brand/react/submit-chord";
import { toast } from "@/packages/brand/react/Toaster";
import { ICON_SM } from "@/components/ui/icons";
import { BoardPreview } from "./Preview";
import { useLanding } from "./start";
import { Switch } from "./TemplateDetail";

/**
 * A drafted template is a preview the person chooses to use or keep: never installed unasked. With AI off, the
 * guided start builds one deterministically (lib/templates/compose.ts).
 */

const EXAMPLES = [
  "Services and MOTs for our van fleet",
  "Recruiting for three open roles",
  "Bookings for a small photography studio",
  "Snags on a building site, by floor",
];
const RECORDS = ["Task", "Job", "Request", "Client", "Order", "Asset", "Booking", "Candidate"];
const STAGE_SETS = [["To do", "Doing", "Done"], ["New", "In progress", "Waiting", "Done"], ["Booked", "Confirmed", "Done", "Cancelled"], ["Lead", "Qualified", "Proposal", "Won", "Lost"]];
const VIEWS: Array<{ id: SpecView; name: string }> = [
  { id: "kanban", name: "Kanban" }, { id: "calendar", name: "Calendar" }, { id: "timeline", name: "Timeline" },
  { id: "chart", name: "Chart" }, { id: "form", name: "Form" }, { id: "gallery", name: "Gallery" },
];
const TYPE_NAMES: Record<(typeof SPEC_FIELD_TYPES)[number], string> = {
  text: "Text", long_text: "Long text", number: "Number", currency: "Money", percent: "Percent", date: "Date", date_range: "Dates",
  datetime: "Date and time", person: "Person", people: "People", select: "Choice", tags: "Tags", checkbox: "Checkbox", email: "Email",
  phone: "Phone", url: "Link", rating: "Rating", file: "Files",
};

export function Describe({ ai, admin, initialBrief = "", onKept }: {
  ai: { available: boolean; reason: string | null; off: boolean }; admin: boolean; initialBrief?: string;
  onKept?: (key: string) => void;
}) {
  const [mode, setMode] = useState<"ask" | "guided">(ai.available ? "ask" : "guided");
  const [brief, setBrief] = useState(initialBrief);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ d: Draft; source: "guided" | "assistant" } | null>(null);

  async function ask() {
    setBusy(true); setError(null);
    const r = await attempt(describeDraftAction({ brief }));
    setBusy(false);
    if (r.ok && r.data) return setDraft({ d: r.data, source: "assistant" });
    setError(r.error ?? "The draft didn't come back.");
    if (r.off) setMode("guided");
  }
  const askChord = useChordSubmit(!busy && !!brief.trim() && (() => void ask()));

  return (<>
    {draft && <DraftView draft={draft.d} source={draft.source} admin={admin} onBack={() => setDraft(null)} onKept={onKept} />}
    <div className="sx-tpx" hidden={!!draft}>
      {mode === "ask" ? (
        <div className="sx-tpx-ask">
          <label className="sx-tpx-label" htmlFor="tpx-brief">What do you need to keep track of?</label>
          <textarea id="tpx-brief" className="fx-textarea sx-tpx-brief" rows={3} maxLength={2000} value={brief} autoFocus
            placeholder="A tracker for our van fleet's services and MOTs, with who's driving each van and when each one is due"
            onChange={(e) => setBrief(e.target.value)} onKeyDown={askChord} />
          <div className="sx-tpx-examples" aria-label="Examples">
            {EXAMPLES.map((x) => <button key={x} type="button" className="sx-tpx-chip" onClick={() => setBrief(x)}>{x}</button>)}
          </div>
          {error && <Alert tone="danger" size="sm" live="assertive">{error}</Alert>}
          <div className="sx-tpx-foot">
            <button type="button" className="fx-btn fx-btn-ghost" onClick={() => setMode("guided")}>Answer a few questions instead</button>
            <span className="wl-spacer" />
            <SubmitChordHint className="fx-kbd" />
            <button type="button" className="fx-btn fx-btn-primary" disabled={busy || !brief.trim()} title={!brief.trim() ? "Write what you need first." : undefined} onClick={() => void ask()}>
              {busy ? <><Loader2 {...ICON_SM} className="sx-spin" aria-hidden />Drafting…</> : <><WandSparkles {...ICON_SM} aria-hidden />Draft a template</>}
            </button>
          </div>
          <p className="sx-tpx-fine">The assistant drafts it from what you write here, and nothing else in your workspace. You see it before anything is made.</p>
        </div>
      ) : (
        <>
          {!ai.available && ai.reason && (
            <div className="sx-tpx-off" role="note">
              <Sparkles {...ICON_SM} aria-hidden />
              <div><b>{ai.off ? "AI is off on this server, so answer a few questions instead." : "The assistant can't draft for you right now, so answer a few questions instead."}</b><p>{ai.reason}</p></div>
            </div>
          )}
          {error && <Alert tone="danger" size="sm" live="assertive">{error}</Alert>}
          <Guided brief={brief} onDraft={(d) => setDraft({ d, source: "guided" })} onAsk={ai.available ? () => setMode("ask") : undefined} />
        </>
      )}
    </div>
  </>);
}

function Guided({ brief, onDraft, onAsk }: { brief: string; onDraft: (d: Draft) => void; onAsk?: () => void }) {
  const [name, setName] = useState(brief.length <= 60 ? brief : "");
  const [record, setRecord] = useState("");
  const [stages, setStages] = useState<string[]>(STAGE_SETS[0]!);
  const [newStage, setNewStage] = useState("");
  const [columns, setColumns] = useState<string[]>(["owner", "due", "priority", "notes"]);
  const [custom, setCustom] = useState<GuidedAnswers["custom"]>([]);
  const [customName, setCustomName] = useState("");
  const [customType, setCustomType] = useState<(typeof SPEC_FIELD_TYPES)[number]>("text");
  const [views, setViews] = useState<SpecView[]>(["kanban", "calendar"]);
  const [groupBy, setGroupBy] = useState<GuidedAnswers["groupBy"]>("stage");
  const [category, setCategory] = useState<TemplateCategory>("projects");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = <T,>(list: T[], x: T, max = 99) => (list.includes(x) ? list.filter((y) => y !== x) : list.length < max ? [...list, x] : list);

  const nameRef = useRef<HTMLInputElement>(null);
  async function build() {
    // What's missing is said in place; the button is never just greyed out.
    if (!name.trim()) { setError("Name the board first."); nameRef.current?.focus(); return; }
    if (stages.filter((s) => s.trim()).length < 2) { setError("Give it at least two stages."); return; }
    setBusy(true); setError(null);
    const r = await attempt(guidedDraftAction({ name, record: record || "Item", category, stages, columns, custom, views, groupBy } satisfies GuidedAnswers));
    setBusy(false);
    if (r.ok && r.data) onDraft(r.data);
    else setError(r.error ?? "That didn't build.");
  }

  return (
    <form className="sx-tpg" onSubmit={(e) => { e.preventDefault(); void build(); }} aria-label="Guided start">
      <div className="sx-tpg-q">
        <label className="sx-tpx-label" htmlFor="tpg-name"><span className="sx-tpg-n">1</span>What is the board called?</label>
        <input ref={nameRef} id="tpg-name" className="fx-input sx-tpg-name" value={name} maxLength={80} aria-required="true" autoFocus placeholder="Van servicing"
          aria-invalid={!!error && !name.trim() || undefined} onChange={(e) => { setName(e.target.value); if (error) setError(null); }} />
      </div>
      <div className="sx-tpg-q">
        <span className="sx-tpx-label"><span className="sx-tpg-n">2</span>What is each row?</span>
        <div className="sx-tpg-chips" role="group" aria-label="Each row is a">
          {RECORDS.map((x) => <button key={x} type="button" className="sx-tpx-chip" aria-pressed={record === x} onClick={() => setRecord(x)}>{x}</button>)}
          <input className="fx-input fx-input-sm sx-tpg-other" aria-label="Or call each row" placeholder="Or type one" maxLength={40}
            value={RECORDS.includes(record) ? "" : record} onChange={(e) => setRecord(e.target.value)} />
        </div>
      </div>
      <div className="sx-tpg-q">
        <span className="sx-tpx-label"><span className="sx-tpg-n">3</span>What stages does each one go through?</span>
        <ol className="sx-tpg-stages" aria-label="Stages">
          {stages.map((s, i) => (
            <li key={i} data-colour={i === stages.length - 1 ? "moss" : ["grey", "sky", "indigo", "plum", "sand", "clay", "teal", "rose"][i % 8]}>
              <input className="sx-tpg-stage" value={s} maxLength={60} aria-label={`Stage ${i + 1}`} onChange={(e) => setStages(stages.map((x, j) => (j === i ? e.target.value : x)))} />
              {stages.length > 2 && <button type="button" className="sx-tpg-x" aria-label={`Remove ${s}`} onClick={() => setStages(stages.filter((_, j) => j !== i))}><X size={12} aria-hidden /></button>}
            </li>
          ))}
          {stages.length < 10 && (
            <li className="sx-tpg-addstage">
              <input className="sx-tpg-stage" value={newStage} maxLength={60} placeholder="Add a stage" aria-label="Add a stage" onChange={(e) => setNewStage(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && newStage.trim()) { e.preventDefault(); setStages([...stages.slice(0, -1), newStage.trim(), stages[stages.length - 1]!]); setNewStage(""); } }} />
            </li>
          )}
        </ol>
        <div className="sx-tpg-sets">
          <span>Or start from:</span>
          {STAGE_SETS.map((set) => <button key={set.join()} type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={() => setStages(set)}>{set.join(", ")}</button>)}
        </div>
        <p className="sx-tpx-fine">The last stage finishes the work. Rename and recolour any of them on the board later.</p>
      </div>
      <div className="sx-tpg-q">
        <span className="sx-tpx-label"><span className="sx-tpg-n">4</span>What do you want to know about each one?</span>
        <div className="sx-tpg-chips" role="group" aria-label="Columns">
          {GUIDED_COLUMNS.map((c) => <button key={c.id} type="button" className="sx-tpx-chip" aria-pressed={columns.includes(c.id)} onClick={() => setColumns(toggle(columns, c.id))}>{c.name}</button>)}
          {custom.map((c, i) => (
            <span key={i} className="sx-tpx-chip" aria-pressed="true">{c.name} <small>{TYPE_NAMES[c.type]}</small>
              <button type="button" className="sx-tpg-x" aria-label={`Remove ${c.name}`} onClick={() => setCustom(custom.filter((_, j) => j !== i))}><X size={12} aria-hidden /></button>
            </span>
          ))}
        </div>
        <div className="sx-tpg-custom">
          <input className="fx-input fx-input-sm" placeholder="Your own column, like Registration" aria-label="Your own column" maxLength={60} value={customName} onChange={(e) => setCustomName(e.target.value)} />
          <Select className="fx-select-sm" aria-label="Its type" value={customType} onChange={(e) => setCustomType(e.target.value as typeof customType)}>
            {SPEC_FIELD_TYPES.filter((t) => t !== "select" && t !== "tags").map((t) => <option key={t} value={t}>{TYPE_NAMES[t]}</option>)}
          </Select>
          <button type="button" className="fx-btn fx-btn-sm" disabled={!customName.trim() || custom.length >= 8}
            onClick={() => { setCustom([...custom, { name: customName.trim(), type: customType }]); setCustomName(""); }}><Plus {...ICON_SM} aria-hidden />Add</button>
        </div>
      </div>
      <div className="sx-tpg-q">
        <span className="sx-tpx-label"><span className="sx-tpg-n">5</span>How do you want to see it?</span>
        <div className="sx-tpg-chips" role="group" aria-label="Views">
          <span className="sx-tpx-chip" aria-pressed="true" aria-disabled="true">Table</span>
          {VIEWS.map((v) => <button key={v.id} type="button" className="sx-tpx-chip" aria-pressed={views.includes(v.id)} onClick={() => setViews(toggle(views, v.id, 3))}>{v.name}</button>)}
        </div>
        <div className="sx-tpg-row">
          <label>Group the table by
            <Select className="fx-select-sm" value={groupBy} onChange={(e) => setGroupBy(e.target.value as typeof groupBy)}>
              <option value="stage">Stage</option><option value="priority">Priority</option><option value="none">Nothing</option>
            </Select>
          </label>
          <label>Show it under
            <Select className="fx-select-sm" value={category} onChange={(e) => setCategory(e.target.value as TemplateCategory)}>
              {TEMPLATE_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
            </Select>
          </label>
        </div>
      </div>
      {error && <Alert tone="danger" size="sm" live="assertive">{error}</Alert>}
      <div className="sx-tpx-foot">
        {onAsk ? <button type="button" className="fx-btn fx-btn-ghost" onClick={onAsk}><WandSparkles {...ICON_SM} aria-hidden />Describe it instead</button> : <span />}
        <button type="submit" className="fx-btn fx-btn-primary" disabled={busy}>
          {busy ? "Building…" : <>Build the template<ArrowRight {...ICON_SM} aria-hidden /></>}
        </button>
      </div>
    </form>
  );
}

function DraftView({ draft, source, admin, onBack, onKept }: { draft: Draft; source: "guided" | "assistant"; admin: boolean; onBack: () => void; onKept?: (key: string) => void }) {
  const land = useLanding();
  const router = useRouter();
  const [samples, setSamples] = useState(draft.preview.samples > 0);
  const [busy, setBusy] = useState<"use" | "keep" | null>(null);
  const [error, setError] = useState<{ text: string; reauth: boolean } | null>(null);
  async function keep(use: boolean) {
    setBusy(use ? "use" : "keep"); setError(null);
    const r = await attempt(keepDraftAction({ file: draft.file, fixtures: samples ? draft.fixtures : null, source, use, samples }));
    setBusy(null);
    if (!r.ok || !r.data) return setError({ text: r.error ?? "That didn't work.", reauth: r.code === "reauth_required" });
    if (r.data.used) return land(r.data.used);
    toast(`${draft.name} is in Your templates.`, { tone: "success" });
    if (onKept) return onKept(r.data.key);
    router.push(`/templates?c=yours&t=${r.data.key}`);
  }
  const p = draft.preview;
  return (
    <div className="sx-tpd sx-tpd-draft">
      <div className="sx-tpd-preview"><BoardPreview preview={p} /></div>
      <aside className="sx-tpd-side">
        <p className="sx-tpd-cat">{source === "assistant" ? "Drafted by the assistant" : "Built from your answers"}</p>
        <h2 className="sx-tpd-name">{draft.name}</h2>
        <p className="sx-tpd-desc">{draft.summary}</p>
        <h3 className="sx-tpd-h">What's inside</h3>
        <ul className="sx-tpd-inside">
          {p.boards.map((b) => <li key={b.key}><span><b>{b.name}</b> {b.views.map((v) => v.name).join(", ")}</span></li>)}
          <li><span><b>Columns</b> {p.fields.join(", ")}</span></li>
          {p.automations.map((a) => <li key={a}><span><b>Automation</b> {a}, waiting for your approval</span></li>)}
        </ul>
        {p.samples > 0 && <Switch on={samples} onChange={setSamples} label={`Add the ${p.samples} sample records`} />}
        {error && <Alert tone="danger" size="sm" live="assertive">{error.text}{error.reauth && <> <Link href="/reauth" target="_blank">Confirm it&apos;s you</Link></>}</Alert>}
        <div className="sx-tpd-actions sx-tpd-actions-col">
          {admin && <button type="button" className="fx-btn fx-btn-primary fx-btn-touch sx-tpd-go" disabled={!!busy} onClick={() => void keep(true)}>
            {busy === "use" ? <><Loader2 {...ICON_SM} className="sx-spin" aria-hidden />Setting it up…</> : <>Use this template<ArrowRight {...ICON_SM} aria-hidden /></>}</button>}
          <button type="button" className="fx-btn" disabled={!!busy} onClick={() => void keep(false)}>{busy === "keep" ? "Saving…" : "Keep it in Your templates"}</button>
          <button type="button" className="fx-btn fx-btn-ghost" onClick={onBack}><ArrowLeft {...ICON_SM} aria-hidden />Change it</button>
        </div>
        <p className="sx-tpx-fine">Nothing is made until you choose. Every column, stage and view can be changed on the board afterwards.</p>
      </aside>
    </div>
  );
}
