"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useActionState } from "@/components/toasts";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { Visibility } from "@codefox/shared/access";
import { Eye } from "lucide-react";
import { PageHeader } from "@brand/react/feedback";
import { Dialog } from "@brand/react/Dialog";
import { RowActions, type RowAction } from "@brand/react/RowActions";
import { ModalContent, ModalFooter } from "@/components/modal";
import { toast } from "@brand/react/toast-store";
import { Button } from "@/components/ui";
import {
  createDashboardAction,
  deleteDashboardAction,
  renameDashboardAction,
  saveAsTemplateAction,
  saveDashboardAction,
  type DashboardActionState,
} from "./actions";
import { useChooseDefault, type DefaultItem } from "./default-menu";

/** "Copy": anyone who can see a dashboard makes a private one of their own from it, opened in edit mode. */
export function CopyDashboardButton({ dashboardId }: { dashboardId: string }) {
  const t = useTranslations("dashboards");
  const [state, action, pending] = useActionState<DashboardActionState, FormData>(createDashboardAction, {});
  return (
    <form action={action} className="inline-flex items-center gap-2">
      <input type="hidden" name="from" value={`copy:${dashboardId}`} />
      <Button type="submit" variant="secondary" loading={pending} loadingLabel={t("creating")}>
        {t("copy")}
      </Button>
      {state.error ? (
        <span className="text-xs text-danger-600" role="alert">
          {state.error}
        </span>
      ) : null}
    </form>
  );
}

/**
 * Delete, as the ⋯ beside a report's name and a switcher row offer it: the
 * danger confirm (a template's says the reports made from it stay, since each
 * is a copy of its own), then a toast, and the open report goes to /dashboard,
 * which opens the person's default (Corwin).
 */
export function useDeleteAction() {
  const t = useTranslations("dashboards");
  const router = useRouter();
  return (report: { id: string; name: string; template?: boolean }, open: boolean): RowAction => ({
    label: t("delete"),
    tone: "danger",
    confirm: {
      title: t("deleteTitle", { name: report.name }),
      message: report.template ? t("deleteTemplateMessage") : t("deleteMessage"),
      confirmLabel: t("delete"),
      tone: "danger",
    },
    run: async () => {
      const result = await deleteDashboardAction(report.id);
      if (result.error) return result;
      toast(t("deleted", { name: report.name }), { tone: "success" });
      if (open) router.push("/dashboard");
      else router.refresh();
      return result;
    },
  });
}

/**
 * A name edited where it is shown (a report's title, a switcher row): Enter or
 * leaving the field saves, Escape puts it back. Resolves to the name shown.
 */
export function useRename(dashboardId: string, name: string) {
  const router = useRouter();
  const [renaming, setRenaming] = useState(false);
  const [shown, setShown] = useState(name);
  const save = async (value: string) => {
    setRenaming(false);
    const next = value.trim().slice(0, 80);
    if (!next || next === shown) return;
    setShown(next);
    const result = await renameDashboardAction(dashboardId, next);
    if (result.error) {
      setShown(shown);
      toast(result.error, { tone: "danger" });
    } else router.refresh();
  };
  const field = (className: string) => (
    <input
      autoFocus
      defaultValue={shown}
      maxLength={80}
      aria-label={`Name of ${shown}`}
      className={className}
      onBlur={(event) => void save(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setRenaming(false);
        }
      }}
    />
  );
  return { renaming, start: () => setRenaming(true), shown, field };
}

interface TitleValues {
  name: string;
  /** What the open report was read at, for Who sees it. */
  version: number;
  visibility: Visibility;
  template: boolean;
  /** The owner: Rename, Duplicate and Who sees it. */
  canEdit: boolean;
  canDelete: boolean;
  /** An admin, who may publish beyond themselves. */
  canPublish: boolean;
  defaults: readonly DefaultItem[];
  /** In edit mode the ⋯ waits: the edit bar's saves are chained on one version. */
  editing: boolean;
}

/**
 * A report's name with its ⋯ beside it, in view mode, no Edit needed (Corwin,
 * "I cant delete a template created until I do edit and click
 * settings, simplify stuff"): Rename in place, Duplicate, Save as template,
 * the default, Who sees it, and Delete in red. Each only for whoever may.
 */
export function DashboardTitle({ dashboardId, values, description, actions: headActions }: { dashboardId: string; values: TitleValues; description: ReactNode; actions: ReactNode }) {
  const t = useTranslations("dashboards");
  const router = useRouter();
  const rename = useRename(dashboardId, values.name);
  const chooseDefault = useChooseDefault(dashboardId);
  const deleteAction = useDeleteAction();
  const [whoSees, setWhoSees] = useState(false);
  const actions: RowAction[] = [
    { label: t("rename"), hidden: !values.canEdit, run: rename.start },
    {
      label: t("duplicate"),
      hidden: !values.canEdit,
      // Opens the copy in edit mode, as New report's "A copy of this report" does.
      run: () => {
        const form = new FormData();
        form.set("from", `copy:${dashboardId}`);
        return createDashboardAction({}, form);
      },
    },
    {
      label: t("saveAsTemplate"),
      // A template saved as a template would be a second copy of the same.
      hidden: values.template,
      run: async () => {
        const result = await saveAsTemplateAction(dashboardId);
        if (!result.error) {
          toast(t("savedAsTemplate"), { tone: "success" });
          // The switcher and Start from list it now.
          router.refresh();
        }
        return result;
      },
    },
    ...values.defaults.map((item) => ({ label: t(`defaultItems.${item}`), run: () => chooseDefault(item) })),
    { label: t("whoSeesItem"), hidden: !values.canEdit, run: () => setWhoSees(true) },
    { ...deleteAction({ id: dashboardId, name: rename.shown, template: values.template }, true), hidden: !values.canDelete },
  ];
  return (
    <>
      <PageHeader
        title={rename.renaming ? rename.field("fx-input fx-page-title h-auto w-[min(32rem,100%)] py-0") : rename.shown}
        state={values.editing ? <span /> : <RowActions label={t("actionsFor", { name: rename.shown })} actions={actions} className="shrink-0" />}
        description={description}
        actions={headActions}
      />
      {values.canEdit ? (
        <WhoSeesDialog dashboardId={dashboardId} values={values} open={whoSees} onClose={() => setWhoSees(false)} />
      ) : null}
    </>
  );
}

/** Who sees it: only an admin is offered admins or org; everyone else is told why. */
function WhoSeesDialog({ dashboardId, values, open, onClose }: { dashboardId: string; values: TitleValues; open: boolean; onClose: () => void }) {
  const t = useTranslations("dashboards");
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const levels = values.canPublish ? (["private", "admins", "org"] as const) : (["private"] as const);
  return (
    <Dialog open={open} onClose={onClose}>
      <ModalContent title={t("whoSees")} closeLabel={t("close")} icon={<Eye />} record={null}>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            const visibility = String(new FormData(event.currentTarget).get("visibility"));
            start(async () => {
              const result = await saveDashboardAction(dashboardId, { version: values.version, visibility });
              setError(result.error);
              if (result.error) return;
              onClose();
              router.refresh();
            });
          }}
        >
          <fieldset className="space-y-2">
            <legend className="fx-sr-only">{t("whoSees")}</legend>
            {(values.canPublish || values.visibility === "private" ? levels : [values.visibility, "private"]).map((level) => (
              <label
                key={level}
                className="flex cursor-pointer items-start gap-3 rounded-xl border border-border p-3 text-sm hover:bg-[var(--fx-hover,var(--fx-accent-soft))] has-[:checked]:border-[var(--fx-accent)] has-[:checked]:bg-[var(--fx-accent-soft)]"
              >
                <input type="radio" name="visibility" value={level} defaultChecked={values.visibility === level} className="mt-1" />
                <span>
                  <span className="block font-medium">{t(`visibility.${level}`)}</span>
                  <span className="block text-xs text-muted-foreground">{t(`visibilityHint.${level}`)}</span>
                </span>
              </label>
            ))}
            {!values.canPublish ? <p className="text-xs text-muted-foreground">{t("onlyAdminsPublish")}</p> : null}
          </fieldset>
          <ModalFooter label={t("save")} pendingLabel={t("saving")} pending={pending} error={error} />
        </form>
      </ModalContent>
    </Dialog>
  );
}
