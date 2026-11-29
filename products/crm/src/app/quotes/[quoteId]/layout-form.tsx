"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { Field, IconButton, Textarea } from "@brand/react/controls";
import type { ActionState } from "@codefox/shared/http/action";
import { ModalFooter } from "@/components/modal";
import { saveCardSettingAction } from "@/app/(crm)/card-setting-actions";
import { QUOTE_COLUMNS, QUOTE_SECTIONS, type QuoteLayout, type QuoteSection } from "@/modules/settings/quote-layout";

const checkCls = "size-4 shrink-0 accent-[var(--fx-accent-fill)]";

/**
 * The quote's Layout pencil (DEAL-08, Day 8): which columns the line table shows,
 * which sections print and in what order, and the terms' words. One setting,
 * quote_layout, saved through set_setting's rules, so every quote follows.
 */
export function QuoteLayoutForm({ layout }: { layout: QuoteLayout }) {
  const t = useTranslations("quoteDocument.layout");
  const [state, action, pending] = useActionState<ActionState, FormData>(saveCardSettingAction, {});
  const formRef = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("layoutSaved"));
  // The printed sections first, in their order, then the ones left out.
  const [order, setOrder] = useState<QuoteSection[]>([...layout.sections, ...QUOTE_SECTIONS.filter((s) => !layout.sections.includes(s))]);
  const move = (i: number, by: number) =>
    setOrder((o) => {
      const next = [...o];
      [next[i], next[i + by]] = [next[i + by]!, next[i]!];
      return next;
    });
  return (
    <form ref={formRef} action={action} className="space-y-5">
      <input type="hidden" name="key" value="quote_layout" />
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium">{t("columns")}</legend>
        {QUOTE_COLUMNS.map((c) => (
          <label key={c} className="flex items-center gap-3 text-sm">
            <input type="checkbox" name="column" value={c} defaultChecked={layout.columns.includes(c)} className={checkCls} />
            <span>{t(`column.${c}`)}</span>
          </label>
        ))}
        <p className="text-xs text-muted-foreground">{t("columnsHint")}</p>
      </fieldset>
      <fieldset className="space-y-1">
        <legend className="mb-2 text-sm font-medium">{t("sections")}</legend>
        {order.map((s, i) => (
          <div key={s} className="flex items-center gap-3 text-sm">
            {/* The table always prints: a disabled box posts nothing, so a hidden one carries it. */}
            {s === "lines" ? <input type="hidden" name="section" value="lines" /> : null}
            <label className="flex flex-1 items-center gap-3">
              <input type="checkbox" name={s === "lines" ? undefined : "section"} value={s} defaultChecked={s === "lines" || layout.sections.includes(s)} disabled={s === "lines"} className={checkCls} />
              <span>{t(`section.${s}`)}</span>
            </label>
            <IconButton type="button" aria-label={t("up", { name: t(`section.${s}`) })} className="size-7" disabled={i === 0} onClick={() => move(i, -1)}>
              <ArrowUp className="size-3.5" aria-hidden />
            </IconButton>
            <IconButton type="button" aria-label={t("down", { name: t(`section.${s}`) })} className="size-7" disabled={i === order.length - 1} onClick={() => move(i, 1)}>
              <ArrowDown className="size-3.5" aria-hidden />
            </IconButton>
          </div>
        ))}
      </fieldset>
      <Field label={t("terms")} hint={t("termsHint")}>
        <Textarea name="terms" rows={5} maxLength={2000} defaultValue={layout.terms} />
      </Field>
      <ModalFooter label={t("save")} pendingLabel={t("saving")} error={state.error} />
    </form>
  );
}
