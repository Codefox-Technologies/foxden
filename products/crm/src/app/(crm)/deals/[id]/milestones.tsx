"use client";

import { DatePicker } from "@brand/react/DateField";
import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Check } from "lucide-react";
import { SubmitButton } from "@brand/react/ActionForm";
import { buttonClass } from "@brand/react/controls";
import { Popover, PopoverContent, PopoverTrigger } from "@brand/react/Popover";
import { markOpportunityMilestoneAction, voidMilestoneAction } from "@/app/(crm)/milestone-actions";
import { ActionForm } from "@/components/action-form";
import { Input, cx } from "@/components/ui";
import { RecordCard } from "@/components/record/parts";

/** One step of the box, worded by the page. */
export interface MilestoneView {
  step: string;
  label: string;
  /** The row that counts for it, or null while the step has not been reached. */
  reached: { date: string; proof: string; more: number; ids: string[] } | null;
  /** Every row voided: why, so a step that stopped counting says so. */
  voided: { date: string; reason: string | null } | null;
}

/**
 * The opportunity's milestones (Bastian's PRD of 5 October): the steps of its
 * pipeline's own list, in order (PROC-08: an admin edits the list with
 * "Edit list…" here). A reached step shows the day it happened and what
 * proved it, and stays reached as the deal moves on; only an admin's Void takes
 * it back, with a reason. A step not reached yet is marked from a small
 * popover asking the day it happened. A document sent and signed through
 * Fennec fills its steps in.
 */
export function Milestones({
  dealId,
  steps,
  isAdmin,
  path,
  today,
  editSteps,
}: {
  dealId: string;
  steps: MilestoneView[];
  isAdmin: boolean;
  /** The page a void refreshes. */
  path: string;
  /** The business day today, YYYY-MM-DD: the latest day a step can have happened. */
  today: string;
  /** An admin's "Edit list…" for the pipeline's steps. */
  editSteps?: ReactNode;
}) {
  const t = useTranslations("deals.page.milestones");
  const tm = useTranslations("deals.milestones");
  const tg = useTranslations("milestones");
  const reached = steps.filter((s) => s.reached).length;
  return (
    <RecordCard
      id="milestones"
      title={tm("title")}
      head={
        <span className="flex items-center gap-2">
          {steps.length > 0 ? <span className="text-xs tabular-nums text-muted-foreground">{t("count", { count: reached, total: steps.length })}</span> : null}
          {editSteps}
        </span>
      }
    >
      {steps.length === 0 ? <p className="px-5 py-4 text-sm text-muted-foreground">{t("noSteps")}</p> : null}
      <ol className="grid gap-px bg-border sm:grid-cols-2 xl:grid-cols-5" aria-label={tm("title")}>
        {steps.map((s, i) => (
          <li key={s.step} className="flex gap-3 bg-[var(--fx-surface)] px-5 py-4 sm:max-xl:odd:last:col-span-2 xl:flex-col xl:gap-2.5" data-reached={s.reached ? "" : undefined}>
            <span
              aria-hidden
              className={cx(
                "grid size-7 shrink-0 place-items-center rounded-full border-2 text-xs font-semibold tabular-nums",
                s.reached
                  ? "border-[var(--fx-accent)] bg-[var(--fx-accent)] text-[var(--fx-accent-fill-ink)]"
                  : "border-dashed border-border text-muted-foreground",
              )}
            >
              {s.reached ? <Check size={14} strokeWidth={2.5} /> : i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className={cx("text-sm font-medium leading-snug", !s.reached && "text-muted-foreground")}>{s.label}</p>
              {s.reached ? (
                <>
                  <p className="mt-1 text-xs tabular-nums">
                    {s.reached.date}
                    {s.reached.more > 0 ? (
                      <span className="ml-1.5 text-muted-foreground" title={tg("moreRows", { n: s.reached.more })}>
                        +{s.reached.more}
                      </span>
                    ) : null}
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{s.reached.proof}</p>
                  {isAdmin ? <VoidStep ids={s.reached.ids} path={path} step={s.label} date={s.reached.date} /> : null}
                </>
              ) : (
                <>
                  {s.voided ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      <span className="line-through">{s.voided.date}</span> {t("voided")}
                      {s.voided.reason ? `: ${s.voided.reason}` : ""}
                    </p>
                  ) : (
                    <p className="mt-1 text-xs text-muted-foreground">{t("notYet")}</p>
                  )}
                  <MarkStep dealId={dealId} step={s.step} label={s.label} today={today} />
                </>
              )}
            </div>
          </li>
        ))}
      </ol>
    </RecordCard>
  );
}

/** "When did it happen?" in a popover: today by default, never later. */
function MarkStep({ dealId, step, label, today }: { dealId: string; step: string; label: string; today: string }) {
  const t = useTranslations("milestones");
  const tp = useTranslations("deals.page.milestones");
  const [open, setOpen] = useState(false);
  const id = `mark-${step}`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={buttonClass({ size: "xs", className: "mt-2" })}>{tp("mark")}</PopoverTrigger>
      <PopoverContent aria-label={label} align="start" className="w-64">
        <ActionForm
          action={markOpportunityMilestoneAction.bind(null, dealId, step)}
          messageAt="end"
          className="flex flex-col gap-2"
          onSuccess={() => setOpen(false)}
        >
          <label className="text-xs text-muted-foreground" htmlFor={id}>
            {t("markDate", { step: label })}
          </label>
          <DatePicker id={id} name="date" required max={today} defaultValue={today} data-autofocus />
          <SubmitButton pendingLabel={t("marking")} className={buttonClass({ variant: "primary", size: "sm" })}>
            {t("mark")}
          </SubmitButton>
        </ActionForm>
      </PopoverContent>
    </Popover>
  );
}

/** An admin's Void: why it should not count, then every row that counts for the step stops counting. */
function VoidStep({ ids, path, step, date }: { ids: string[]; path: string; step: string; date: string }) {
  const t = useTranslations("milestones");
  const [open, setOpen] = useState(false);
  const id = `void-${ids[0]}`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger aria-label={t("voidRow", { step, date })} className="mt-1.5 text-xs font-medium text-muted-foreground hover:text-danger-600 hover:underline">
        {t("void")}
      </PopoverTrigger>
      <PopoverContent aria-label={t("voidRow", { step, date })} align="start" className="w-72">
        <ActionForm action={voidMilestoneAction.bind(null, ids, path)} messageAt="end" className="flex flex-col gap-2" onSuccess={() => setOpen(false)}>
          <label className="text-xs text-muted-foreground" htmlFor={id}>
            {t("reason")}
          </label>
          <Input id={id} name="reason" required maxLength={500} data-autofocus />
          <SubmitButton pendingLabel={t("voiding")} className={buttonClass({ variant: "danger", size: "sm" })}>
            {t("confirmVoid")}
          </SubmitButton>
        </ActionForm>
      </PopoverContent>
    </Popover>
  );
}
