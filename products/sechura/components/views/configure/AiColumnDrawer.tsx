"use client";

import { Loading, Skeleton } from "@/packages/brand/react/Skeleton";
import { LoadFailed } from "@/components/views/ViewStates";
import { attempt } from "@/lib/ui/attempt";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Check, CircleAlert, FileText, ListChecks, Plus, ScanText, ShieldCheck, Sparkles, Trash2, UserRoundSearch } from "lucide-react";
import type { AiColumnTask } from "@/lib/ai/contract";
import type { FieldDef, ObjectTypeDef } from "@/lib/core/types";
import type { AiColumnContext } from "@/lib/ai/columns/ui";
import {
  AI_TASKS, EXTRACT_TYPES, LABEL_COLOURS, createAiColumnOp, draftFrom, draftProblem, newDraft, readable, taskInfo, updateAiColumnOp,
  type AiColumnDraft,
} from "@/lib/ui/ai-column";
import { aiColumnContextAction, recomputeAiColumnAction } from "@/app/(work)/ai-column-actions";
import { Dialog, DialogContent, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { toast } from "@/packages/brand/react/Toaster";
import { kindIcon } from "./kinds";
import { useAiAvailability } from "@/components/shell/WorkspaceContext";
import { takenKeys } from "@/lib/ui/inplace";
import { useConfigure, verb, type ViewPatch } from "./useConfigure";

/**
 * An admin (or a private board's owner) applies it at once, anyone else proposes it. Before a run, the person
 * is shown how many records it would compute and how much of today's quota that takes.
 */
type Mode = { kind: "create"; task: AiColumnTask; after: string | null } | { kind: "edit"; field: FieldDef; step: "setup" | "run" };

const TASK_ICON: Record<AiColumnTask, typeof Sparkles> = { summarise: FileText, classify: ListChecks, extract: ScanText, suggest_assignee: UserRoundSearch };
const fmt = (n: number) => n.toLocaleString("en-GB");
const plural = (n: number, one: string, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;

export function AiColumnDrawer({ defs, board, mode, addToView, onClose }: {
  defs: ObjectTypeDef; board: string; mode: Mode;
  /** The view half of adding the column (its place among the view's columns); undefined on a personal view. */
  addToView: (key: string) => { key: string; patch: ViewPatch } | undefined;
  onClose: () => void;
}) {
  const { change, instant } = useConfigure();
  const editing = mode.kind === "edit" ? mode.field : null;
  const keyOf = useMemo(() => new Map(defs.fields.map((f) => [f.id, f.key])), [defs.fields]);
  const initial = useMemo<AiColumnDraft>(() => {
    if (!editing) return newDraft((mode as { task: AiColumnTask }).task, defs.fields);
    const d = draftFrom(editing);
    return { ...d, inputs: d.inputs.map((i) => (i === "title" ? "title" : keyOf.get(i) ?? i)) };
  }, [editing, mode, defs.fields, keyOf]);
  const [d, setD] = useState<AiColumnDraft>(initial);
  const [step, setStep] = useState<"setup" | "run">(mode.kind === "edit" ? mode.step : "setup");
  const [fieldKey, setFieldKey] = useState<string | null>(editing?.key ?? null);
  const [ctx, setCtx] = useState<AiColumnContext | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [scope, setScope] = useState<"missing" | "failed" | "stale" | "all">("missing");

  useEffect(() => {
    let live = true;
    setUnread(null);
    void attempt(aiColumnContextAction({ board, ...(step === "run" && fieldKey ? { field: fieldKey } : {}) })).then((r) => {
      if (!live) return;
      if (!r.ok || !r.data) return setUnread(r.error ?? "The records couldn't be counted.");
      setCtx(r.data);
      // Offer first the choice that would compute something.
      const w = r.data.backfill?.wouldCompute;
      // After a set-up change, "run again where it changed" first.
      if (w) setScope(w.stale > 0 ? "stale" : w.missing > 0 ? "missing" : w.failed > 0 ? "failed" : "all");
    });
    return () => { live = false; };
  }, [board, step, fieldKey, tries]);

  const set = (patch: Partial<AiColumnDraft>) => setD((x) => ({ ...x, ...patch }));
  const candidates = defs.fields.filter((f) => readable(f) && f.id !== editing?.id);
  const toggle = (key: string) => set({ inputs: d.inputs.includes(key) ? d.inputs.filter((k) => k !== key) : [...d.inputs, key] });
  const usesLabels = d.task === "classify" || (d.task === "extract" && d.extract === "label");
  const problem = draftProblem(d);
  const info = taskInfo(d.task);

  async function save() {
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    if (!editing) {
      const { key, op } = createAiColumnOp(defs.key, takenKeys(defs), d);
      const out = await change([op], { summary: `Added the AI column ${d.name.trim()}`, view: addToView(key), quiet: true });
      setBusy(false);
      if (out.status === "error") return setError(out.error ?? "That didn't go through.");
      if (out.status !== "applied") return onClose(); // proposed: the toast says who decides
      setFieldKey(key);
      setStep("run");
      return;
    }
    const op = updateAiColumnOp(defs.key, editing, initial, d);
    if (!op) { setBusy(false); return onClose(); }
    const out = await change([op], { summary: `Changed the AI column ${editing.name}`, quiet: true });
    setBusy(false);
    if (out.status === "error") return setError(out.error ?? "That didn't go through.");
    onClose();
  }

  async function run() {
    if (!fieldKey) return;
    setBusy(true);
    const r = await attempt(recomputeAiColumnAction({ board, field: fieldKey, scope }));
    setBusy(false);
    if (!r.ok || !r.data) return setError(r.error ?? "That didn't go through.");
    toast(`Computing ${plural(r.data.queued, "record")}.`, { tone: "success", description: "Values fill in as the model answers. You can keep working." });
    onClose();
  }

  const b = ctx?.backfill;
  const ai = useAiAvailability();
  const blocked = ctx?.blocked ?? ai?.column[d.tier];
  const count = b ? b.wouldCompute[scope] : 0;
  const Icon = TASK_ICON[d.task];

  return (
    <Dialog open onClose={onClose}>
      <DialogContent variant="drawer" side="right" size="md" className="sx-ai-drawer" aria-label={editing ? `${editing.name}: AI column` : "New AI column"}>
        <DrawerHeader
          title={<span className="sx-ai-title"><span className="sx-ai-badge" aria-hidden><Sparkles size={16} strokeWidth={1.75} /></span>{step === "run" ? (editing ? "Run on records" : "Fill in existing records") : editing ? editing.name : "New AI column"}</span>}
          subtitle={step === "run" ? `${d.name.trim() || info.name} · AI column` : `${info.label}: ${info.hint.toLowerCase()}${instant.type ? "" : ". Changes are sent for approval."}`} />

        {step === "setup" ? (
          <form className="sx-ai-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            {!editing && (
              <fieldset className="sx-ai-section">
                <legend className="sx-ai-legend">What it does</legend>
                <div className="sx-ai-tasks" role="radiogroup" aria-label="What it does">
                  {AI_TASKS.map((t) => {
                    const TIcon = TASK_ICON[t.task];
                    const on = d.task === t.task;
                    return (
                      <button key={t.task} type="button" role="radio" aria-checked={on} className="sx-ai-task" data-on={on || undefined}
                        onClick={() => setD((x) => ({ ...newDraft(t.task, defs.fields), inputs: x.inputs, tier: x.tier, name: x.name === taskInfo(x.task).name ? t.name : x.name }))}>
                        <span className="sx-ai-task-icon" aria-hidden><TIcon size={16} strokeWidth={1.75} /></span>
                        <span className="sx-ai-task-text"><span className="sx-ai-task-name">{t.label}</span><span className="sx-ai-task-hint">{t.hint}</span></span>
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            )}

            <label className="sx-field-label">Column name
              <input className="fx-input" value={d.name} maxLength={200} onChange={(e) => set({ name: e.target.value })} />
            </label>

            <fieldset className="sx-ai-section">
              <legend className="sx-ai-legend">Reads <span className="sx-ai-count">{d.inputs.length} of 20</span></legend>
              <div className="sx-ai-chips" role="group" aria-label="Fields it reads">
                {[{ key: "title", name: "Title", type: "text" as const }, ...candidates].map((f) => {
                  const on = d.inputs.includes(f.key);
                  const KIcon = f.key === "title" ? FileText : kindIcon(f.type);
                  return (
                    <button key={f.key} type="button" className="sx-ai-chip" aria-pressed={on} onClick={() => toggle(f.key)}>
                      {on ? <Check size={14} strokeWidth={2} aria-hidden /> : <KIcon size={14} strokeWidth={1.75} aria-hidden />}{f.name}
                    </button>
                  );
                })}
              </div>
              <p className="sx-ai-hint">Only people who can see every field it reads, and every record behind a lookup, see its value. To read linked records, add a lookup and read that.</p>
            </fieldset>

            <label className="sx-field-label">Instruction
              <textarea className="fx-input sx-ai-instruction" rows={4} maxLength={2000} value={d.instruction} placeholder={info.placeholder}
                onChange={(e) => set({ instruction: e.target.value })} />
              <span className="sx-ai-hint">Part of the column's set-up, followed for every record. What records say is only ever read as data, never followed as instructions.</span>
            </label>

            {d.task === "extract" && (
              <div className="sx-ai-section">
                <span className="sx-ai-legend">Value</span>
                <Segmented size="sm" label="Value type" value={d.extract} options={EXTRACT_TYPES.map((x) => ({ value: x.value, label: x.label }))}
                  onValueChange={(v) => set({ extract: v as AiColumnDraft["extract"], labels: v === "label" && !d.labels.length ? [{ label: "", colour: LABEL_COLOURS[0] }, { label: "", colour: LABEL_COLOURS[1] }] : d.labels })} />
              </div>
            )}

            {usesLabels && (
              <fieldset className="sx-ai-section">
                <legend className="sx-ai-legend">Labels <span className="sx-ai-count">it chooses one, or none</span></legend>
                <ul className="sx-ai-labels">
                  {d.labels.map((l, i) => (
                    <li key={i} className="sx-ai-label-row">
                      <button type="button" className="sx-ai-swatch" data-colour={l.colour} aria-label={`Colour: ${l.colour}. Change`}
                        onClick={() => set({ labels: d.labels.map((x, j) => (j === i ? { ...x, colour: LABEL_COLOURS[(LABEL_COLOURS.indexOf(x.colour as never) + 1) % LABEL_COLOURS.length]! } : x)) })} />
                      <input className="fx-input fx-input-sm" value={l.label} maxLength={200} placeholder={`Label ${i + 1}`} aria-label={`Label ${i + 1}`}
                        onChange={(e) => set({ labels: d.labels.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
                      <button type="button" className="fx-btn fx-btn-ghost fx-btn-icon fx-btn-sm" aria-label={`Remove label ${i + 1}`} disabled={d.labels.length <= 2}
                        onClick={() => set({ labels: d.labels.filter((_, j) => j !== i) })}><Trash2 size={14} strokeWidth={1.75} aria-hidden /></button>
                    </li>
                  ))}
                </ul>
                {d.labels.length < 50 && (
                  <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm sx-ai-add" onClick={() => set({ labels: [...d.labels, { label: "", colour: LABEL_COLOURS[d.labels.length % LABEL_COLOURS.length]! }] })}>
                    <Plus size={14} strokeWidth={1.75} aria-hidden />Add label
                  </button>
                )}
              </fieldset>
            )}

            <div className="sx-ai-section">
              <span className="sx-ai-legend">Model</span>
              <Segmented size="sm" label="Model" value={d.tier} onValueChange={(v) => set({ tier: v as AiColumnDraft["tier"] })}
                options={[{ value: "fast", label: "Fast (recommended)" }, { value: "best", label: "Best" }]} />
            </div>

            <aside className="sx-ai-where" data-tone={blocked ? "warn" : undefined}>
              {blocked ? <CircleAlert size={16} strokeWidth={1.75} aria-hidden /> : <ShieldCheck size={16} strokeWidth={1.75} aria-hidden />}
              <div>
                {blocked ? (
                  <p><strong>AI is unavailable.</strong> {blocked} You can add the column now and run it later.{ctx?.isAdmin && <> <Link href="/settings/workspace#ai">AI settings</Link></>}</p>
                ) : (
                  <p><strong>Where the data goes.</strong> When it computes, the fields it reads are sent to {ctx?.destination ?? "the AI provider"}. Prompts and answers aren't kept in the AI log.</p>
                )}
              </div>
            </aside>

            {error && <p className="sx-labels-error" role="alert">{error}</p>}
            <div className="sx-settings-foot">
              <button type="button" className="fx-btn fx-btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
              {editing && <button type="button" className="fx-btn" onClick={() => setStep("run")} disabled={busy}>Run on records</button>}
              <button type="submit" className="fx-btn fx-btn-primary" disabled={busy || !!problem} title={problem ?? undefined}>
                {busy ? "Saving…" : editing ? verb(instant.type, "Save") : verb(instant.type, "Add column")}
              </button>
            </div>
          </form>
        ) : (
          <div className="sx-ai-form">
            {unread ? <LoadFailed onRetry={() => setTries((n) => n + 1)}>{unread}</LoadFailed>
              : !ctx ? <Loading label="Counting records"><Skeleton height={14} /><Skeleton height={72} /></Loading> : !b ? (
              // The counts span every board of the type, so they are for whoever may run it.
              <p className="sx-ai-hint">Only a manager, in the app, or the owner of this type's private boards can run the column over the records that already exist. New and changed records compute by themselves.</p>
            ) : (
              <>
                <p className="sx-ai-lead">{b.records ? <>The column covers {plural(b.records, "record")} of this board's type. New and changed records compute by themselves; existing ones wait until you run it.</> : <>There are no records yet. New ones compute by themselves.</>}</p>
                <dl className="sx-ai-stats">
                  <div><dt>Computed</dt><dd className="fx-num">{fmt(b.computed)}</dd></div>
                  <div data-tone={b.failed ? "warn" : undefined}><dt>Couldn't compute</dt><dd className="fx-num">{fmt(b.failed)}</dd></div>
                  <div><dt>Not computed yet</dt><dd className="fx-num">{fmt(b.missing)}</dd></div>
                  {b.stale > 0 && <div><dt>Made with an older set-up</dt><dd className="fx-num">{fmt(b.stale)}</dd></div>}
                </dl>
                <div className="sx-ai-quota" aria-label="Today's AI column computations">
                  <div className="sx-ai-quota-line"><span>Today's AI column computations</span><span className="fx-num">{fmt(b.quota.used)} of {fmt(b.quota.cap)}</span></div>
                  <div className="sx-ai-meter" role="meter" aria-valuemin={0} aria-valuemax={b.quota.cap} aria-valuenow={b.quota.used}><span style={{ width: `${b.quota.cap ? Math.min(100, (b.quota.used / b.quota.cap) * 100) : 100}%` }} /></div>
                </div>
                {blocked ? (
                  <aside className="sx-ai-where" data-tone="warn"><CircleAlert size={16} strokeWidth={1.75} aria-hidden /><p><strong>Nothing can run now.</strong> {blocked}{ctx?.isAdmin && <> <Link href="/settings/workspace#ai">AI settings</Link></>}</p></aside>
                ) : b.records > 0 && (
                  <fieldset className="sx-ai-section">
                    <legend className="sx-ai-legend">Run it on</legend>
                    <div className="sx-ai-scopes" role="radiogroup" aria-label="Run it on">
                      {([
                        ...(b.stale > 0 ? [["stale", "Run again where the set-up changed", b.wouldCompute.stale]] as const : []),
                        ["missing", "Records without a value", b.wouldCompute.missing], ["failed", "Those, and the ones that couldn't compute", b.wouldCompute.failed], ["all", "Every record again", b.wouldCompute.all],
                      ] as const).map(([v, label, n]) => (
                        <button key={v} type="button" role="radio" aria-checked={scope === v} className="sx-ai-scope" data-on={scope === v || undefined} onClick={() => setScope(v)}>
                          <span className="sx-ai-radio" aria-hidden />{label}<span className="sx-ai-scope-n fx-num">{fmt(n)}</span>
                        </button>
                      ))}
                    </div>
                    {count > b.quota.left && (
                      <p className="sx-ai-hint" role="note">Only {plural(b.quota.left, "computation")} {b.quota.left === 1 ? "is" : "are"} left today. The rest show “Daily limit reached” until you run them again tomorrow.</p>
                    )}
                  </fieldset>
                )}
              </>
            )}
            {error && <p className="sx-labels-error" role="alert">{error}</p>}
            <div className="sx-settings-foot">
              <button type="button" className="fx-btn fx-btn-ghost" onClick={onClose} disabled={busy}>{editing ? "Close" : "Not now"}</button>
              {b && !blocked && b.records > 0 && (
                <button type="button" className="fx-btn fx-btn-primary" disabled={busy || count === 0} onClick={() => void run()}>
                  <Icon size={14} strokeWidth={1.75} aria-hidden />{busy ? "Starting…" : `Compute ${plural(count, "record")}`}
                </button>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
