"use client";

import Link from "next/link";
import { useState, useTransition, type DragEvent, type ReactNode } from "react";
import { useActionState } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { ArrowLeft, ArrowUpRight, Check, Download, FileUp } from "lucide-react";
import { Badge, Button, cx } from "@/components/ui";
import type { Tone } from "@/common/tones";
import { Select } from "@brand/react/controls";
import { HeadBand } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";

/**
 * Every CSV importer in Fennec, drawn once.
 *
 * There were six: contacts, companies and the product catalogue each carried a
 * ~230-line copy of the four-step wizard (upload → map → review → commit), and
 * leads, partners and partnership leads each carried the one-step drop zone.
 * The copies had already drifted — the catalogue's said "Map the columns" in
 * hard-coded English while the other two said "1 · Map columns" through
 * next-intl — so the entity files now keep only what is genuinely theirs: the
 * server actions, the preview columns, the "already known" badge, the guide
 * beside the drop zone and the counts on the result. The shared words live
 * under `csvImport`.
 *
 * (FNC-244) each step is its own card under a rail that says
 * where you are: Upload, Map columns, Review, Result for the wizards, Upload
 * and Result for the one-step importers, which map by heading and commit on
 * upload exactly as before.
 */

interface CsvPreviewRow {
  index: number;
  problem?: string | null;
}

interface CsvPreview<F extends string, R extends CsvPreviewRow> {
  headers: string[];
  mapping: F[];
  totalRows: number;
  preview: R[];
  csvText: string;
  error?: string;
}

/** A line of the guide beside the drop zone: what the file needs, how a row matches. */
interface CsvGuideLine {
  label: string;
  text: ReactNode;
}

/** One number on the result: what the import did with the file's rows. */
interface CsvCount {
  label: string;
  value: number;
  /** A count that wants a second look (rows skipped) reads in the warning colour. */
  tone?: Extract<Tone, "warning">;
  /** Rows already counted by another tile (the duplicates whose blanks were filled): left out of the file's total. */
  within?: boolean;
}

/** How many rows the file had: every tile's rows once, a tile `within` another not again. */
export function rowsInFile(counts: readonly CsvCount[]): number {
  return counts.reduce((sum, c) => sum + (c.within ? 0 : c.value), 0);
}

/**
 * An import page: the way back to its list, the title and one line under it,
 * then the steps. Not the catalogue's, which sits inside Settings.
 */
export function CsvImportPage({
  backHref,
  backLabel,
  title,
  description,
  children,
}: {
  backHref: string;
  backLabel: string;
  title: string;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto w-full max-w-[1360px] space-y-5">
      <HeadBand composition="workspace">
        <PageHeader
          back={{ href: backHref, label: backLabel }}
          title={title}
          description={description}
        />
      </HeadBand>
      {children}
    </div>
  );
}

/**
 * A step card's head, drawn like the record pages' `CardHead`. Not imported
 * from there: that module brings the call button and its server actions,
 * which an importer has no use for.
 */
function CardHead({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-5 py-3.5">
      <h2 className="text-base font-semibold">{title}</h2>
      {children ? <div className="flex flex-wrap items-center gap-2">{children}</div> : null}
    </div>
  );
}

/** Where the import is: numbered steps, the done ones ticked. On a phone only the current step is named. */
function ImportSteps({ steps, current }: { steps: string[]; current: number }) {
  const t = useTranslations("csvImport");
  return (
    <ol aria-label={t("stepsLabel")} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      {steps.map((label, i) => {
        const done = i < current;
        const here = i === current;
        return (
          <li key={label} aria-current={here ? "step" : undefined} className="flex items-center gap-2">
            {i > 0 ? (
              <span aria-hidden className={cx("h-px w-5 sm:w-10", done || here ? "bg-[var(--fx-accent)]" : "bg-border")} />
            ) : null}
            <span
              className={cx(
                "flex size-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold tabular-nums",
                done && "border-transparent bg-[var(--fx-accent-soft)] text-[var(--fx-accent-ink)]",
                here && "border-[var(--fx-accent)] bg-[var(--fx-accent-soft)] text-[var(--fx-accent-ink)]",
                !done && !here && "border-border text-muted-foreground",
              )}
            >
              {done ? <Check size={13} aria-hidden /> : i + 1}
            </span>
            <span className={cx(here ? "font-semibold text-foreground" : "text-muted-foreground", !here && "max-sm:sr-only")}>
              {label}
              {done ? <span className="sr-only"> ({t("stepDone")})</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

const isCsv = (file: File) => /\.csv$/i.test(file.name) || file.type === "text/csv";

/** The first step of every importer: a file target that takes a click or a drop, and the guide beside it. Submits on choose. */
function UploadStep({
  action,
  pending,
  commits = false,
  error,
  hint,
  exampleHref,
  exampleNote,
  guide = [],
  options,
}: {
  action: (formData: FormData) => void;
  pending: boolean;
  /** One-step importers commit on upload, so their pending line says "Importing…". */
  commits?: boolean;
  error?: string | null;
  hint?: ReactNode;
  exampleHref: string;
  exampleNote?: string;
  guide?: CsvGuideLine[];
  options?: ReactNode;
}) {
  const t = useTranslations("csvImport");
  const [over, setOver] = useState(false);
  const [dropError, setDropError] = useState<string | null>(null);

  // A dropped file goes through the same input and the same submit as a chosen one.
  const drop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setOver(false);
    const file = e.dataTransfer.files[0];
    const input = e.currentTarget.querySelector<HTMLInputElement>('input[type="file"]');
    if (!file || !input || pending) return;
    // The picker only offers CSV files; a drop can be anything, and a one-step
    // importer would commit whatever it was handed.
    if (!isCsv(file)) {
      setDropError(t("notCsv"));
      return;
    }
    setDropError(null);
    input.files = e.dataTransfer.files;
    input.form?.requestSubmit();
  };

  const shown = dropError ?? error;
  const lines: CsvGuideLine[] = [
    ...guide,
    ...(commits ? [{ label: t("guide.when"), text: t("guide.commitsOnUpload") }] : []),
    { label: t("guide.limits"), text: t("guide.limitsText") },
  ];

  return (
    <section className="fx-card overflow-hidden">
      <CardHead title={t("uploadTitle")} />
      <div className="grid gap-6 p-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <form action={action}>
          {options}
          <label
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={drop}
            aria-busy={pending || undefined}
            className={cx(
              "flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-12 text-center fx-press sm:py-16",
              over
                ? "border-[var(--fx-accent)] bg-[var(--fx-accent-soft)]"
                : "border-border hover:border-[var(--fx-accent)] hover:bg-[var(--fx-hover,var(--fx-accent-soft))]",
            )}
          >
            <input
              type="file"
              name="file"
              accept=".csv,text/csv"
              required
              className="sr-only"
              onChange={(e) => {
                setDropError(null);
                e.currentTarget.form?.requestSubmit();
              }}
            />
            <span className="mb-3 flex size-11 items-center justify-center rounded-full bg-[var(--fx-accent-soft)] text-[var(--fx-accent-ink)]">
              <FileUp size={20} aria-hidden />
            </span>
            <span className="block text-sm font-semibold text-foreground">
              {pending ? t(commits ? "importing" : "parsing") : t("chooseFile")}
            </span>
            {pending ? null : <span className="mt-1 block text-xs text-muted-foreground">{t("dropHint")}</span>}
            <span className="mt-3 block max-w-md text-xs text-muted-foreground">{hint ?? t("fileHint")}</span>
          </label>
          {shown ? (
            <p
              className="mt-3 rounded-xl border border-border border-l-2 border-l-[var(--fx-danger)] bg-[var(--fx-surface)] px-4 py-3 text-sm"
              role="alert"
            >
              {shown}
            </p>
          ) : null}
        </form>

        <aside aria-labelledby="csv-guide" className="min-w-0">
          <h3 id="csv-guide" className="text-sm font-semibold">
            {t("guide.title")}
          </h3>
          <dl className="mt-2 divide-y divide-border/60">
            {lines.map((line) => (
              <div key={line.label} className="py-2.5">
                <dt className="text-xs text-muted-foreground">{line.label}</dt>
                <dd className="mt-0.5 text-[13px] leading-5">{line.text}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
            <a href={exampleHref} download className="inline-flex items-center gap-1 font-medium text-accent-700 hover:text-accent-800">
              <Download size={14} aria-hidden />
              {t("downloadExample")}
            </a>
            {exampleNote ? <span>{exampleNote}</span> : null}
          </p>
        </aside>
      </div>
    </section>
  );
}

/** One number on a step: a label, the figure, and a line under it. */
interface Tile {
  label: string;
  value: number;
  hint?: string;
  tone?: "warning";
}

const SM_COLS: Record<number, string> = { 2: "sm:grid-cols-2", 3: "sm:grid-cols-3", 4: "sm:grid-cols-4" };

/**
 * The step's numbers as a strip under the accent rule, two across on a phone.
 * Every tile draws its right and bottom rule and the strip is pulled a pixel
 * past the wrapper, which clips the outer ones (Overview's Outreach strip).
 */
function CountTiles({ tiles }: { tiles: Tile[] }) {
  return (
    <div className="overflow-hidden border-b border-border border-t-2 border-t-[var(--fx-accent)]">
      <dl className={cx("-mr-px -mb-px grid grid-cols-2", SM_COLS[tiles.length])}>
        {tiles.map((tile) => (
          <div key={tile.label} className="min-w-0 border-r border-b border-border p-4">
            <dt className="text-xs text-muted-foreground">{tile.label}</dt>
            <dd className={cx("mt-2 text-2xl font-semibold tracking-tight tabular-nums", tile.tone === "warning" && tile.value > 0 && "text-[var(--fx-warn)]")}>
              {tile.value.toLocaleString("en-GB")}
            </dd>
            {tile.hint ? <p className="mt-1 text-xs text-muted-foreground">{tile.hint}</p> : null}
          </div>
        ))}
      </dl>
    </div>
  );
}

/** The card an import finishes on: what happened to the rows, anything the entity adds, and the links on. */
export function CsvImportDone({
  summary,
  counts,
  links,
  children,
}: {
  summary?: ReactNode;
  counts: CsvCount[];
  links: { href: string; label: string }[];
  children?: ReactNode;
}) {
  const t = useTranslations("csvImport");
  const rows = rowsInFile(counts);
  return (
    <section className="fx-card overflow-hidden" aria-labelledby="csv-done">
      <div className="flex items-center gap-3 border-b border-border px-5 py-3.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-success-100 text-success-700">
          <Check size={16} aria-hidden />
        </span>
        <div className="min-w-0">
          <h2 id="csv-done" className="text-base font-semibold">
            {t("complete")}
          </h2>
          {summary ? <p className="text-xs text-muted-foreground">{summary}</p> : null}
        </div>
      </div>
      <CountTiles
        tiles={counts.map((c) => ({
          ...c,
          hint: rows > 0 ? t("ofFile", { pct: Math.round((c.value / rows) * 100) }) : undefined,
        }))}
      />
      {children ? <div className="border-b border-border px-5 py-4">{children}</div> : null}
      <div className="flex flex-wrap gap-x-5 gap-y-2 px-5 py-3.5">
        {links.map((link) => (
          <Link key={link.href} href={link.href} className="inline-flex items-center gap-1 text-sm font-medium text-accent-700 hover:text-accent-800">
            {link.label}
            <ArrowUpRight size={14} aria-hidden />
          </Link>
        ))}
      </div>
    </section>
  );
}

/**
 * The one-step importers (leads, partners, partnership leads): the file maps by
 * its headings and commits as it is chosen, then the result. Two steps, said
 * as two, rather than a wizard rail with two of its steps missing.
 */
export function CsvOneStepImport<S extends { error?: string; created?: number }>({
  action,
  hint,
  guide,
  exampleHref,
  exampleNote,
  options,
  done,
}: {
  action: (state: S, formData: FormData) => Promise<S>;
  /** Choices posted with the file, set before it is chosen (the leads import's "When someone is already here"). */
  options?: ReactNode;
  hint?: ReactNode;
  guide?: CsvGuideLine[];
  exampleHref: string;
  exampleNote?: string;
  /** The result card, once the action reports what it created. */
  done: (state: S & { created: number }) => ReactNode;
}) {
  const t = useTranslations("csvImport");
  const [state, formAction, pending] = useActionState<S, FormData>(action, {} as Awaited<S>);
  const finished = state.created !== undefined;
  return (
    <div className="space-y-4">
      <ImportSteps steps={[t("steps.uploadAndImport"), t("steps.result")]} current={finished ? 1 : 0} />
      {finished ? (
        done(state as S & { created: number })
      ) : (
        <UploadStep
          action={formAction}
          pending={pending}
          commits
          error={state.error}
          hint={hint}
          exampleHref={exampleHref}
          exampleNote={exampleNote}
          guide={guide}
          options={options}
        />
      )}
    </div>
  );
}

interface CsvColumn<R> {
  header: string;
  cell: (row: R) => ReactNode;
  /** The row's name column: drawn in the foreground colour. */
  primary?: boolean;
}

/**
 * Upload → map columns → review → commit. A refused commit ("Too many rows…",
 * "choose a price list") keeps the review on screen with the reason, so the
 * user can go back to the columns or fix the file and retry rather than losing
 * the work to an error boundary.
 */
export function CsvImportWizard<F extends string, R extends CsvPreviewRow, Res extends object>({
  fieldLabels,
  previewAction,
  remapAction,
  commitAction,
  exampleHref,
  guide,
  columns,
  knownLabel,
  knownTitle,
  knownSkipped = false,
  mappingExtra,
  done,
}: {
  fieldLabels: Record<F, string>;
  previewAction: (formData: FormData) => Promise<CsvPreview<F, R>>;
  remapAction: (csvText: string, mapping: F[]) => Promise<CsvPreview<F, R>>;
  commitAction: (csvText: string, mapping: F[]) => Promise<Res | { error: string }>;
  exampleHref: string;
  guide?: CsvGuideLine[];
  columns: CsvColumn<R>[];
  /** The status badge for a row that matches an existing record; null when it is new. */
  knownLabel: (row: R) => string | null;
  /** The review's count of those rows ("Will merge", "Already in your CRM"). */
  knownTitle: string;
  /**
   * A row that matches a record already held is skipped rather than merged
   * (contacts refuse a duplicate person): its badge warns and it is listed
   * with the rows that will be skipped.
   */
  knownSkipped?: boolean;
  mappingExtra?: (preview: CsvPreview<F, R>) => ReactNode;
  done: (result: Res) => ReactNode;
}) {
  const t = useTranslations("csvImport");
  const [pending, startTransition] = useTransition();
  const [preview, setPreview] = useState<CsvPreview<F, R> | null>(null);
  const [step, setStep] = useState<"map" | "review">("map");
  const [result, setResult] = useState<Res | null>(null);
  const [error, setError] = useState<string | null>(null);

  const upload = (formData: FormData) => {
    setError(null);
    startTransition(async () => {
      const res = await previewAction(formData);
      if (res.error) setError(res.error);
      else {
        setPreview(res);
        setStep("map");
      }
    });
  };

  const remap = (index: number, field: F) => {
    if (!preview) return;
    const mapping = [...preview.mapping];
    mapping[index] = field;
    startTransition(async () => {
      setPreview(await remapAction(preview.csvText, mapping));
    });
  };

  const commit = () => {
    if (!preview) return;
    setError(null);
    startTransition(async () => {
      const res = await commitAction(preview.csvText, preview.mapping);
      if ("error" in res) setError(res.error);
      else {
        setResult(res);
        setPreview(null);
      }
    });
  };

  const startOver = () => {
    setPreview(null);
    setError(null);
    setStep("map");
  };

  const steps = [t("steps.upload"), t("steps.map"), t("steps.review"), t("steps.result")];
  const current = result ? 3 : !preview ? 0 : step === "map" ? 1 : 2;
  const rail = <ImportSteps steps={steps} current={current} />;

  if (result) {
    return (
      <div className="space-y-4">
        {rail}
        {done(result)}
      </div>
    );
  }

  if (!preview) {
    return (
      <div className="space-y-4">
        {rail}
        <UploadStep action={upload} pending={pending} error={error} exampleHref={exampleHref} guide={guide} />
      </div>
    );
  }

  const importable = preview.preview.filter((r) => !r.problem);
  const known = importable.filter((r) => knownLabel(r) !== null);
  const problems = preview.preview.filter((r) => r.problem);
  const skipping = knownSkipped ? preview.preview.filter((r) => r.problem || knownLabel(r) !== null) : problems;
  const mapped = preview.mapping.filter((f) => f !== "skip").length;
  const partial = preview.totalRows > preview.preview.length;
  const rowName = (row: R) => {
    const primary = columns.find((c) => c.primary) ?? columns[0];
    return primary ? primary.cell(row) : null;
  };

  const footer = (back: ReactNode, next: ReactNode) => (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3.5">
      {back}
      <div className="flex items-center gap-3">
        {pending ? <span className="text-xs text-muted-foreground">{t("updating")}</span> : null}
        {next}
      </div>
    </div>
  );

  if (step === "map") {
    return (
      <div className="space-y-4">
        {rail}
        <section className="fx-card overflow-hidden" aria-labelledby="csv-map">
          <CardHead title={<span id="csv-map">{t("mapColumns")}</span>}>
            <span className="text-xs text-muted-foreground">
              {t("mappedCount", { mapped, total: preview.headers.length, rows: preview.totalRows })}
            </span>
          </CardHead>
          <p className="px-5 pt-3 text-xs text-muted-foreground">{t("mapHint")}</p>
          <div className="p-5 pt-3">
            <div className="fx-table-wrap">
              <table className="fx-table">
                <thead>
                  <tr>
                    <th className="w-10 text-right">#</th>
                    <th>{t("columnInFile")}</th>
                    <th>{t("importsAs")}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.headers.map((header, i) => {
                    const ignored = preview.mapping[i] === "skip";
                    return (
                      <tr key={`${header}-${i}`}>
                        <td className="text-right text-xs text-muted-foreground tabular-nums">{i + 1}</td>
                        <td className={cx("font-medium", ignored ? "text-muted-foreground" : "text-foreground")}>
                          <span className="block max-w-[28ch] truncate" title={header}>
                            {header || <span className="italic">{t("untitled")}</span>}
                          </span>
                        </td>
                        <td className="w-1/2">
                          <Select
                            value={preview.mapping[i]}
                            onChange={(e) => remap(i, e.target.value as F)}
                            aria-label={t("importsAsFor", { header: header || String(i + 1) })}
                            className={cx(
                              // The suite's select (chevron, focus ring, the solid
                              // list); an ignored column reads quieter than a mapped one.
                              "fx-input-sm w-full max-w-72 font-medium",
                              ignored ? "text-muted-foreground" : "border-accent-300 text-foreground",
                            )}
                          >
                            {(Object.keys(fieldLabels) as F[]).map((f) => (
                              <option key={f} value={f}>
                                {fieldLabels[f]}
                              </option>
                            ))}
                          </Select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {mappingExtra?.(preview)}
          </div>
          {footer(
            <Button variant="ghost" size="sm" type="button" onClick={startOver}>
              {t("startOver")}
            </Button>,
            <Button variant="primary" type="button" onClick={() => setStep("review")} disabled={pending}>
              {t("continue")}
            </Button>,
          )}
        </section>
      </div>
    );
  }

  const tiles: Tile[] = [
    { label: t("count.new"), value: importable.length - known.length },
    { label: knownTitle, value: known.length, tone: knownSkipped ? "warning" : undefined },
    { label: t("count.cannot"), value: problems.length, tone: "warning" },
    { label: t("count.rows"), value: preview.totalRows, hint: partial ? t("previewNote", { shown: preview.preview.length }) : undefined },
  ];

  return (
    <div className="space-y-4">
      {rail}
      <section className="fx-card overflow-hidden" aria-labelledby="csv-review">
        <CardHead title={<span id="csv-review">{t("review")}</span>}>
          <button
            type="button"
            onClick={() => setStep("map")}
            className="text-xs font-medium text-accent-700 hover:text-accent-800"
          >
            {t("editColumns")}
          </button>
        </CardHead>
        <CountTiles tiles={tiles} />

        {skipping.length > 0 ? (
          <div className="px-5 pt-4">
            <div className="rounded-xl border border-border border-l-2 border-l-[var(--fx-warn)] bg-[var(--fx-surface)] px-4 py-3">
              <p className="text-sm font-medium">{t("willSkip", { count: skipping.length })}</p>
              <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-xs">
                {skipping.map((row) => (
                  <li key={row.index} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-muted-foreground tabular-nums">{t("row", { n: row.index + 1 })}</span>
                    <span className="font-medium">{row.problem ?? knownLabel(row)}</span>
                    {row.problem ? <span className="min-w-0 truncate text-muted-foreground">{rowName(row)}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}

        <div className="p-5">
          {/* The suite's data table: its head is sticky and solid on the tinted
              surface, which is what a preview that scrolls inside 320px needs:
              the old half-transparent head let the rows show through it. One
              height whatever the file holds, so a short file does not shrink
              the card (Dorian). */}
          <div className="fx-table-wrap h-80">
            <table className="fx-table">
              <thead>
                <tr>
                  <th className="w-10 text-right">{t("rowHead")}</th>
                  {[...columns.map((c) => c.header), t("status")].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.preview.map((row) => {
                  const knownAs = row.problem ? null : knownLabel(row);
                  return (
                    <tr key={row.index} className={cx(row.problem && "opacity-60")}>
                      <td className="text-right text-muted-foreground tabular-nums">{row.index + 1}</td>
                      {columns.map((c) => (
                        <td key={c.header} className={c.primary ? "font-medium text-foreground" : "text-muted-foreground"}>
                          {c.cell(row)}
                        </td>
                      ))}
                      <td className="col-fit">
                        {row.problem ? (
                          <Badge tone="serious">{row.problem}</Badge>
                        ) : knownAs ? (
                          <Badge tone={knownSkipped ? "warning" : "accent"}>{knownAs}</Badge>
                        ) : (
                          <Badge tone="good">{t("statusNew")}</Badge>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {error ? (
            <p
              className="mt-4 rounded-xl border border-border border-l-2 border-l-[var(--fx-danger)] bg-[var(--fx-surface)] px-4 py-3 text-sm"
              role="alert"
            >
              {error}
            </p>
          ) : null}
        </div>

        {footer(
          <Button variant="ghost" size="sm" type="button" onClick={() => setStep("map")}>
            <ArrowLeft size={14} aria-hidden />
            {t("backToColumns")}
          </Button>,
          <Button variant="primary" type="button" onClick={commit} disabled={pending || importable.length === 0}>
            {pending ? t("importing") : t("import", { count: preview.totalRows })}
          </Button>,
        )}
      </section>
    </div>
  );
}
