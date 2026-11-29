"use client";

import Link from "next/link";
import { useId, useOptimistic, useState, useTransition, type ReactNode, type TransitionStartFunction } from "react";
import { useTranslations } from "next-intl";
import { ArrowDown, ArrowUp, GripVertical, LockKeyhole } from "lucide-react";
import type { ActionState } from "@codefox/shared/http/action";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger, useDialogClose } from "@brand/react/Dialog";
import { RowActions, type RowAction } from "@brand/react/RowActions";
import { IconButton, buttonClass } from "@brand/react/controls";
import { errorMessage, toast, toastError } from "@brand/react/toast-store";
import { planAdditions, type Addition, type SlugPrefix } from "@/common/slug";
import type { Tone } from "@/common/tones";
import { ActionForm } from "@/components/action-form";
import { InlineEdit } from "@/components/inline-edit";
import { useSortable } from "@/components/sortable";
import { TonePicker } from "@/components/tone-picker";
import { Badge, Button, Field, Input, Select, Textarea } from "@/components/ui";
import { anchorBefore, neighbour } from "@/lib/reorder";

/** One option or lead stage, as the server page resolved it. */
export interface OptionRow {
  /** The stored value or stage slug. It never changes: records, filters and history key on it. */
  value: string;
  /** What people read: the row's own label, else the catalogue's, else the value tidied. */
  label: string;
  tone: Tone;
  archived?: boolean;
  /** Who holds it, in words: "37 leads and 12 contacts". Absent when nothing does. */
  usage?: string;
  /** The list, filtered to it. */
  href?: string;
  /** Why it stays where it is. A locked row has no grip and is never archived, merged away or removed. */
  locked?: string;
  /** Why it is never archived (a lead stage a feature depends on; Corwin): a lock and this line. It still moves and renames. */
  keep?: string;
  /** Records never move here when another row is archived (a lead stage only a rule writes). */
  noLanding?: boolean;
  /** Anything else worth saying, such as which integration writes the value. */
  note?: string;
  /** Nothing has ever used it, so it can go rather than be archived. */
  removable?: boolean;
  /** What a new record's dropdown starts on (options with `defaults` only). */
  isDefault?: boolean;
  /** The option's role, on a list whose options take one (`roleSwitch`;). */
  role?: string | null;
  /** The option's own text beside it, on a list that takes one (`rowText`): a paper kind's template. */
  text?: string | null;
}

/** One short text per active row, edited in place (a paper kind's Corsac template). */
interface RowText {
  /** Its accessible name for one row. */
  label: (label: string) => string;
  /** What an empty one reads as. */
  placeholder: string;
  save: (value: string, text: string) => Promise<ActionState>;
  /** A word before the box ("From" before a band's headcount), and the box's width where a template id's is too wide. */
  prefix?: string;
  width?: string;
}

/**
 * One switch per active row for a role the list's options take (
 * a decision topic's `cumulative`), on while the row has it; off sends null.
 * The words come from the screen that knows the list.
 */
export interface RoleSwitch {
  role: string;
  /** Beside the switch: "All stand". */
  label: string;
  /** What on and off do, as its tooltip. */
  hint: string;
  /** Its accessible name for one row. */
  rowLabel: (label: string) => string;
  /** The toast title when a change is refused. */
  failed: (label: string) => string;
  /**
   * A list whose options take one of several roles (a pipeline's milestone
   * steps, a call outcome's): a menu of these instead of the switch,
   * `none` first, with `label` beside it.
   */
  choices?: { none: string; options: ReadonlyArray<{ value: string; label: string }> };
  /** The rows that can take it, when not every one can (the outreach channels'); the rest show none. */
  only?: readonly string[];
}

/** A value records hold that the list does not offer. */
export interface OffListValue {
  /** What records hold, normalized: "sales_navigator". */
  key: string;
  /** Each way it was typed: "Sales Navigator", "sales navigator". */
  spellings: string[];
  /** "12 leads and 3 contacts". */
  usage: string;
}

/** Server actions bound to one list by the server page, each answering in `ActionState`. */
export interface OptionListActions {
  create: (option: { label: string; value: string; after?: string }) => Promise<ActionState>;
  /** `after` moves the row to just after that value; null moves it first. */
  update: (
    value: string,
    change: { label?: string; tone?: Tone; after?: string | null; archived?: boolean; isDefault?: boolean; role?: string | null },
  ) => Promise<ActionState>;
  /** Moves every record from `from` to `into`, one history row each, and archives `from`. Absent: no Merge into (a custom field's options). */
  merge?: (from: string, into: string) => Promise<ActionState>;
  /** Absent: nothing is ever removed outright, only archived (Settings → Picklists). */
  remove?: (value: string) => Promise<ActionState>;
  /** Archives a row records hold by moving them to `into` first (the lead stages): its Archive asks where they go. */
  archiveMoving?: (from: string, into: string) => Promise<ActionState>;
}

type Merging = { value: string; label: string; usage?: string; archive?: boolean };

/** A save nobody waits on: a refusal, or a request that never arrived, becomes a toast. */
const attempt = (title: string, save: Promise<ActionState>) =>
  save.then(
    (result) => {
      if (result?.error) toast(title, { tone: "danger", description: result.error });
    },
    (error) => void toastError(title, error),
  );

/**
 * The editor behind every list a business configures, so each reads and
 * behaves the same: lead sources, company sizes and reasons
 * (`mode="options"`), and the lead stages (`mode="stages"`).
 *
 * Each row: a grip, its colour, its label (renamed in place), the stored
 * value, who uses it, and a ⋯ menu: Archive, Merge into…, and Remove for a
 * value nothing ever used. A locked row (`locked` says why) keeps its place
 * and its menu stays shut; its label and colour still change. Archived values
 * stay on records and in reports, and wait in their own section to be
 * restored. In options mode, values records hold that the list does not offer
 * get a section too, to be added as an option or merged into one.
 *
 * In stages mode the first row is the start (New) and the unlocked rows after
 * it are the band: a new stage, and the leads of a stage being merged away,
 * land only there, and a stage that holds leads is archived by moving them:
 * the band rule (design §3.5). In options mode a value is archived as it is,
 * and any active option can receive a merge.
 *
 * Every edit is its own server action, and the page they revalidate brings the
 * stored list back in the same round trip: a reorder, a rename or a colour
 * shows at once (`useOptimistic`), in its row and in the `preview`, and falls
 * back by itself if refused. Archive alone gets an Undo, the one change that is
 * both easy to regret and one call to reverse; merges and removals are asked
 * about first. Not for use inside a `<form>`.
 */
export function OptionListEditor({
  mode,
  label,
  rows,
  offList = [],
  actions,
  editable,
  preview,
  defaults,
  tones = true,
  addable = true,
  roleSwitch,
  rowText,
  rowExtra,
  values = true,
}: {
  mode: "options" | "stages";
  /** The list's name, for its controls: "Lead sources". */
  label: string;
  rows: readonly OptionRow[];
  offList?: readonly OffListValue[];
  actions: OptionListActions;
  /** Admins edit; everyone else reads. */
  editable: boolean;
  /** Drawn above the list from the rows as shown, so a rename or a colour reaches it before its save lands. */
  preview?: (rows: readonly OptionRow[]) => ReactNode;
  /** Offer Make default / Clear default on each active row, and mark the default (Corwin). */
  defaults?: boolean;
  /** Give each row a colour. Off for a list that has none (call outcomes and reasons; Anselm). */
  tones?: boolean;
  /** Offer the add box and Paste a list. Off for a list whose values carry behaviour (call outcomes). */
  addable?: boolean;
  /** A switch on each active row for a role its options take. Absent: none. */
  roleSwitch?: RoleSwitch;
  /** A short text on each active row. Absent: none. */
  rowText?: RowText;
  /** A list's own controls on each active row, on a line under it (a call outcome's stages and words). */
  rowExtra?: (value: string) => ReactNode;
  /** Each row's stored value beside its name. Off in a small dialog where the row has no room. */
  values?: boolean;
}) {
  const t = useTranslations("configKit");
  const [, startTransition] = useTransition();
  // Each dialog's request runs here, so the dialog stays open until it is
  // answered: dismissed mid-request, a refusal would land on a form nobody sees.
  const [pasteBusy, startPaste] = useTransition();
  const [mergeBusy, startMerge] = useTransition();
  // The active rows as shown: stored, with every move, rename and colour still saving applied.
  const [order, setOrder] = useOptimistic(rows.filter((row) => !row.archived));
  const archived = rows.filter((row) => row.archived);
  const [merging, setMerging] = useState<Merging | null>(null);
  const landing = mode === "stages" ? order.filter((row, i) => i === 0 || !row.locked) : order.filter((row) => !row.noLanding);
  const prefix: SlugPrefix = mode === "stages" ? "stage" : "opt";

  /** A rename or a colour: shown at once, its answer handed back to the field that made it. */
  const change = (row: OptionRow, patch: { label?: string; tone?: Tone; role?: string | null }) =>
    new Promise<ActionState>((resolve) =>
      startTransition(async () => {
        setOrder((shown) => shown.map((r) => (r.value === row.value ? { ...r, ...patch } : r)));
        resolve(await actions.update(row.value, patch).catch((error: unknown) => ({ error: errorMessage(error) })));
      }),
    );

  const sortable = useSortable({
    items: order,
    keyOf: (row) => row.value,
    labelOf: (row) => row.label,
    locked: (row) => !!row.locked,
    onChange: (next, moved) =>
      startTransition(async () => {
        setOrder(next);
        const after = anchorBefore(next, next.indexOf(moved))?.value ?? null;
        await attempt(t("moveFailed", { label: moved.label }), actions.update(moved.value, { after }));
      }),
  });

  const archive = async (row: OptionRow) => {
    // Undo puts it back where it was: a restore alone goes to the end.
    const after = anchorBefore(order, order.findIndex((r) => r.value === row.value))?.value ?? null;
    const result = await actions.update(row.value, { archived: true });
    if (!result?.error) {
      toast(t("archivedToast", { label: row.label }), {
        tone: "success",
        action: {
          label: t("undo"),
          onClick: () => void attempt(t("restoreFailed", { label: row.label }), actions.update(row.value, { archived: false, after })),
        },
      });
    }
    return result;
  };

  const removal = (row: OptionRow): RowAction => ({
    label: t("remove"),
    tone: "danger",
    hidden: !row.removable || !actions.remove,
    run: () => actions.remove!(row.value),
    confirm: { title: t("removeTitle", { label: row.label }), message: t("removeMessage"), confirmLabel: t("remove") },
  });

  return (
    <div>
      {preview?.(sortable.items)}
      {order.length ? (
        <ol aria-label={label} className="divide-y divide-border/70">
          {sortable.items.map((row) => {
            const movable = editable && !row.locked;
            return (
              <li
                key={row.value}
                {...sortable.item(row.value)}
                className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2 data-dragging:bg-accent-50"
              >
                {movable ? (
                  <IconButton
                    type="button"
                    aria-label={t("drag", { label: row.label })}
                    title={t("dragHint")}
                    className="shrink-0 cursor-grab touch-none text-muted-foreground"
                    {...sortable.grip(row.value)}
                  >
                    <GripVertical aria-hidden className="size-4" />
                  </IconButton>
                ) : (
                  <span aria-hidden className="inline-flex w-(--fx-control-h-sm) shrink-0 justify-center text-muted-foreground">
                    {row.locked ? <LockKeyhole className="size-3.5" /> : null}
                  </span>
                )}
                {tones ? (
                  <TonePicker
                    value={row.tone}
                    label={t("colour", { label: row.label })}
                    text={row.label}
                    disabled={!editable}
                    onChange={(tone) => change(row, { tone })}
                  />
                ) : null}
                <span className="min-w-32 flex-1 text-sm font-medium [overflow-wrap:anywhere] max-sm:min-w-0">
                  {row.keep ? <LockKeyhole aria-hidden className="mr-1.5 inline size-3.5 align-[-2px] text-muted-foreground" /> : null}
                  {editable ? (
                    <InlineEdit value={row.label} label={row.label} action={(next) => change(row, { label: next })} />
                  ) : (
                    row.label
                  )}
                </span>
                {/* A phone: the name keeps its line with the grip, the colour and the ⋯; the
                    value, who uses it and the arrows go on the line under it. */}
                <span aria-hidden className="hidden max-sm:order-1 max-sm:block max-sm:basis-full" />
                <span className="contents max-sm:order-2 max-sm:flex max-sm:min-w-0 max-sm:flex-1 max-sm:flex-wrap max-sm:items-center max-sm:gap-x-2 max-sm:gap-y-1 max-sm:pl-[calc(var(--fx-control-h-sm)+0.5rem)] max-sm:empty:hidden">
                {defaults && row.isDefault ? <Badge tone="outline">{t("default")}</Badge> : null}
                {values && row.value !== row.label ? <code className="min-w-0 font-mono text-xs break-all text-muted-foreground">{row.value}</code> : null}
                <Usage row={row} />
                {rowText ? (
                  <span className={`${rowText.width ?? "w-44"} inline-flex shrink-0 items-center gap-1 text-xs`}>
                    {rowText.prefix ? <span className="text-muted-foreground">{rowText.prefix}</span> : null}
                    <InlineEdit
                      value={row.text ?? ""}
                      label={rowText.label(row.label)}
                      placeholder={rowText.placeholder}
                      action={(next) => rowText.save(row.value, next).then((r) => (r?.error ? { error: r.error } : undefined))}
                    />
                  </span>
                ) : null}
                </span>
                {roleSwitch?.choices ? (
                  // On its own line under the name, so every row reads the same whatever its name's length.
                  <label className="order-last flex basis-full items-center gap-1.5 pl-7 text-xs text-muted-foreground" title={roleSwitch.hint}>
                    {roleSwitch.label}
                    <Select
                      className="h-7 w-auto py-0 text-xs"
                      value={row.role ?? ""}
                      disabled={!editable}
                      aria-label={roleSwitch.rowLabel(row.label)}
                      onChange={(event) => {
                        const role = event.currentTarget.value || null;
                        void change(row, { role }).then((result) => {
                          if (result?.error) toast(roleSwitch.failed(row.label), { tone: "danger", description: result.error });
                        });
                      }}
                    >
                      <option value="">{roleSwitch.choices.none}</option>
                      {roleSwitch.choices.options.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </Select>
                  </label>
                ) : roleSwitch && (!roleSwitch.only || roleSwitch.only.includes(row.value)) ? (
                  <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground max-sm:order-2" title={roleSwitch.hint}>
                    <input
                      type="checkbox"
                      className="size-3.5"
                      checked={row.role === roleSwitch.role}
                      disabled={!editable}
                      aria-label={roleSwitch.rowLabel(row.label)}
                      onChange={(event) => {
                        const role = event.currentTarget.checked ? roleSwitch.role : null;
                        void change(row, { role }).then((result) => {
                          if (result?.error) toast(roleSwitch.failed(row.label), { tone: "danger", description: result.error });
                        });
                      }}
                    />
                    {roleSwitch.label}
                  </label>
                ) : null}
                {rowExtra ? <div className="order-last flex basis-full flex-wrap items-center gap-x-3 gap-y-1 pl-7 text-xs text-muted-foreground">{rowExtra(row.value)}</div> : null}
                {movable ? (
                  <span className="flex shrink-0 max-sm:contents">
                    <span className="flex max-sm:order-2 max-sm:ml-auto">
                    <IconButton
                      type="button"
                      aria-label={t("moveUp", { label: row.label })}
                      disabled={!sortable.canNudge(row.value, -1)}
                      onClick={() => sortable.nudge(row.value, -1)}
                    >
                      <ArrowUp aria-hidden className="size-3.5" />
                    </IconButton>
                    <IconButton
                      type="button"
                      aria-label={t("moveDown", { label: row.label })}
                      disabled={!sortable.canNudge(row.value, 1)}
                      onClick={() => sortable.nudge(row.value, 1)}
                    >
                      <ArrowDown aria-hidden className="size-3.5" />
                    </IconButton>
                    </span>
                    <RowActions
                      label={t("actions", { label: row.label })}
                      actions={[
                        {
                          label: t("archive"),
                          hidden: !!row.keep,
                          // A stage that holds leads is archived by giving them somewhere to go.
                          run: (mode === "stages" || actions.archiveMoving) && row.usage ? () => setMerging({ ...row, archive: true }) : () => archive(row),
                        },
                        { label: t("mergeInto"), hidden: !actions.merge || !landing.some((to) => to.value !== row.value), run: () => setMerging(row) },
                        {
                          label: t(row.isDefault ? "clearDefault" : "makeDefault"),
                          hidden: !defaults,
                          run: () => attempt(t("defaultFailed", { label: row.label }), actions.update(row.value, { isDefault: !row.isDefault })),
                        },
                        removal(row),
                      ]}
                    />
                  </span>
                ) : null}
                {row.locked ? <p className="basis-full text-xs text-muted-foreground max-sm:order-3">{row.locked}</p> : null}
                {row.keep ? <p className="basis-full text-xs text-muted-foreground max-sm:order-3">{t("kept", { reason: row.keep })}</p> : null}
                {row.note ? <p className="basis-full text-xs text-muted-foreground max-sm:order-3">{row.note}</p> : null}
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      )}
      {sortable.announcer}

      {editable && addable ? (
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-start">
          <AddBox mode={mode} prefix={prefix} rows={rows} landing={landing} create={actions.create} />
          <Dialog>
            <DialogTrigger className={buttonClass({ variant: "ghost", className: "shrink-0" })}>{t("paste")}</DialogTrigger>
            <DialogContent closeLabel={pasteBusy ? undefined : t("close")} dismissible={!pasteBusy}>
              <PasteList prefix={prefix} rows={rows} create={actions.create} pending={pasteBusy} start={startPaste} />
            </DialogContent>
          </Dialog>
        </div>
      ) : null}

      {archived.length ? (
        <section className="mt-6">
          <h3 className="text-sm font-semibold">{t("archivedSection")}</h3>
          <ul className="mt-1 divide-y divide-border/70">
            {archived.map((row) => (
              <li key={row.value} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2">
                <Badge tone={row.tone} className="max-w-full min-w-0 text-left whitespace-normal [overflow-wrap:anywhere]">
                  {row.label}
                </Badge>
                {row.value !== row.label ? <code className="min-w-0 font-mono text-xs break-all text-muted-foreground">{row.value}</code> : null}
                <Usage row={row} />
                {editable ? (
                  <RowActions
                    label={t("actions", { label: row.label })}
                    className="ml-auto"
                    actions={[{ label: t("restore"), run: () => actions.update(row.value, { archived: false }) }, removal(row)]}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {mode === "options" && offList.length ? (
        <section className="mt-6">
          <h3 className="text-sm font-semibold">{t("offList")}</h3>
          <p className="mt-1 text-xs text-muted-foreground">{t("offListHint")}</p>
          <ul className="mt-1 divide-y divide-border/70">
            {offList.map((off) => {
              const spelled = off.spellings[0] ?? off.key;
              return (
                <li key={off.key} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2">
                  {/* Record text, of any length and not always with a space in it. */}
                  <span className="min-w-32 flex-1 text-sm [overflow-wrap:anywhere]">{off.spellings.join(" · ")}</span>
                  <code className="min-w-0 font-mono text-xs break-all text-muted-foreground">{off.key}</code>
                  <span className="text-xs text-muted-foreground tabular-nums">{off.usage}</span>
                  {editable ? (
                    <span className="flex shrink-0 gap-1">
                      <AddAsOption label={spelled} value={off.key} create={actions.create} />
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={!landing.length}
                        onClick={() => setMerging({ value: off.key, label: spelled, usage: off.usage })}
                      >
                        {t("mergeInto")}
                      </Button>
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <Dialog open={merging !== null} onOpenChange={(open) => (open ? undefined : setMerging(null))}>
        <DialogContent size="sm" dismissible={!mergeBusy}>
          {merging && (merging.archive && actions.archiveMoving ? actions.archiveMoving : actions.merge) ? (
            <MergeForm
              key={merging.value}
              mode={mode}
              from={merging}
              landing={landing}
              merge={(merging.archive && actions.archiveMoving ? actions.archiveMoving : actions.merge)!}
              done={() => setMerging(null)}
              pending={mergeBusy}
              start={startMerge}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Usage({ row }: { row: OptionRow }) {
  if (!row.usage) return null;
  const className = "text-xs text-muted-foreground tabular-nums";
  return row.href ? (
    <Link href={row.href} className={`${className} hover:text-accent-700`}>
      {row.usage}
    </Link>
  ) : (
    <span className={className}>{row.usage}</span>
  );
}

/**
 * The add box: the value a label will be stored as, shown while it is typed,
 * and a repeat refused here rather than sent. In stages mode it asks where in
 * the band the stage goes, defaulting to its end.
 *
 * The end is sent as "" and read when the form is sent. A select keeps the
 * default it mounted with, and the form's reset after each add goes back to
 * it, so a default naming the last stage would put the next stage before the
 * one just added. React resets the form after a refused add too, so a refusal
 * mounts the select again on the place it asked for (`kept`), while that
 * place is still on offer; an add that goes in returns it to the end.
 */
function AddBox({
  mode,
  prefix,
  rows,
  landing,
  create,
}: {
  mode: "options" | "stages";
  prefix: SlugPrefix;
  rows: readonly OptionRow[];
  landing: readonly OptionRow[];
  create: OptionListActions["create"];
}) {
  const t = useTranslations("configKit");
  const id = useId();
  const [draft, setDraft] = useState("");
  const [kept, setKept] = useState("");
  const [preview] = planAdditions([draft], rows, prefix);
  const position = landing.slice(0, -1).some((row) => row.value === kept) ? kept : "";

  const add = async (_: ActionState, form: FormData): Promise<ActionState> => {
    const [line] = planAdditions([String(form.get("label") ?? "")], rows, prefix);
    if (!line) return {};
    const chosen = String(form.get("after") ?? "");
    if ("existing" in line) {
      setKept(chosen);
      const { archived, label, value } = line.existing;
      return { error: t(archived ? "alreadyArchived" : "already", { label, value }) };
    }
    const after = chosen || (mode === "stages" ? landing.at(-1)?.value : undefined);
    const result = await create({ label: line.label, value: line.value, ...(after ? { after } : {}) });
    setKept(result?.error ? chosen : "");
    return result;
  };

  return (
    <ActionForm action={add} onSuccess={() => setDraft("")} messageAt="end" className="min-w-0 flex-1 space-y-1.5">
      <label htmlFor={id} className="fx-label">
        {mode === "stages" ? t("newStage") : t("newOption")}
      </label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={id}
          name="label"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          maxLength={mode === "stages" ? 40 : 60}
          autoComplete="off"
          aria-describedby={`${id}-value`}
          className="min-w-0 flex-1 basis-48"
        />
        {mode === "stages" ? (
          // A select takes its default only when it mounts, hence the key.
          <Select key={position} name="after" aria-label={t("after")} defaultValue={position} className="w-auto max-w-full">
            {landing.slice(0, -1).map((row) => (
              <option key={row.value} value={row.value}>
                {t("afterRow", { label: row.label })}
              </option>
            ))}
            <option value="">{t("atEnd", { label: landing.at(-1)?.label ?? "" })}</option>
          </Select>
        ) : null}
        <Button type="submit" disabled={!draft.trim()}>
          {t("add")}
        </Button>
      </div>
      <p id={`${id}-value`} className="fx-hint min-h-5">
        {preview && "value" in preview ? (
          <>
            {preview.label} → <code className="font-mono">{preview.value}</code>
          </>
        ) : null}
      </p>
    </ActionForm>
  );
}

/** "Add as option" for a value records hold: one create however often it is pressed, the button busy until it lands. */
function AddAsOption({ label, value, create }: { label: string; value: string; create: OptionListActions["create"] }) {
  const t = useTranslations("configKit");
  const [pending, startTransition] = useTransition();
  return (
    <Button
      type="button"
      size="xs"
      variant="ghost"
      loading={pending}
      onClick={() => startTransition(() => attempt(t("addFailed", { label }), create({ label, value })))}
    >
      {t("addAsOption")}
    </Button>
  );
}

/**
 * Creates `lines` one at a time, in order, and stops at the first refusal:
 * the lines before it are in, and the list they revalidated now skips them.
 * Answers which line was refused and why, or null when every line went in.
 */
export async function addInOrder(
  lines: readonly { label: string; value: string }[],
  create: OptionListActions["create"],
): Promise<{ label: string; error: string } | null> {
  for (const { label, value } of lines) {
    const result = await create({ label, value }).catch((error: unknown) => ({ error: errorMessage(error) }));
    if (result?.error) return { label, error: result.error };
  }
  return null;
}

/** "Paste a list": one per line, each previewed, repeats skipped, then added in order. */
function PasteList({
  prefix,
  rows,
  create,
  pending,
  start,
}: {
  prefix: SlugPrefix;
  rows: readonly OptionRow[];
  create: OptionListActions["create"];
  /** The editor's transition, which keeps the dialog open while the lines go in. */
  pending: boolean;
  start: TransitionStartFunction;
}) {
  const t = useTranslations("configKit");
  const tc = useTranslations("common");
  const close = useDialogClose();
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const plan = planAdditions(text.split("\n"), rows, prefix);
  const adding = plan.filter((line): line is Extract<Addition, { value: string }> => "value" in line);

  const add = () =>
    start(async () => {
      const refused = await addInOrder(adding, create);
      if (refused) return setError(t("pasteStopped", refused));
      close();
      toast(t("pasteAdded", { count: adding.length }), { tone: "success" });
    });

  return (
    <>
      <DialogTitle>{t("paste")}</DialogTitle>
      <DialogDescription>{t("pasteHint")}</DialogDescription>
      <Field label={t("pasteLabel")} error={error} className="mt-4">
        <Textarea rows={8} value={text} onChange={(event) => setText(event.target.value)} />
      </Field>
      {plan.length ? (
        // A pasted line may have no space to break at.
        <ul className="mt-3 max-h-48 space-y-1 overflow-y-auto text-sm [overflow-wrap:anywhere]">
          {plan.map((line, i) => (
            <li key={i} className={"existing" in line ? "text-muted-foreground" : undefined}>
              {"existing" in line ? (
                t("pasteSkip", { label: line.label })
              ) : (
                <>
                  {line.label} → <code className="font-mono text-xs">{line.value}</code>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <DialogFooter>
        <Button type="button" onClick={close} disabled={pending}>
          {tc("cancel")}
        </Button>
        <Button type="button" variant="primary" loading={pending} disabled={!adding.length} onClick={add}>
          {t("pasteAdd", { count: adding.length })}
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * Merge into…, and the archive of a stage that holds leads: where the records
 * go, how many, and that each move is written to the record's own history.
 * A stage's leads go next door unless told otherwise, never back to the
 * start; anything else goes to the first option.
 */
export function MergeForm({
  mode,
  from,
  landing,
  merge,
  done,
  pending,
  start,
}: {
  mode: "options" | "stages";
  from: Merging;
  /** Where records may go: the active options, or the start and the band. */
  landing: readonly OptionRow[];
  merge: NonNullable<OptionListActions["merge"]>;
  done: () => void;
  /** The editor's transition, which keeps the dialog open while the merge runs. */
  pending: boolean;
  start: TransitionStartFunction;
}) {
  const t = useTranslations("configKit");
  const tc = useTranslations("common");
  const targets = landing.filter((to) => to.value !== from.value);
  const nextDoor =
    mode === "stages"
      ? neighbour(landing.slice(1).map((row) => row.value), from.value)
      : from.archive
        ? neighbour(landing.map((row) => row.value), from.value)
        : null;
  const [into, setInto] = useState(nextDoor ?? targets[0]?.value ?? "");
  const [error, setError] = useState<string>();
  const target = targets.find((row) => row.value === into)?.label ?? into;

  return (
    <>
      <DialogTitle>{t(from.archive ? "archiveTitle" : "mergeTitle", { label: from.label })}</DialogTitle>
      <DialogDescription>
        {from.usage
          ? t("mergeMoves", { usage: from.usage, from: from.label, into: target })
          : t("mergeEmpty", { from: from.label, into: target })}
      </DialogDescription>
      <Field label={from.archive && from.usage ? t("archiveInto", { usage: from.usage }) : t("into")} error={error} className="mt-4">
        <Select value={into} onChange={(event) => setInto(event.target.value)}>
          {targets.map((row) => (
            <option key={row.value} value={row.value}>
              {row.label}
            </option>
          ))}
        </Select>
      </Field>
      <DialogFooter>
        <Button type="button" onClick={done} disabled={pending}>
          {tc("cancel")}
        </Button>
        <Button
          type="button"
          variant="primary"
          loading={pending}
          disabled={!into}
          onClick={() =>
            start(async () => {
              const result = await merge(from.value, into).catch((error) => ({ error: errorMessage(error) }));
              if (result?.error) setError(result.error);
              else done();
            })
          }
        >
          {t(from.archive ? "moveAndArchive" : "merge")}
        </Button>
      </DialogFooter>
    </>
  );
}
