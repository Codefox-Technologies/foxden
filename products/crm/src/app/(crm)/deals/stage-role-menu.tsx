"use client";

import { useTranslations } from "next-intl";
import { Check } from "lucide-react";
import { RowActions } from "@brand/react/RowActions";
import { STAGE_ROLES, type StageRole } from "@/modules/pipelines/roles";
import { setStageRoleAction } from "./actions";

/**
 * The stage ⋯ on a board column, for admins (Anselm): what the stage is
 * for, which every rule reads instead of its name. "Counts as won" and "Counts
 * as lost" make it another closing column (DEAL-15); the service
 * refuses a stage that has been used, and the toast says why.
 */
export function StageRoleMenu({ stage }: { stage: { id: string; name: string; role?: StageRole | null } }) {
  const t = useTranslations("stageRoles");
  const current = stage.role ?? null;
  return (
    <RowActions
      label={t("menu", { name: stage.name })}
      className="-my-1 ml-auto"
      actions={[null, ...STAGE_ROLES].map((role) => ({
        label: `${t("label")}: ${t(role ?? "none")}`,
        icon: role === current ? <Check aria-hidden className="size-3.5" /> : <span aria-hidden className="inline-block size-3.5" />,
        disabled: role === current,
        run: () => setStageRoleAction(stage.id, role),
        done: t("saved", { name: stage.name, role: t(role ?? "none") }),
      })).concat(
        (["won", "lost"] as const).map((outcome) => ({
          label: t(outcome === "won" ? "countsAsWon" : "countsAsLost"),
          icon: <span aria-hidden className="inline-block size-3.5" />,
          disabled: false,
          run: () => setStageRoleAction(stage.id, outcome),
          done: t("countsNow", { name: stage.name, outcome }),
        })),
      )}
    />
  );
}
