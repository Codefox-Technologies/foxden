"use client";

import { toast } from "@brand/react/toast-store";
import { useToastError } from "@/components/toasts";
import { useState, useTransition, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useDialogClose } from "@brand/react/Dialog";
import { Field, Input, Select, Textarea } from "@/components/ui";
import { ModalFooter } from "@/components/modal";
import { createSequenceAction, updateSequenceAction } from "./actions";

interface EditorStep {
  templateSlug: string;
  delayBusinessDays: number;
}

/**
 * New sequence, and a card's Edit in the page's Edit mode (configuration plan,
 * Later, PROC-15): the name, whether it sends, and its steps, each an email
 * template and the working days it waits, added, moved up and down and
 * removed here. Saving sends the whole list, as `update_sequence` takes it.
 */
export function SequenceEditor({
  sequence,
  brands,
  templates,
}: {
  /** The sequence being edited; none for New sequence. */
  sequence?: { id: string; brandId: string; name: string; description: string | null; isActive: boolean; steps: EditorStep[] };
  brands: ReadonlyArray<{ id: string; name: string }>;
  /** Every brand's English templates; the step pickers offer the sequence's brand's. */
  templates: ReadonlyArray<{ brandId: string; slug: string; name: string }>;
}) {
  const t = useTranslations("sequences.editor");
  const close = useDialogClose();
  const [brandId, setBrandId] = useState(sequence?.brandId ?? brands[0]?.id ?? "");
  const [name, setName] = useState(sequence?.name ?? "");
  const [description, setDescription] = useState(sequence?.description ?? "");
  const [isActive, setIsActive] = useState(sequence?.isActive ?? true);
  const [steps, setSteps] = useState<EditorStep[]>(sequence?.steps ?? []);
  const [error, setError] = useState<string>();
  const tt = useTranslations("common.toast");
  const fail = useToastError();
  const [pending, start] = useTransition();
  const offered = templates.filter((tpl) => tpl.brandId === brandId);
  const firstSlug = offered[0]?.slug ?? "";

  const change = (i: number, patch: Partial<EditorStep>) => setSteps((all) => all.map((st, j) => (j === i ? { ...st, ...patch } : st)));
  const move = (i: number, by: -1 | 1) =>
    setSteps((all) => {
      const next = [...all];
      [next[i], next[i + by]] = [next[i + by]!, next[i]!];
      return next;
    });

  const save = (e: FormEvent) => {
    e.preventDefault();
    setError(undefined);
    const input = { name, description: description.trim() || null, isActive, steps };
    start(async () => {
      try {
        const res = sequence ? await updateSequenceAction(sequence.id, input) : await createSequenceAction({ ...input, brandId });
        if (res.error) return setError(res.error);
        close();
        toast(tt("sequenceSaved"), { tone: "success" });
      } catch (error) {
        fail(tt("failed"), error);
      }
    });
  };

  return (
    <form onSubmit={save} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("name")}>
          <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} placeholder={t("namePlaceholder")} data-autofocus />
        </Field>
        {sequence ? null : (
          <Field label={t("brand")}>
            <Select value={brandId} onChange={(e) => setBrandId(e.target.value)} required>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
      <Field label={t("description")}>
        <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} maxLength={500} />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} className="size-4 accent-primary" />
        {t("active")}
      </label>

      <fieldset className="space-y-2">
        <legend className="mb-1 text-xs text-muted-foreground">{t("steps")}</legend>
        {steps.length === 0 ? <p className="text-sm text-muted-foreground">{t("noSteps")}</p> : null}
        <ol className="space-y-2">
          {steps.map((step, i) => (
            <li key={i} className="flex flex-wrap items-end gap-2 rounded-xl border border-border px-3 py-2">
              <span className="mb-2 grid size-5 shrink-0 place-items-center rounded-full bg-[var(--fx-accent-soft)] text-[11px] font-semibold text-[var(--fx-accent-ink)] tabular-nums">
                {i + 1}
              </span>
              <Field label={t("template")} className="min-w-48 flex-1">
                <Select value={step.templateSlug} onChange={(e) => change(i, { templateSlug: e.target.value })} required aria-label={t("stepTemplate", { step: i + 1 })}>
                  {offered.some((tpl) => tpl.slug === step.templateSlug) ? null : <option value={step.templateSlug}>{step.templateSlug}</option>}
                  {offered.map((tpl) => (
                    <option key={tpl.slug} value={tpl.slug}>
                      {tpl.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={i === 0 ? t("waitFirst") : t("wait")} className="w-36">
                <Input
                  type="number"
                  min={0}
                  max={60}
                  value={step.delayBusinessDays}
                  onChange={(e) => change(i, { delayBusinessDays: Number(e.target.value) })}
                  required
                  aria-label={t("stepWait", { step: i + 1 })}
                />
              </Field>
              <div className="mb-1 flex gap-1">
                <IconButton label={t("up", { step: i + 1 })} disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowUp size={14} aria-hidden />
                </IconButton>
                <IconButton label={t("down", { step: i + 1 })} disabled={i === steps.length - 1} onClick={() => move(i, 1)}>
                  <ArrowDown size={14} aria-hidden />
                </IconButton>
                <IconButton label={t("remove", { step: i + 1 })} onClick={() => setSteps((all) => all.filter((_, j) => j !== i))}>
                  <Trash2 size={14} aria-hidden />
                </IconButton>
              </div>
            </li>
          ))}
        </ol>
        <button
          type="button"
          disabled={!firstSlug || steps.length >= 20}
          onClick={() => setSteps((all) => [...all, { templateSlug: firstSlug, delayBusinessDays: all.length === 0 ? 0 : 2 }])}
          className="inline-flex items-center gap-1 text-xs font-medium text-accent-700 hover:underline disabled:text-muted-foreground disabled:no-underline"
        >
          <Plus size={14} aria-hidden />
          {firstSlug ? t("addStep") : t("noTemplates")}
        </button>
        {sequence ? <p className="text-xs text-muted-foreground">{t("enrolledNote")}</p> : null}
      </fieldset>

      <ModalFooter label={sequence ? t("save") : t("create")} pending={pending} error={error} />
    </form>
  );
}

function IconButton({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-grid size-7 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:opacity-40"
    >
      {children}
    </button>
  );
}
