"use client";

import { Alert } from "@/packages/brand/react/Notice";
import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Segmented } from "@/packages/brand/react/Filter";
import type { BuilderField, BuilderModel } from "@/lib/automations/view/builder";
import { AI_TARGET_TYPES, AI_TASKS, AI_UPDATES_INPUT, aiInputLabel, aiTargetLabel, type Json } from "@/lib/ui/automations";
import { Select } from "@/components/ui/Select";
import type { PickOption } from "@/components/ui/Picker";
import { ICON_SM } from "@/components/ui/icons";
import { AiPipe } from "./AiFlow";
import { useAiAvailability } from "@/components/shell/WorkspaceContext";

/** The instruction is plain words, never an expression. */
const opt = (id: string, label: string, hint?: string): PickOption => (hint ? { id, label, hint } : { id, label });
const TIERS = [{ value: "fast", label: "Fast" }, { value: "best", label: "Best" }];
const NAME = (v: string) => v.trim().toLowerCase().replace(/[^a-z0-9_]/g, "_").replace(/^[^a-z]+/, "").slice(0, 63);

export function AiStepEditor({ a, fields, model, earlier, onChange }: {
  a: Json; fields: BuilderField[]; model: BuilderModel;
  /** Names of answers kept by earlier steps (ai_step and call_webhook `as`): readable inputs. */
  earlier: string[];
  onChange: (a: Json) => void;
}) {
  const [expr, setExpr] = useState("");
  const blocked = useAiAvailability()?.step[a.tier === "best" ? "best" : "fast"] ?? model.ai.reason;
  const task = String(a.task ?? "summarise");
  const inputs = (a.inputs as string[] | undefined) ?? [];
  const output = (a.output as Json | undefined) ?? {};
  const set = (p: Json) => onChange({ ...a, ...p });
  const targets = fields.filter((f) => f.settable && !f.computed && (AI_TARGET_TYPES[task] ?? []).includes(f.type) && (task !== "classify" || !!f.choices?.length));
  const textual = task === "summarise" || task === "draft";
  const targetValue = typeof output.field === "string" ? `field:${output.field}` : output.draft ? `draft:${String(output.draft)}` : "";
  const pickTarget = (v: string) => {
    if (v.startsWith("field:")) set({ output: { field: v.slice(6) } });
    else if (v === "draft:comment") set({ output: { draft: "comment" } });
    else if (v === "draft:email") set({ output: { draft: "email", to: fields.find((f) => ["email", "person", "people"].includes(f.type))?.key ?? "" } });
  };
  const pickTask = (t: string) => {
    const ok = (AI_TARGET_TYPES[t] ?? []).includes(fields.find((f) => f.key === output.field)?.type ?? "") || ((t === "summarise" || t === "draft") && !!output.draft);
    const first = fields.find((f) => f.settable && !f.computed && (AI_TARGET_TYPES[t] ?? []).includes(f.type) && (t !== "classify" || !!f.choices?.length));
    set({ task: t, ...(ok ? {} : { output: first ? { field: first.key } : { draft: "comment" } }) });
  };
  const add = (v: string) => { if (v && !inputs.includes(v)) set({ inputs: [...inputs, v] }); };
  const readable = [
    ...fields.filter((f) => f.type !== "link" && !inputs.includes(`{{record.${f.key}}}`)).map((f) => opt(`{{record.${f.key}}}`, f.name, f.computed ? "calculated" : undefined)),
    ...(inputs.includes(AI_UPDATES_INPUT) ? [] : [opt(AI_UPDATES_INPUT, "Latest updates", "the last 20 comments")]),
    ...earlier.filter((n) => !inputs.includes(`{{step.${n}.text}}`)).map((n) => opt(`{{step.${n}.text}}`, `Answer “${n}”`, "an earlier step")),
  ];
  const destinations: PickOption[] = [
    ...targets.map((f) => opt(`field:${f.key}`, f.name, f.type.replace("_", " "))),
    ...(textual ? [opt("draft:comment", "A comment marked AI draft", "internal, for the team"), opt("draft:email", "An email held for a person to send", "reviewed before it goes")] : []),
  ];
  const name = String(a.as ?? "");

  return (
    <div className="sx-ai-step">
      <div className="sx-ai-step-row">
        <div className="sx-ai-step-field">Task
          <Segmented size="sm" label="AI task" value={task} options={AI_TASKS.map(([value, label]) => ({ value, label }))} onValueChange={pickTask} />
        </div>
        <div className="sx-ai-step-field">Model
          <Segmented size="sm" label="Model tier" value={String(a.tier ?? "fast")} options={TIERS}
            onValueChange={(v) => { const { tier: _t, ...rest } = a; onChange(v === "best" ? { ...rest, tier: "best" } : rest); }} />
        </div>
      </div>

      <div className="sx-ai-step-field">Reads
        <div className="sx-ai-reads">
          {inputs.map((i) => (
            <span key={i} className="sx-ai-token" title={i}>
              {aiInputLabel(i, fields)}
              <button type="button" className="sx-ai-token-x" aria-label={`Stop reading ${aiInputLabel(i, fields)}`} onClick={() => set({ inputs: inputs.filter((x) => x !== i) })}><X {...ICON_SM} aria-hidden /></button>
            </span>
          ))}
          {readable.length > 0 && inputs.length < 20 && <span className="sx-ai-add"><Select label="Add an input" value="" placeholder="Add an input…" options={readable} onChange={add} /></span>}
        </div>
        <div className="sx-ai-expr">
          <input className="fx-input wl-mono" value={expr} aria-label="Input expression" placeholder="or text with {{record.title}}…" onChange={(e) => setExpr(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && expr.trim()) { e.preventDefault(); add(expr.trim()); setExpr(""); } }} />
          <button type="button" className="fx-btn fx-btn-sm" disabled={!expr.trim() || inputs.length >= 20} onClick={() => { add(expr.trim()); setExpr(""); }}><Plus {...ICON_SM} aria-hidden /> Add</button>
        </div>
      </div>

      <label className="sx-ai-step-field">Instruction
        <textarea className="fx-textarea" maxLength={2000} value={String(a.instruction ?? "")} aria-label="Instruction"
          placeholder={task === "classify" ? "e.g. Which trade does this request need?" : task === "extract" ? "e.g. The quoted amount in pounds, if there is one." : "e.g. Summarise the request in two sentences for the engineer."}
          onChange={(e) => set({ instruction: e.target.value })} />
        <span className="sx-ai-hint">Plain words for the model. The record&apos;s values reach it only through what it reads, never through here, and it treats them as data, not instructions.</span>
      </label>

      <div className="sx-ai-step-row">
        <label className="sx-ai-step-grow">Writes to
          <Select label="Writes to" value={targetValue} options={destinations} placeholder="Pick where the answer goes" onChange={pickTarget} />
        </label>
        {output.draft === "email" && (
          <label>To the address in
            <Select label="Email to" value={String(output.to ?? "")} options={fields.filter((f) => ["email", "person", "people"].includes(f.type)).map((f) => opt(f.key, f.name))}
              onChange={(to) => set({ output: { draft: "email", to } })} />
          </label>
        )}
        <label>Name of its answer
          <input className="fx-input wl-mono" value={name} aria-label="Answer name" placeholder="summary" onChange={(e) => set({ as: NAME(e.target.value) })} />
        </label>
      </div>

      <AiPipe inputs={inputs.map((i) => aiInputLabel(i, fields))} provider={model.ai.destination} target={aiTargetLabel(output, fields)} />

      {blocked
        ? <Alert tone="warning" size="sm">This step cannot run yet. {blocked}</Alert>
        : <p className="sx-ai-hint">
            Later steps read it as <code>{`{{step.${name || "name"}.text}}`}</code>: data, at most 8 KB, never configuration. In an email or a webhook it
            needs the external-send opt-in (a manager sets it on the automation&apos;s page) and an evaluated model.
          </p>}
    </div>
  );
}
