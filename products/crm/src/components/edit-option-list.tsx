"use client";

import { useTranslations } from "next-intl";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@brand/react/Dialog";
import { buttonClass } from "@brand/react/controls";
import { OptionListEditor, type RoleSwitch } from "@/components/option-list-editor";
import { createOptionAction, updateOptionAction } from "@/app/(crm)/option-list-actions";
import { addLeadStageAction, setLeadStageAction } from "@/app/(crm)/lead-stage-actions";
import { addMilestoneStepAction, setMilestoneStepAction } from "@/app/(crm)/milestone-actions";
import { addPaperKindAction, setPaperKindAction } from "@/app/(crm)/paper-kind-actions";
import { CALL_OUTCOME_ROLES, MILESTONE_STEP_ROLES, OUTREACH_COUNTED_KEYS } from "@/modules/settings/option-roles";
import { OUTCOME_PHASES } from "@/modules/leads/call-outcomes";
import { InlineEdit } from "@/components/inline-edit";
import type { EditableList, OptionItem, OptionListName } from "@/modules/settings/option-lists";
import { ladderOf, stageLockReason, type LeadStage } from "@/modules/leads/stage-roles";

/**
 * "Edit list…" beside a call outcome or reason picker, for admins (Anselm):
 * the list opens in place, in the editor every configurable list
 * uses, to drag, rename, add and archive. The page revalidates on each save,
 * so the picker behind it offers the new list at once.
 *
 * The client record's kinds and topics use it too: the company
 * profile's kind is locked (renamed, never archived), and each topic has its
 * "All stand" switch, the cumulative role.
 *
 * The lead stages open here too, beside the Leads stage strip and from
 * a stage's ⋯ on the board (`open` / `onOpenChange` there).
 *
 * A pipeline's milestone steps (PROC-08) open here from an
 * opportunity's Milestones box, each with what fills it in: reaching
 * negotiation, won or lost, or nothing. A pipeline's paper kinds (DEAL-01)
 * open from a deal's paper panel, each with "Closes the deal" and its own
 * Corsac template.
 *
 * A call outcome is added like any option and picks its
 * role from a menu (connected, meeting, no contact, wrong number, do not
 * contact, or none: nothing automatic); a partner kind has its "Earns" switch;
 * a partnership lead's start and two ends are locked.
 *
 * The outreach channels (PROC-13) open beside the channels in a lead's
 * Log activity, with "Counts as outreach" on the three the Overview counts.
 * A call outcome (PROC-07 and N4) also says where it is offered and
 * which dialer words mean it, and a no contact one its voicemail words.
 */
export function EditOptionList({
  list,
  title,
  items,
  open,
  onOpenChange,
  trigger,
}: {
  list: EditableList;
  title: string;
  /** The lead stages carry their role and how many leads hold each; a paper kind its template. */
  items: readonly ((OptionItem | LeadStage) & { templateId?: string | null })[];
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The button's words where "Edit list…" alone would not say which list (two side by side in Log activity). */
  trigger?: string;
}) {
  const t = useTranslations("configKit");
  const stages = list === "lead_stage";
  const steps = list.startsWith("milestone_step:") ? list.slice("milestone_step:".length) : null;
  const kinds = list.startsWith("paper_kind:") ? list.slice("paper_kind:".length) : null;
  const roleSwitch: RoleSwitch | undefined = kinds
    ? {
        role: "closes",
        label: t("closesDeal"),
        hint: t("closesDealHint"),
        rowLabel: (label) => t("closesDealLabel", { label }),
        failed: (label) => t("closesDealFailed", { label }),
      }
    : steps
    ? {
        role: "",
        label: t("stepRole"),
        hint: t("stepRoleHint"),
        rowLabel: (label) => t("stepRoleLabel", { label }),
        failed: (label) => t("stepRoleFailed", { label }),
        choices: { none: t("stepRoleNone"), options: MILESTONE_STEP_ROLES.map((role) => ({ value: role, label: t(`stepRoles.${role}`) })) },
      }
    : list === "decision_topic"
      ? {
          role: "cumulative",
          label: t("cumulative"),
          hint: t("cumulativeHint"),
          rowLabel: (label) => t("cumulativeLabel", { label }),
          failed: (label) => t("cumulativeFailed", { label }),
        }
      : list === "partner_kind"
        ? {
            role: "earns",
            label: t("earns"),
            hint: t("earnsHint"),
            rowLabel: (label) => t("earnsLabel", { label }),
            failed: (label) => t("roleFailed", { label }),
          }
        : list === "call_outcome"
          ? {
              role: "connected",
              choices: { none: t("outcomeRoles.none"), options: CALL_OUTCOME_ROLES.map((role) => ({ value: role, label: t(`outcomeRoles.${role}`) })) },
              label: t("outcomeRole"),
              hint: t("outcomeRoleHint"),
              rowLabel: (label) => t("outcomeRoleLabel", { label }),
              failed: (label) => t("roleFailed", { label }),
            }
          : list === "disqualify_reason"
            ? {
                // PROC-11: which reasons let a lead be reopened once a way to the person is found.
                role: "reopens",
                label: t("reopens"),
                hint: t("reopensHint"),
                rowLabel: (label) => t("reopensLabel", { label }),
                failed: (label) => t("reopensFailed", { label }),
              }
            : list === "outreach_channel"
              ? {
                  // PROC-13: which channels the Overview counts as outreach, on the three it has records for.
                  role: "outreach",
                  label: t("outreach"),
                  hint: t("outreachHint"),
                  rowLabel: (label) => t("outreachLabel", { label }),
                  failed: (label) => t("outreachFailed", { label }),
                  only: Object.keys(OUTREACH_COUNTED_KEYS),
                }
              : undefined;
  // What a locked row says: the company profile's kind, or a partnership lead's start or end.
  const lockedWhy = list === "partner_lead_status" ? t("partnerLeadStatusLocked") : t("profileLocked");
  // A stage's lock and its leads (Corwin); its leads move only to a working stage before the meeting ones.
  const ladder = stages ? ladderOf(items as readonly LeadStage[]) : [];
  const stageRow = (stage: LeadStage) => ({
    keep: stageLockReason(stage.role) ?? undefined,
    usage: stage.held ? t("leadsHeld", { count: stage.held }) : undefined,
    noLanding: !ladder.includes(stage.key) || stage.role === "meeting_booked" || stage.role === "meeting_held",
  });
  // A call outcome's stages and words, on a line under it. Words are typed comma-separated.
  const words = (text: string) => text.split(",").map((w) => w.trim()).filter(Boolean);
  const answered = (r: { error?: string } | undefined) => (r?.error ? { error: r.error } : undefined);
  const outcomeExtra = (key: string) => {
    const item = items.find((i) => i.key === key) as OptionItem | undefined;
    if (!item) return null;
    const save = (change: { offeredAt?: string | null; dialerWords?: string[]; voicemailWords?: string[] }) =>
      updateOptionAction("call_outcome", key, change).then(answered);
    return (
      <>
        <span className="flex items-baseline gap-1.5">
          <span className="shrink-0">{t("offeredAt")}</span>
          <InlineEdit
            value={item.offeredAt ?? "always"}
            label={t("offeredAtLabel", { label: item.label })}
            options={[{ value: "always", label: t("offeredAtAlways") }, ...OUTCOME_PHASES.map((p) => ({ value: p, label: t(`offeredAtPhases.${p}`) }))]}
            action={(next) => save({ offeredAt: next === "always" ? null : next })}
          />
        </span>
        <span className="flex min-w-48 flex-1 items-baseline gap-1.5" title={t("dialerWordsHint")}>
          <span className="shrink-0">{t("dialerWords")}</span>
          <InlineEdit
            value={(item.dialerWords ?? []).join(", ")}
            label={t("dialerWordsLabel", { label: item.label })}
            placeholder={t("wordsNone")}
            action={(next) => save({ dialerWords: words(next) })}
          />
        </span>
        {item.role === "no_contact" ? (
          <span className="flex min-w-48 basis-full items-baseline gap-1.5" title={t("voicemailWordsHint")}>
            <span className="shrink-0">{t("voicemailWords")}</span>
            <InlineEdit
              value={(item.voicemailWords ?? []).join(", ")}
              label={t("voicemailWordsLabel", { label: item.label })}
              placeholder={t("wordsNone")}
              action={(next) => save({ voicemailWords: words(next) })}
            />
          </span>
        ) : null}
      </>
    );
  };
  const update = (key: string, change: { label?: string; after?: string | null; archived?: boolean; role?: string | null }) =>
    stages
      ? setLeadStageAction(key, change)
      : steps
        ? setMilestoneStepAction(steps, key, change)
        : kinds
          ? setPaperKindAction(kinds, key, change)
          : updateOptionAction(list as OptionListName, key, change);
  return (
    <Dialog {...(open !== undefined ? { open, onOpenChange } : {})}>
      {open === undefined ? <DialogTrigger className={buttonClass({ variant: "ghost", size: "xs" })}>{trigger ?? t("editList")}</DialogTrigger> : null}
      {/* Wide enough that a key, its role switch and the arrows sit on the name's line (a narrow one wrapped them). */}
      <DialogContent size="lg" closeLabel={t("close")}>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          {stages ? t("stageListHint") : steps ? t("stepListHint") : kinds ? t("kindListHint") : list === "call_outcome" ? t("outcomeListHint") : t("editListHint")}
        </DialogDescription>
        {/* Never inside a form: the editor's add box is a form of its own (OptionListEditor). */}
        <div className="mt-4">
          <OptionListEditor
            mode="options"
            label={title}
            rows={items.map((i) => ({
              value: i.key,
              label: i.label,
              tone: "neutral",
              archived: !i.active,
              ...("system" in i && i.system ? { locked: lockedWhy } : {}),
              ...(i.role !== undefined ? { role: i.role } : {}),
              ...(kinds ? { text: i.templateId ?? null } : {}),
              ...(stages ? stageRow(i as LeadStage) : {}),
            }))}
            actions={{
              create: (option) =>
                stages
                  ? addLeadStageAction(option)
                  : steps
                    ? addMilestoneStepAction(steps, option)
                    : kinds
                      ? addPaperKindAction(kinds, option)
                      : createOptionAction(list as OptionListName, option),
              update,
              // A stage that holds leads is archived by moving them first (Corwin).
              ...(stages ? { archiveMoving: (from: string, into: string) => setLeadStageAction(from, { archived: true, moveTo: into }) } : {}),
            }}
            editable
            tones={false}
            addable
            roleSwitch={roleSwitch}
            // A channel's stored key beside its name left LinkedIn's row no room for its tick (polish).
            values={list !== "outreach_channel"}
            rowExtra={list === "call_outcome" ? outcomeExtra : undefined}
            rowText={
              kinds
                ? {
                    label: (label) => t("kindTemplateLabel", { label }),
                    placeholder: t("kindTemplateBrand"),
                    save: (key, text) => setPaperKindAction(kinds, key, { templateId: text.trim() || null }),
                  }
                : undefined
            }
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
