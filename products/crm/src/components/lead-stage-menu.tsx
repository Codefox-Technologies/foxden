"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Check, LockKeyhole } from "lucide-react";
import { Dialog, DialogContent } from "@brand/react/Dialog";
import { RowActions } from "@brand/react/RowActions";
import { toast } from "@brand/react/Toaster";
import { setLeadStageAction, setStageConvertsAction, setStageOnBoardAction, startPipelineAction } from "@/app/(crm)/lead-stage-actions";
import { EditOptionList } from "@/components/edit-option-list";
import { MergeForm } from "@/components/option-list-editor";
import { ladderOf, stageLockReason, type LeadStage } from "@/modules/leads/stage-roles";

/**
 * A lead stage's ⋯ on the Leads board's column, for admins (the configuration
 * plan): rename it in place, move it left or right, archive or
 * restore it, or open the whole list. Its key and role never change, so the
 * leads at it and every report keep meaning what they meant. A stage a
 * feature depends on shows a lock and why in place of Archive; one that holds
 * leads asks where they move first (Corwin).
 */
export function LeadStageHead({ stage, stages, children }: { stage: LeadStage; stages: readonly LeadStage[]; children: React.ReactNode }) {
  const t = useTranslations("leadStages");
  const tk = useTranslations("configKit");
  const [renaming, setRenaming] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [pending, start] = useTransition();
  const [moving, startMove] = useTransition();
  const locked = stageLockReason(stage.role);
  const active = stages.filter((s) => s.active).map((s) => s.key);
  const at = active.indexOf(stage.key);
  // Where the pipeline starts: the first stage on its side, on the ladder or, past it, the converted one.
  const ladder = ladderOf(stages);
  const pipelineStart = [...ladder, ...stages.filter((s) => s.role === "converted").map((s) => s.key)].find((key) => stages.find((s) => s.key === key)?.pipeline);
  const canStartPipeline = ladder.includes(stage.key) || stage.role === "converted";
  const mark = (on: boolean) => (on ? <Check aria-hidden className="size-3.5" /> : <span aria-hidden className="inline-block size-3.5" />);

  const save = (change: { label?: string; after?: string | null; archived?: boolean }) => setLeadStageAction(stage.key, change);

  const rename = (value: string) => {
    const label = value.trim();
    setRenaming(false);
    if (!label || label === stage.label) return;
    start(async () => {
      const res = await save({ label });
      if (res?.error) toast(t("failed", { name: stage.label }), { tone: "danger", description: res.error });
      else toast(t("renamed", { name: label }), { tone: "success" });
    });
  };

  return (
    <>
      {renaming ? (
        <input
          autoFocus
          defaultValue={stage.label}
          maxLength={40}
          aria-label={t("renameLabel", { name: stage.label })}
          className="fx-input fx-input-sm min-w-0 flex-1"
          disabled={pending}
          onBlur={(e) => rename(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") rename(e.currentTarget.value);
            if (e.key === "Escape") setRenaming(false);
          }}
        />
      ) : (
        children
      )}
      <RowActions
        label={t("menu", { name: stage.label })}
        size="xs"
        className="-my-1 ml-auto"
        actions={[
          { label: t("rename"), run: () => setRenaming(true) },
          // Positions count the active stages only, so "after" is the neighbour on the strip.
          { label: t("moveLeft"), hidden: !stage.active, disabled: at <= 0, run: () => save({ after: at <= 1 ? null : active[at - 2]! }) },
          { label: t("moveRight"), hidden: !stage.active, disabled: at < 0 || at >= active.length - 1, run: () => save({ after: active[at + 1]! }) },
          {
            label: t("pipelineStarts"),
            icon: mark(pipelineStart === stage.key),
            hidden: !canStartPipeline,
            disabled: pipelineStart === stage.key,
            run: () => startPipelineAction(stage.key),
            done: t("pipelineMoved", { name: stage.label }),
          },
          {
            label: t("converts"),
            icon: mark(stage.converts),
            hidden: !ladder.includes(stage.key),
            run: () => setStageConvertsAction(stage.key, !stage.converts),
            done: t(stage.converts ? "convertsOff" : "convertsOn", { name: stage.label }),
          },
          {
            label: t("onBoard"),
            icon: mark(stage.onBoard),
            hidden: !ladder.includes(stage.key),
            run: () => setStageOnBoardAction(stage.key, !stage.onBoard),
            done: t(stage.onBoard ? "onBoardOff" : "onBoardOn", { name: stage.label }),
          },
          { label: t("editList"), run: () => setListOpen(true) },
          !stage.active
            ? { label: t("restore"), run: () => save({ archived: false }), done: t("restored", { name: stage.label }) }
            : locked
              ? { label: t("archiveLocked", { reason: locked }), icon: <LockKeyhole aria-hidden className="size-3.5" />, disabled: true, run: () => undefined }
              : stage.held
                ? { label: t("archive"), tone: "danger" as const, run: () => setArchiving(true) }
                : { label: t("archive"), tone: "danger" as const, run: () => save({ archived: true }), done: t("archived", { name: stage.label }) },
        ]}
      />
      {/* "Move its N leads to…": a working stage before the meeting ones, as the service holds it. */}
      <Dialog open={archiving} onOpenChange={(open) => (open ? undefined : setArchiving(false))}>
        <DialogContent size="sm" dismissible={!moving}>
          {archiving ? (
            <MergeForm
              mode="options"
              from={{ value: stage.key, label: stage.label, usage: tk("leadsHeld", { count: stage.held ?? 0 }), archive: true }}
              landing={stages
                .filter((s) => s.key === stage.key || (ladder.includes(s.key) && s.role !== "meeting_booked" && s.role !== "meeting_held"))
                .map((s) => ({ value: s.key, label: s.label, tone: "neutral" as const }))}
              merge={(from, into) => setLeadStageAction(from, { archived: true, moveTo: into })}
              done={() => setArchiving(false)}
              pending={moving}
              start={startMove}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      {listOpen ? <EditOptionList list="lead_stage" title={t("title")} items={stages} open={listOpen} onOpenChange={setListOpen} /> : null}
    </>
  );
}
