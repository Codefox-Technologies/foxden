"use client";

import { useOptimistic, useState, useTransition, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ArrowRight, UserX } from "lucide-react";
import { SubmitButton } from "@brand/react/ActionForm";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@brand/react/Dialog";
import { MenuItem } from "@brand/react/Popover";
import { buttonClass } from "@brand/react/controls";
import { toastError } from "@brand/react/toast-store";
import { ActionForm } from "@/components/action-form";
import { Field } from "@/components/ui";
import { DateField } from "@/components/fields";
import { ModalContent } from "@/components/modal";
import { useEarlierMoveQuestion } from "@/components/stage-move-checks";
import { JourneyTrack, movedTo, StageControls } from "@/components/record/journey";
import type { JourneyState } from "@/modules/leads/detail-summary";
import { advanceLeadStatusAction, discoverySatAction, fillLeadFieldsAction } from "../actions";
import { useRequiredFill } from "@/components/required-fill";
import { STAGE_KEY } from "@/modules/leads/stage-roles";

interface JourneyStepView {
  slug: string;
  /** The stage's name, as this instance calls it. */
  label: string;
  state: JourneyState;
  /** "24 Sept · 14d": when the lead entered it and how long it stayed. */
  meta: string | null;
}

/**
 * The lead's stages as one journey, drawn as the opportunity page draws its own
 * (`JourneyTrack`, `StageControls`): where it has been, how long each stage
 * held it, where it is, and the way forward beside it. The next stage is one
 * button; any other stage is in "Change stage", with Disqualify. A move back
 * asks "Was the earlier move a mistake?" first and sends the answer with the
 * move; a move to Discovery sat asks the day the meeting happened, which
 * records it as a Sat meeting (Bastian's PRD of 5 October, section 4: a company
 * counts as sat only through a Sat meeting) and shows a refusal there; any
 * other move forward is one click. Cancel sends nothing.
 */
export function StageJourney({
  leadId,
  name,
  steps,
  interactive,
  finale,
  today,
  defaultDay,
  convert,
  disqualify,
  history,
  openConvert = false,
  convertsAt = [],
}: {
  leadId: string;
  /** Who the questions name: the company, else the person. */
  name: string;
  steps: JourneyStepView[];
  /** A working lead moves from here; converted, nurture and disqualified leads only read. */
  interactive: boolean;
  /** The step after the stages: the opportunity, or the way to it. */
  finale: { reached: boolean; meta: ReactNode };
  /** The business day today, YYYY-MM-DD: the latest day a meeting can have happened. */
  today: string;
  /** The day the question offers first: the Sat meeting, else the one still waiting for its outcome, else today. */
  defaultDay: string;
  /** The opportunity form, offered once the lead reaches Discovery sat. */
  convert?: ReactNode;
  /** The disqualify form, for a working or nurtured lead. */
  disqualify?: ReactNode;
  /** Every move with who made it, for the History dialog. */
  history?: ReactNode;
  /** Open the convert dialog on arrival: the board's Qualify lands here (`convertHref`). */
  openConvert?: boolean;
  /** The stages a lead converts from (PROC-02): the convert button waits at one of them. */
  convertsAt?: readonly string[];
}) {
  const t = useTranslations("stageMoves");
  const tr = useTranslations("record.journey");
  const tj = useTranslations("leads.detail.journey");
  const td = useTranslations("leads.detail");
  const [question, ask] = useEarlierMoveQuestion();
  const [fillDialog, askFill] = useRequiredFill("lead");
  const [pending, start] = useTransition();
  // The stage being moved to, shown as reached while the move saves.
  const [moving, setMoving] = useOptimistic<number | null>(null);
  const shown = moving === null ? steps : movedTo(steps, moving);
  // Discovery sat waiting on its day, and the day being picked.
  const [asking, setAsking] = useState(false);
  const [day, setDay] = useState(defaultDay);
  const [open, setOpen] = useState<null | "convert" | "disqualify" | "history">(
    openConvert && interactive && convert && steps.some((s) => s.state === "current" && convertsAt.includes(s.slug)) ? "convert" : null,
  );
  const at = steps.findIndex((s) => s.state === "current");
  const shownAt = shown.findIndex((s) => s.state === "current");
  const next = shownAt >= 0 ? shown[shownAt + 1] : undefined;
  const sat = steps.find((s) => s.slug === STAGE_KEY.meeting_held);

  const send = (to: string, answer: boolean | null) =>
    start(async () => {
      const form = new FormData();
      form.set("leadId", leadId);
      form.set("to", to);
      form.set("earlierMoveWasMistake", answer === null ? "" : String(answer));
      setMoving(steps.findIndex((s) => s.slug === to));
      // The action redraws this page in its own answer: no refresh after it.
      try {
        const refused = await advanceLeadStatusAction(form);
        // A stage that needs a blank required field (Corwin): fill it in, then the move again.
        if (refused.missing?.length) {
          void askFill({
            sentence: refused.error ?? "",
            missing: refused.missing,
            href: `/leads/${leadId}`,
            save: (fields) => fillLeadFieldsAction(leadId, fields),
          }).then((filled) => filled && send(to, answer));
        }
      } catch (error) {
        toastError(tj("moveFailed"), error);
      }
    });
  const move = (i: number) => {
    const s = steps[i]!;
    if (i > at && s.slug === STAGE_KEY.meeting_held) {
      // Hold the move and ask the day; the dialog makes it.
      setDay(defaultDay);
      setAsking(true);
      return;
    }
    if (i > at) return send(s.slug, null);
    void ask({ name, from: steps[at]!.label, to: s.label }).then((yes) => {
      if (yes !== null) send(s.slug, yes);
    });
  };

  const ready = interactive && convertsAt.includes(shown[shownAt]?.slug ?? "") && convert;

  return (
    <div className="flex flex-col gap-5 xl:flex-row xl:items-start">
      <JourneyTrack
        label={t("journey")}
        pending={pending}
        steps={[
          ...shown.map((s) => ({ key: s.slug, label: s.label, state: s.state, meta: s.meta })),
          { key: "opportunity", label: tj("opportunity"), state: finale.reached ? "done" : "upcoming", meta: finale.meta },
        ]}
      />

      {interactive || disqualify || history ? (
        <StageControls
          pending={pending}
          primary={
            ready ? (
              <button type="button" className={buttonClass({ variant: "primary" })} onClick={() => setOpen("convert")}>
                {tj("convert")}
                <ArrowRight className="size-4" aria-hidden />
              </button>
            ) : interactive && next ? (
              <button type="button" disabled={pending} className={buttonClass({ variant: "primary" })} onClick={() => move(at + 1)}>
                {tr("moveTo", { stage: next.label })}
                <ArrowRight className="size-4" aria-hidden />
              </button>
            ) : null
          }
          change={
            interactive || disqualify
              ? {
                  label: tr("change"),
                  items: (
                    <>
                      {interactive
                        ? steps.map((s, i) =>
                            i === at ? null : (
                              <MenuItem key={s.slug} onSelect={() => move(i)}>
                                <span className="w-4 text-center text-xs tabular-nums text-muted-foreground">{i + 1}</span>
                                {s.label}
                              </MenuItem>
                            ),
                          )
                        : null}
                      {disqualify ? (
                        <MenuItem tone="danger" onSelect={() => setOpen("disqualify")}>
                          <UserX size={15} aria-hidden />
                          {tj("disqualify")}
                        </MenuItem>
                      ) : null}
                    </>
                  ),
                }
              : null
          }
          history={history ? { label: tr("history"), open: () => setOpen("history") } : null}
        />
      ) : null}

      {question}
      {fillDialog}
      <DiscoverySatDialog
        open={asking}
        onClose={() => setAsking(false)}
        leadId={leadId}
        name={name}
        to={sat?.label ?? ""}
        today={today}
        day={day}
        onDayChange={setDay}
      />
      {(
        [
          ["convert", convert, "lg", td("qualifyTitle"), td("qualifyHint")],
          ["disqualify", disqualify, "md", tj("disqualify"), tj("disqualifyHint")],
          ["history", history, "md", tr("history"), tr("historyHint")],
        ] as const
      ).map(([key, body, size, title, description]) =>
        body ? (
          <Dialog key={key} open={open === key} onClose={() => setOpen(null)}>
            <ModalContent size={size} title={title} description={description}>
              {body}
            </ModalContent>
          </Dialog>
        ) : null,
      )}
    </div>
  );
}

/**
 * "When did the discovery happen?": a move to Discovery sat with the day the
 * meeting happened, which records it as a Sat meeting (`discoverySatAction`).
 * The lead page's stage bar and the Opportunities board both ask it, so a
 * card dropped on Discovery sat moves exactly as the bar does.
 */
export function DiscoverySatDialog({
  open,
  onClose,
  leadId,
  name,
  to,
  today,
  day,
  onDayChange,
}: {
  open: boolean;
  onClose: () => void;
  leadId: string;
  /** Who the question names: the company, else the person. */
  name: string;
  /** Discovery sat, by this instance's name for it. */
  to: string;
  /** The business day today: the latest day it can have happened. */
  today: string;
  day: string;
  onDayChange: (day: string) => void;
}) {
  const t = useTranslations("stageMoves");
  const tc = useTranslations("common");
  return (
    <Dialog open={open} onClose={onClose}>
      <DialogContent size="sm">
        <DialogTitle>{t("satTitle")}</DialogTitle>
        <DialogDescription className="fx-dialog-message">{t("satMessage", { name, to })}</DialogDescription>
        {/* Its own form, so Enter in the date field moves and a refusal (a
            meeting that has not started yet) shows here. */}
        <ActionForm action={discoverySatAction} onSuccess={onClose}>
          <input type="hidden" name="leadId" value={leadId} />
          <Field label={t("satDate")}>
            <DateField name="meetingHappenedOn" required max={today} value={day} onValueChange={onDayChange} autoFocus />
          </Field>
          <DialogFooter>
            <button type="button" className="fx-btn" onClick={onClose}>
              {tc("cancel")}
            </button>
            {/* The date's `required` and `max` refuse an empty or future day, as on the Disqualify form. */}
            <SubmitButton pendingLabel={t("moving")} className="fx-btn fx-btn-primary">
              {t("move")}
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
