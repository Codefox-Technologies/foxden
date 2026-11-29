import Link from "next/link";
import { sql as dsql } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { Archive, ArrowUpRight, LockKeyhole, Pencil, Plus, Send, Workflow } from "lucide-react";
import { asc } from "drizzle-orm";
import { brands as brandsTable } from "@/db/schema";
import { features } from "@/config/env";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { listPipelinesWithStages } from "@/modules/pipelines/service";
import { Badge, Field, Input, Table, Td, Th, leadStatusTone, stageHues } from "@/components/ui";
import { getSettings } from "@/modules/settings/registry";
import { LEAD_STAGES, configuredStageLabel, stageLabel } from "@/modules/leads/stage-labels";
import { renameLead } from "@/modules/leads/noun";
import { setLeadStageLabelsAction } from "../options/actions";
import { boardStages } from "@/modules/leads/discovery";
import { leadStages } from "@/modules/settings/option-lists";
import { ModalFooter } from "@/components/modal";
import { Popup } from "@/components/popup";
import { FluidStageBars } from "@brand/react/FluidCharts";
import { SaveRow, SettingsPageHeader, SettingsSection, SettingsStack } from "../components";
import { ActionForm } from "@/components/action-form";
import { CloseOnSave } from "../close-on-save";
import {
  addStageAction,
  archivePipelineAction,
  archiveStageAction,
  createPipelineAction,
  duplicatePipelineAction,
  moveStageAction,
  removeStageAction,
  renamePipelineAction,
  setPulseHandoffStageAction,
  setStageProbabilityAction,
  updateStageAction,
} from "../actions";
import { HUES } from "@/common/tones";
import { StageRows } from "./stage-rows";
import { STAGE_ROLES } from "@/modules/pipelines/roles";
import { Select } from "@brand/react/controls";
import { RowActions } from "@brand/react/RowActions";

export const dynamic = "force-dynamic";

export default async function PipelinesSettingsPage() {
  const [user, t, tc, tp, tl, settings, tr] = await Promise.all([
    requireUser(),
    getTranslations("settings.pipelines"),
    getTranslations("common"),
    getTranslations("settings.pages"),
    getTranslations("leads"),
    getSettings(db),
    getTranslations("stageRoles"),
  ]);
  const isAdmin = user.role === "admin";
  // The handoff stage does nothing without Pulse (`isHandoffStage`), so an
  // instance that has none is neither shown it nor offered the setting.
  const pulse = features.pulseHandoff();
  const [pipelines, brands] = await Promise.all([
    listPipelinesWithStages(db),
    db.select({ id: brandsTable.id, name: brandsTable.name }).from(brandsTable).orderBy(asc(brandsTable.name)),
  ]);

  const counts = await db.execute(dsql`
    SELECT stage_id,
           count(*)::int AS n,
           count(*) FILTER (WHERE status = 'open')::int AS open_n
    FROM deals GROUP BY stage_id
  `);
  const countRows = counts as unknown as Array<Record<string, unknown>>;
  const countByStage = new Map(countRows.map((r) => [r.stage_id as string, Number(r.n)]));
  // The board opens with the leads at the stages worked there (Bastian;
  // PROC-14), each pipeline with its own brand's. Shown here so nobody adds a
  // "Discovery" opportunity stage beside them; they move on the lead.
  const onBoard = boardStages(await leadStages(db));
  const discoveryCounts = (await db.execute(dsql`
    SELECT brand_id, status::text AS status, count(*)::int AS n
    FROM leads WHERE status IN (SELECT key FROM option_list_items WHERE list = 'lead_stage' AND on_board) GROUP BY 1, 2
  `)) as unknown as Array<{ brand_id: string; status: string; n: number }>;
  const leadsAt = (brandId: string, status: string) =>
    Number(discoveryCounts.find((r) => r.brand_id === brandId && r.status === status)?.n ?? 0);
  const leadStage = (slug: string) => stageLabel(settings.leadStageLabels, slug, (k) => tl(`statuses.${k}`));
  // A won or lost deal parks on its terminal stage forever, so a lifetime count
  // per stage compares a stage that empties as deals move through it against
  // two that only ever fill — and the chart scales to the largest bar, which
  // drew Discovery as a sliver beside Closed Won on an instance with a year of
  // history. The per-row counts below stay lifetime: a number is a fact, and
  // they link to a board that can show closures.
  const openByStage = new Map(countRows.map((r) => [r.stage_id as string, Number(r.open_n)]));
  // The first stage is where every opportunity that names no stage starts, a
  // conversion among them, and a rule that acts on a deal created there acts
  // on those. One click on a Move used to change it unasked, so the two moves
  // that change it ask first, naming both stages, as Remove does; the rest
  // stay one click.
  const firstStageConfirm = (name: string, current: string, confirmLabel: string) => ({
    title: t("firstStageTitle", { name }),
    message: t("firstStageMessage", { name, current }),
    confirmLabel,
    tone: "primary" as const,
  });

  return (
    <div>
      <SettingsPageHeader
        icon={Workflow}
        title={tp("pipelinesTitle")}
        description={tp("pipelinesDescription")}
        actions={
          isAdmin ? (
            // A new pipeline starts with three open stages, Won and Lost (Corwin).
            <Popup variant="primary" icon={<Plus className="size-3.5" aria-hidden />} label={t("newPipeline")} title={t("newPipeline")} description={t("newPipelineHint")}>
              <ActionForm action={createPipelineAction} closeDialogOnSuccess messageAt="end" className="space-y-4">
                <Field label={t("pipelineName")}>
                  <Input name="name" required maxLength={80} />
                </Field>
                {brands.length > 1 ? (
                  <Field label={t("pipelineBrand")} hint={t("pipelineBrandHint")}>
                    <Select name="brandId" defaultValue={pipelines[0]?.brandId ?? ""}>
                      {brands.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                ) : null}
                <ModalFooter label={t("newPipeline")} />
              </ActionForm>
            </Popup>
          ) : null
        }
      />
      <SettingsStack>
        {pipelines.map((pipeline) => {
          // The counts were 12px grey text at the end of each row, so a
          // pipeline with 90% of its deals stuck in one stage looked identical
          // to an evenly spread one — and an unweighted stage reads here as a
          // fat bar with no weight beside it, which is what the badge below is
          // trying to say in words.
          const bars = pipeline.stages
            .filter((stage) => !stage.isWon && !stage.isLost)
            .map((stage) => {
              const n = openByStage.get(stage.id) ?? 0;
              return { label: stage.name, value: n, valueLabel: n };
            });
          return (
            <SettingsSection
              key={pipeline.id}
              title={pipeline.name}
              description={t("pipelineLine", { brand: pipeline.brandName, slug: pipeline.slug, count: pipeline.stages.length })}
              flush
              actions={
                isAdmin ? (
                  <>
                    {/* The pipeline's own name, which every deal on it shows. The
                        slug under the title stays: it is the board's URL and what
                        the automation rules match on. */}
                    <Popup icon={<Pencil className="size-3.5" aria-hidden />} label={tc("rename")} title={t("renamePipelineTitle", { name: pipeline.name })} description={t("renamePipelineHint")}>
                      <form action={renamePipelineAction} className="space-y-4">
                        <input type="hidden" name="pipelineId" value={pipeline.id} />
                        <Field label={t("pipelineName")}>
                          <Input name="name" required maxLength={80} defaultValue={pipeline.name} />
                        </Field>
                        <ModalFooter label={t("renamePipeline")} />
                        <CloseOnSave saved={tc("toast.renamed")} />
                      </form>
                    </Popup>
                    {pulse ? (
                      <Popup icon={<Send className="size-3.5" aria-hidden />} label={t("pulseHandoffShort")} title={t("pulseHandoffStage")} description={t("pulseHandoffHint")}>
                        <form action={setPulseHandoffStageAction} className="space-y-4">
                          <input type="hidden" name="pipelineId" value={pipeline.id} />
                          <Field label={t("pulseHandoffStage")}>
                            <Select name="stageId" defaultValue={pipeline.stages.find((stage) => stage.pulseHandoffTrigger)?.id ?? ""}>
                              <option value="">{t("pulseHandoffDisabled")}</option>
                              {pipeline.stages.filter((stage) => !stage.isWon && !stage.isLost).map((stage) => <option key={stage.id} value={stage.id}>{stage.name}</option>)}
                            </Select>
                          </Field>
                          <ModalFooter label={tc("save")} />
                          <CloseOnSave />
                        </form>
                      </Popup>
                    ) : null}
                    <Popup variant="primary" icon={<Plus className="size-3.5" aria-hidden />} label={t("addStage").replace(/^\+\s*/, "")} title={t("addStageTitle", { name: pipeline.name })} description={t("addStageNote")}>
                      <form action={addStageAction} className="space-y-4">
                        <input type="hidden" name="pipelineId" value={pipeline.id} />
                        <Field label={t("stageName")} hint={t("discoveryNote")}>
                          <Input name="name" required placeholder={t("newStageName")} />
                        </Field>
                        <ModalFooter label={t("addStage").replace(/^\+\s*/, "")} />
                        <CloseOnSave saved={tc("toast.stageAdded")} />
                      </form>
                    </Popup>
                    <RowActions
                      label={t("pipelineActions", { name: pipeline.name })}
                      actions={[
                        {
                          label: t("duplicatePipeline"),
                          run: duplicatePipelineAction.bind(null, pipeline.id, t("copyName", { name: pipeline.name })),
                          done: t("duplicated", { name: pipeline.name }),
                        },
                        {
                          label: t("archivePipeline"),
                          tone: "danger",
                          run: archivePipelineAction.bind(null, pipeline.id),
                          confirm: {
                            title: t("archivePipelineTitle", { name: pipeline.name }),
                            message: t("archivePipelineMessage"),
                            confirmLabel: t("archivePipeline"),
                          },
                        },
                      ]}
                    />
                  </>
                ) : (
                  <Badge tone="outline">{pipeline.brandName}</Badge>
                )
              }
            >
              {bars.every((b) => b.value === 0) ? null : (
                <div className="border-b border-border/60 px-5 py-4">
                  <p className="mb-3 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                    {t("openDealsByStage")}
                  </p>
                  <FluidStageBars rows={bars} />
                </div>
              )}

              <Table className="fx-table-stack table-fixed">
                <thead>
                  <tr>
                    <Th className="w-20">#</Th>
                    <Th>{t("stage")}</Th>
                    <Th className="w-[18%]">{t("stageWeight")}</Th>
                    <Th className="w-[20%]">{t("opportunities")}</Th>
                    <Th className="w-24">
                      <span className="sr-only">{t("stageActionsHead")}</span>
                    </Th>
                  </tr>
                </thead>
                <tbody>
                  {onBoard.map((slug) => {
                    const n = leadsAt(pipeline.brandId, slug);
                    return (
                      <tr key={slug} data-discovery-stage={slug}>
                        <Td className="max-sm:hidden">
                          <span className={`tag tag-${leadStatusTone(slug)} inline-flex size-7 items-center justify-center rounded-lg text-xs font-semibold`}>
                            <LockKeyhole className="size-3.5" aria-hidden />
                          </span>
                        </Td>
                        <Td className="fx-cell-primary">
                          <span className="block truncate font-medium text-foreground">{leadStage(slug)}</span>
                          <span className="fx-cell-sub max-sm:hidden">{t("discoveryStageSub")}</span>
                        </Td>
                        <Td data-label={t("stageWeight")}>
                          <span className="text-xs text-muted-foreground">{t("discoveryNoWeight")}</span>
                        </Td>
                        <Td data-label="">
                          {n === 0 ? (
                            <span className="text-xs text-muted-foreground tabular-nums">{t("leadCount", { count: n })}</span>
                          ) : (
                            <Link
                              href={`/deals?pipeline=${pipeline.slug}`}
                              className="inline-flex items-center gap-1 text-xs font-medium text-accent-700 tabular-nums hover:underline"
                            >
                              {t("leadCount", { count: n })}
                              <ArrowUpRight className="size-3" aria-hidden />
                            </Link>
                          )}
                        </Td>
                        <Td className="fx-cell-end">
                          {isAdmin ? (
                            <Link href="#lead-stages" className="text-xs font-medium text-accent-700 hover:underline">
                              {t("discoveryRename")}
                            </Link>
                          ) : null}
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
                <StageRows
                  pipelineId={pipeline.id}
                  editable={isAdmin}
                  rows={pipeline.stages.map((stage, index) => {
                    const n = countByStage.get(stage.id) ?? 0;
                    const label = t("dealCount", { count: n });
                    // The stage's hue, as its chips wear it on the board and in the table.
                    const hue = stageHues(pipeline.stages).get(stage.id);
                    // What "By its place" would give it, for that choice's swatch.
                    const placed = stageHues(pipeline.stages.map((s) => ({ ...s, color: null })));
                    // The board hides closures older than 30 days unless the
                    // status is explicit, so terminal stages pin it or the
                    // link lands on a shorter list than the count promises.
                    const status = stage.isWon ? "&status=won" : stage.isLost ? "&status=lost" : "";
                    const weight =
                      stage.probability !== null
                        ? `${stage.probability}%`
                        : stage.isWon
                          ? "100%"
                          : stage.isLost
                            ? "0%"
                            : t("unweighted");
                    return {
                      id: stage.id,
                      slug: stage.slug,
                      name: stage.name,
                      hue: hue ?? "gray",
                      locked: stage.isWon || stage.isLost,
                      cells: (
                      <>
                        <Td className="fx-cell-primary">
                          <span className="block truncate font-medium text-foreground">{stage.name}</span>
                          <span className="fx-cell-sub max-sm:hidden">
                            {[
                              stage.isWon ? t("wonStage") : null,
                              stage.isLost ? t("lostStage") : null,
                              pulse && stage.pulseHandoffTrigger ? t("pulseHandoffStage") : null,
                              stage.rottingDays !== null ? t("stuckAfter", { count: stage.rottingDays }) : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </Td>
                        <Td data-label={t("stageWeight")} className="tabular-nums">
                          {/* The weight this stage carries in the weighted
                              pipeline. Blank is not zero — it is "no weight
                              set", which every stage added through this page
                              has silently been since the column shipped,
                              contributing nothing to the forecast beside a full
                              Total Open Pipeline. Won and lost stages are
                              settled by their flags and say so. */}
                          {isAdmin ? (
                            <Popup
                              variant="link"
                              label={weight}
                              ariaLabel={`${stage.name}: ${t("stageWeight")}`}
                              title={t("weightTitle", { name: stage.name })}
                              description={t("weightHint")}
                            >
                              <ActionForm action={setStageProbabilityAction} closeDialogOnSuccess messageAt="end" className="space-y-4">
                                <input type="hidden" name="stageId" value={stage.id} />
                                <Field label={`${t("stageWeight")} (%)`}>
                                  <input
                                    name="probability"
                                    inputMode="numeric"
                                    defaultValue={stage.probability ?? ""}
                                    placeholder={stage.isWon ? "100" : stage.isLost ? "0" : t("unweighted")}
                                    className="fx-input"
                                  />
                                </Field>
                                <ModalFooter label={tc("save")} />
                              </ActionForm>
                            </Popup>
                          ) : (
                            <span className={stage.probability === null && !stage.isWon && !stage.isLost ? "text-xs text-muted-foreground" : "text-sm"}>
                              {weight}
                            </span>
                          )}
                        </Td>
                        <Td data-label="">
                          {n === 0 ? (
                            <span className="text-xs text-muted-foreground tabular-nums">{label}</span>
                          ) : (
                            <Link
                              href={`/deals?pipeline=${pipeline.slug}&stage=${stage.slug}${status}`}
                              className="inline-flex items-center gap-1 text-xs font-medium text-accent-700 tabular-nums hover:underline"
                            >
                              {label}
                              <ArrowUpRight className="size-3" aria-hidden />
                            </Link>
                          )}
                        </Td>
                        <Td className="fx-cell-end">
                          {isAdmin ? (
                            <span className="flex items-center justify-end gap-1">
                              {/* Name, weight, colour and days before stuck in one
                                  popup (Corwin). Won and lost are settled
                                  by their flags, so they take neither weight nor days. */}
                              <Popup
                                variant="icon"
                                icon={<Pencil className="size-3.5" aria-hidden />}
                                ariaLabel={t("editStageTitle", { name: stage.name })}
                                title={t("editStageTitle", { name: stage.name })}
                                description={t("editStageHint")}
                              >
                                <ActionForm action={updateStageAction} closeDialogOnSuccess messageAt="end" className="space-y-4">
                                  <input type="hidden" name="stageId" value={stage.id} />
                                  <Field label={t("stageName")}>
                                    <Input name="name" required maxLength={80} defaultValue={stage.name} />
                                  </Field>
                                  {stage.isWon || stage.isLost ? null : (
                                    <div className="grid gap-4 sm:grid-cols-2">
                                      <Field label={`${t("stageWeight")} (%)`}>
                                        <input
                                          name="probability"
                                          inputMode="numeric"
                                          defaultValue={stage.probability ?? ""}
                                          placeholder={t("unweighted")}
                                          className="fx-input"
                                        />
                                      </Field>
                                      <Field label={t("rottingDays")} hint={t("rottingDaysHint", { days: settings.dealStuckDays })}>
                                        <input
                                          name="rottingDays"
                                          inputMode="numeric"
                                          defaultValue={stage.rottingDays ?? ""}
                                          placeholder={String(settings.dealStuckDays)}
                                          className="fx-input"
                                        />
                                      </Field>
                                    </div>
                                  )}
                                  {/* Won and lost are roles too (DEAL-15): a pipeline may count several stages as won or lost. */}
                                  <Field label={tr("label")} hint={tr("hint")}>
                                    <Select name="role" defaultValue={stage.isWon ? "won" : stage.isLost ? "lost" : (stage.role ?? "")}>
                                      <option value="">{tr("none")}</option>
                                      {STAGE_ROLES.map((r) => (
                                        <option key={r} value={r}>
                                          {tr(r)}
                                        </option>
                                      ))}
                                      <option value="won">{tr("countsAsWon")}</option>
                                      <option value="lost">{tr("countsAsLost")}</option>
                                    </Select>
                                  </Field>
                                  <fieldset>
                                    <legend className="mb-2 text-sm font-medium">{t("stageColour")}</legend>
                                    <div className="flex flex-wrap gap-2">
                                      {[null, ...HUES].map((h) => (
                                        <label key={h ?? "auto"} className="inline-flex cursor-pointer items-center gap-1.5">
                                          <input type="radio" name="color" value={h ?? ""} defaultChecked={(stage.color ?? null) === h} />
                                          <span className={`tag tag-${h ?? placed.get(stage.id)} rounded-full px-2 py-0.5 text-xs font-medium`}>
                                            {h ? t(`hues.${h}`) : t("stageColourAuto")}
                                          </span>
                                        </label>
                                      ))}
                                    </div>
                                  </fieldset>
                                  <ModalFooter label={tc("save")} />
                                </ActionForm>
                              </Popup>
                              {/* Archive rather than remove a used stage (Corwin):
                                  its open opportunities move first, and the
                                  row stays for the history that names it. */}
                              {!stage.isWon && !stage.isLost ? (
                                <Popup
                                  variant="icon"
                                  icon={<Archive className="size-3.5" aria-hidden />}
                                  ariaLabel={t("archiveStageTitle", { name: stage.name })}
                                  title={t("archiveStageTitle", { name: stage.name })}
                                  description={t("archiveStageHint")}
                                >
                                  <ActionForm action={archiveStageAction} closeDialogOnSuccess messageAt="end" className="space-y-4">
                                    <input type="hidden" name="pipelineId" value={pipeline.id} />
                                    <input type="hidden" name="stageSlug" value={stage.slug} />
                                    {(openByStage.get(stage.id) ?? 0) > 0 ? (
                                      <Field label={t("archiveMoveTo", { count: openByStage.get(stage.id) ?? 0 })}>
                                        <Select name="moveTo" required defaultValue="">
                                          <option value="" disabled>
                                            {t("archivePick")}
                                          </option>
                                          {pipeline.stages
                                            .filter((s) => s.id !== stage.id && !s.isWon && !s.isLost)
                                            .map((s) => (
                                              <option key={s.id} value={s.slug}>
                                                {s.name}
                                              </option>
                                            ))}
                                        </Select>
                                      </Field>
                                    ) : (
                                      <p className="text-sm text-muted-foreground">{t("archiveEmpty")}</p>
                                    )}
                                    <ModalFooter label={t("archiveStage")} />
                                  </ActionForm>
                                </Popup>
                              ) : null}
                              {/* Won and lost stay where they are. A move or a
                                  removal the service refuses comes back as a
                                  toast saying why: a stage that has been used, a
                                  rule or the handoff depend on, or the only open
                                  one stays. */}
                              {!stage.isWon && !stage.isLost ? (
                                <RowActions
                                  label={t("stageActions", { name: stage.name })}
                                  actions={[
                                    {
                                      label: t("moveUp"),
                                      hidden: index === 0,
                                      run: moveStageAction.bind(null, pipeline.id, stage.slug, "up"),
                                      confirm:
                                        index === 1
                                          ? firstStageConfirm(stage.name, pipeline.stages[0]!.name, t("moveUp"))
                                          : undefined,
                                    },
                                    {
                                      label: t("moveDown"),
                                      // The last open stage: what follows it is won and lost.
                                      hidden:
                                        !pipeline.stages[index + 1] ||
                                        pipeline.stages[index + 1]!.isWon ||
                                        pipeline.stages[index + 1]!.isLost,
                                      run: moveStageAction.bind(null, pipeline.id, stage.slug, "down"),
                                      confirm:
                                        index === 0 && pipeline.stages[1]
                                          ? firstStageConfirm(pipeline.stages[1].name, stage.name, t("moveDown"))
                                          : undefined,
                                    },
                                    {
                                      label: t("removeStage"),
                                      tone: "danger",
                                      run: removeStageAction.bind(null, pipeline.id, stage.slug),
                                      confirm: {
                                        title: t("removeStageTitle", { name: stage.name }),
                                        message: t("removeStageMessage"),
                                        confirmLabel: t("removeStage"),
                                      },
                                    },
                                  ]}
                                />
                              ) : null}
                            </span>
                          ) : null}
                        </Td>
                      </>
                      ),
                    };
                  })}
                />
              </Table>
              {isAdmin ? (
                <p className="flex items-center gap-1.5 border-t border-border/60 px-5 py-3 text-xs text-muted-foreground">
                  <LockKeyhole className="size-3.5 shrink-0" aria-hidden="true" />
                  {t("addStageNote")}. {t("discoveryNote")}
                </p>
              ) : null}
            </SettingsSection>
          );
        })}
        {/* The lead funnel's words beside the opportunity stages, so every
            stage is named in one place (Corwin). The same setting as
            Settings → Options. The steps are added, ordered and archived with
            Edit list… beside the stages on Leads (K5: this said they were fixed). */}
        <SettingsSection
          id="lead-stages"
          title={renameLead("Lead stages", settings.leadNoun)}
          description={renameLead("Your own words for each step of the lead funnel. To add, reorder or archive a step, use Edit list… beside the stages on the Leads page.", settings.leadNoun)}
        >
          {isAdmin ? (
            <ActionForm action={setLeadStageLabelsAction} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {LEAD_STAGES.map((slug) => (
                  <Field key={slug} label={stageLabel([], slug)}>
                    <input
                      name={`stage:${slug}`}
                      defaultValue={configuredStageLabel(settings.leadStageLabels, slug)}
                      placeholder={stageLabel([], slug)}
                      className="fx-input"
                    />
                  </Field>
                ))}
              </div>
              <SaveRow note={<p>{t("leadStagesNote")}</p>} />
            </ActionForm>
          ) : (
            <p className="flex flex-wrap gap-2">
              {LEAD_STAGES.map((slug) => (
                <Badge key={slug} tone={leadStatusTone(slug)}>
                  {leadStage(slug)}
                </Badge>
              ))}
            </p>
          )}
        </SettingsSection>
      </SettingsStack>
    </div>
  );
}
