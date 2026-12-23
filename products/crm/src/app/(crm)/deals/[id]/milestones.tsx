"use client";

import { DatePicker } from "@brand/react/DateField";
import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Check } from "lucide-react";
import { SubmitButton } from "@brand/react/ActionForm";
import { buttonClass } from "@brand/react/controls";
import { Popover, PopoverContent, PopoverTrigger } from "@brand/react/Popover";
import { Timeline, TimelineEvent } from "@brand/react/Timeline";
import { markOpportunityMilestoneAction, voidMilestoneAction } from "@/app/(crm)/milestone-actions";
import { ActionForm } from "@/components/action-form";
import { Input } from "@/components/ui";
import { RecordCard } from "@/components/record/parts";

export interface MilestoneView {
  step: string;
  label: string;
  /** The row that counts for it, or null while the step has not been reached. */
  reached: { at: string; date: string; proof: string; more: number; ids: string[] } | null;
  voided: { date: string; reason: string | null } | null;
}

/**
 * A reached step stays reached as the deal moves on; only an admin's Void takes it back, with a reason.
 * Drawn as reached steps by day, today, then the steps to come in the pipeline's order.
 */
export function Milestones({
  dealId,
  steps,
  isAdmin,
  path,
  today,
  zone,
  editSteps,
}: {
  dealId: string;
  steps: MilestoneView[];
  isAdmin: boolean;
  path: string;
  /** The business day today, YYYY-MM-DD: the latest day a step can have happened. */
  today: string;
  /** The instance's display zone. */
  zone: string;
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
      {steps.length > 0 ? (
        <Timeline className="px-5 py-3" aria-label={tm("title")} timeFormat="date" timeZone={zone} now={{ at: new Date().toISOString(), label: t("today") }}>
          {[
            ...steps.map((s, i) => ({ s, i })).filter(({ s }) => s.reached).sort((a, b) => a.s.reached!.at.localeCompare(b.s.reached!.at)),
            ...steps.map((s, i) => ({ s, i })).filter(({ s }) => !s.reached),
          ].map(({ s, i }) => (
            <TimelineEvent
              key={s.step}
              at={s.reached ? s.reached.at : null}
              when={s.reached?.date}
              undated={t("notYet")}
              title={s.label}
              tone={s.reached ? "success" : "neutral"}
              icon={s.reached ? <Check size={14} strokeWidth={2.5} /> : <span className="text-xs font-semibold tabular-nums">{i + 1}</span>}
              data-reached={s.reached ? "" : undefined}
            >
              {s.reached ? (
                <>
                  <p className="text-xs text-muted-foreground">
                    {s.reached.proof}
                    {s.reached.more > 0 ? (
                      <span className="ml-1.5 tabular-nums" title={tg("moreRows", { n: s.reached.more })}>
                        +{s.reached.more}
                      </span>
                    ) : null}
                  </p>
                  {isAdmin ? <VoidStep ids={s.reached.ids} path={path} step={s.label} date={s.reached.date} /> : null}
                </>
              ) : (
                <>
                  {s.voided ? (
                    <p className="text-xs text-muted-foreground">
                      <span className="line-through">{s.voided.date}</span> {t("voided")}
                      {s.voided.reason ? `: ${s.voided.reason}` : ""}
                    </p>
                  ) : null}
                  <MarkStep dealId={dealId} step={s.step} label={s.label} today={today} />
                </>
              )}
            </TimelineEvent>
          ))}
        </Timeline>
      ) : null}
    </RecordCard>
  );
}

/** Today by default, never later. */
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

/** Every row that counts for the step stops counting. */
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
