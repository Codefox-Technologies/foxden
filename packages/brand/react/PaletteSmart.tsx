"use client";

import { Fragment, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "./controls";
import { useLocale } from "./locale";
import type { PaletteMessages } from "./messages/palette";
import type { PaletteCommand, PalettePanel, PaletteSource } from "./CommandPalette";
import type { SuiteLink } from "../../shared/src/apps/registry";
import { suiteHead } from "./AppSwitcher";
import {
  isWriteEffect,
  queryEverything,
  runAction,
  warmPalette,
  type PaletteAction,
  type PaletteError,
  type PaletteResult,
  type RunOutcome,
  type SearchGroup,
  type SearchRow,
} from "./palette-codefox";
import { JSON_FIELD, buildArguments, formFor, type ActionForm, type FormField, type FormProblem } from "./palette-form";
import { errorText, linkify } from "./palette-text";
import type { AskAgent } from "./palette-ask";

/**
 * The smart half of ⌘K (Admin's `POST /api/palette`, `palette-codefox.ts`): records from every app, and every
 * app's actions as a form. `SuiteKeys` builds `smartPalette(adminOrigin)` once an Admin origin is known and hands
 * the sources to `CommandPalette`; this file owns what they draw. Ask Codefox is not Admin's: it is Codefox's own
 * Culpeo agent (`PaletteAsk.tsx`).
 * Nothing here throws into the palette: a failure is one quiet row.
 */

type RunTool = (args: Record<string, unknown>, confirmed: boolean, signal: AbortSignal) => Promise<PaletteResult<RunOutcome>>;

/** The sentence for a failure, per kind. `aborted` has none. */
export function noticeText(m: PaletteMessages, error: PaletteError): string {
  switch (error.kind) {
    case "signed_out":
      return m.signInRow;
    case "no_app_access":
      return m.noticeNoAccess;
    case "rate_limited":
      return m.noticeRateLimited;
    case "unavailable":
      return m.noticeUnavailable;
    default:
      return m.noticeNetwork;
  }
}

/** Plain text with live links: `[text](url)` and bare URLs, http(s) only; everything else stays text (React escapes it). */
function RichText({ text }: { text: string }) {
  return (
    <>
      {linkify(text).map((token, i) =>
        token.type === "link" ? (
          <a key={i} href={token.href} target="_blank" rel="noopener noreferrer">
            {token.text}
          </a>
        ) : (
          <Fragment key={i}>{token.text}</Fragment>
        ),
      )}
    </>
  );
}

function effectChip(m: PaletteMessages, effect: string): ReactNode {
  if (!isWriteEffect(effect)) return null;
  const destructive = /destructive/i.test(effect);
  return <span className={`fx-chip fx-chip-sm ${destructive ? "fx-chip-danger" : "fx-chip-warn"}`}>{destructive ? m.effectDestructive : m.effectWrite}</span>;
}

const leave = (href: string) => () => window.location.assign(href);

function problemRows(m: PaletteMessages, error: PaletteError, term: string): PaletteCommand[] {
  if (error.kind === "aborted") return [];
  if (error.kind === "signed_out" && error.signIn) {
    return [{ id: "codefox:signin", group: m.inEveryApp, elsewhere: true, label: m.signInRow, hint: m.signInHint, search: [term], href: error.signIn, run: leave(error.signIn) }];
  }
  return [{ id: `codefox:notice:${error.kind}`, group: m.inEveryApp, elsewhere: true, label: noticeText(m, error), search: [term], inert: true }];
}

/** How long a finished answer is reused for the same words (backspacing, retyping): instant, and no request. */
const ANSWER_TTL_MS = 60_000;
const ANSWERS_KEPT = 40;
/** At most one warm-up a minute, however often the palette opens. */
const WARM_EVERY_MS = 60_000;

export type SmartOptions = {
  /** The app this palette is drawn in: its rows open in place and wear no head. */
  current?: string | null;
  /** The suite links, for the letter mark of an app with no head. */
  links?: readonly SuiteLink[];
  /** The product's own router, for a row in the current app. */
  navigate?: (href: string) => void;
};

/** The palette's one remote source and the warm-up, for one Admin origin ("" is the page's own origin). */
export function smartPalette(
  adminOrigin: string,
  m: PaletteMessages,
  { current = null, links = [], navigate }: SmartOptions = {},
): { sources: PaletteSource[]; warm: (onAsk?: (agent: AskAgent | null) => void) => void } {
  const outside = (app: string) => !!app && app !== current;
  const head = (app: string) => (outside(app) ? suiteHead(app, links.find((link) => link.id === app)) : undefined);
  // A record in this app opens through its router, with no page load; anything else is another origin.
  const open = (href: string) => () => {
    const url = new URL(href, window.location.href);
    if (navigate && url.origin === window.location.origin) navigate(`${url.pathname}${url.search}${url.hash}`);
    else window.location.assign(href);
  };

  // This app's records are a section of their own, listed before every other app's (`palette-rank.ts`).
  const recordRow = (group: SearchGroup, row: SearchRow, term: string): PaletteCommand => ({
    id: `search:${group.app}:${row.href}`,
    group: outside(group.app) || !current ? m.inEveryApp : m.inThisApp,
    elsewhere: outside(group.app),
    label: row.label,
    hint: outside(group.app) ? (row.hint ? `${group.appName} · ${row.hint}` : group.appName) : row.hint,
    // The server matched it; the palette's own fuzzy filter must not drop it.
    search: [term],
    leading: head(group.app),
    href: row.href,
    run: open(row.href),
  });
  const actionRow = (action: PaletteAction, term: string): PaletteCommand => ({
    id: `action:${action.tool}`,
    group: m.actionsGroup,
    label: action.title,
    hint: outside(action.app) ? action.appName : undefined,
    search: [term],
    elsewhere: outside(action.app),
    leading: head(action.app),
    trailing: effectChip(m, action.effect),
    panel: () => actionPanel(adminOrigin, action),
  });

  const answers = new Map<string, { at: number; rows: PaletteCommand[] }>();
  const everything: PaletteSource = async (term, signal, emit) => {
    if (term.length < 2) return [];
    const kept = answers.get(term);
    if (kept && Date.now() - kept.at < ANSWER_TTL_MS) return kept.rows;
    let records: PaletteCommand[] = [];
    let actions: PaletteCommand[] = [];
    const answer = await queryEverything(
      adminOrigin,
      term,
      (event) => {
        if (event.type === "actions") actions = event.actions.map((action) => actionRow(action, term));
        else if (event.type === "app") {
          const rows = event.group.rows.map((row) => recordRow(event.group, row, term));
          // Whichever app answers first, this app's records stay at the head of the list.
          records = event.group.app === current ? [...rows, ...records] : [...records, ...rows];
        }
        else return;
        emit?.([...records, ...actions]);
      },
      signal,
    );
    if (signal.aborted) return [];
    if (!answer.ok) return [...records, ...actions, ...problemRows(m, answer.error, term)];
    const rows = [...records, ...actions];
    if (answer.data.failed.length) {
      rows.push({ id: "codefox:failed", group: m.inEveryApp, elsewhere: true, label: m.noticeFailedApps(answer.data.failed.join(", ")), search: [term], inert: true });
    } else {
      // Only a whole answer is kept: an app that failed is asked again next time.
      if (answers.size >= ANSWERS_KEPT) answers.delete(answers.keys().next().value!);
      answers.set(term, { at: Date.now(), rows });
    }
    return rows;
  };

  let warmedAt = 0;
  // Ask Codefox's agent, as Admin's last warm answer named it: null (no Ask row) until it says otherwise.
  let ask: AskAgent | null = null;
  const warm = (onAsk?: (agent: AskAgent | null) => void) => {
    if (Date.now() - warmedAt < WARM_EVERY_MS) {
      onAsk?.(ask);
      return;
    }
    warmedAt = Date.now();
    void warmPalette(adminOrigin).then((agent) => {
      ask = agent;
      onAsk?.(agent);
    });
  };

  return { sources: [everything], warm };
}

function actionPanel(adminOrigin: string, action: PaletteAction): PalettePanel {
  const run: RunTool = (args, confirmed, signal) => runAction(adminOrigin, action.tool, args, confirmed, signal);
  return { id: `action:${action.tool}`, title: action.title, commands: [], body: () => <ActionPanelBody action={action} run={run} /> };
}

type Phase =
  | { name: "idle" }
  | { name: "running" }
  | { name: "confirm"; args: Record<string, unknown>; effect: string }
  | { name: "done"; text: string; isError: boolean }
  | { name: "failed"; message: string };

/** An action's form (from its inputSchema), its confirm step for a write, and the result text. */
function ActionPanelBody({ action, run }: { action: PaletteAction; run: RunTool }) {
  const m = useLocale().messages.palette;
  const base = useId();
  const form: ActionForm = formFor(action.inputSchema);
  const [values, setValues] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<FormProblem | null>(null);
  const [phase, setPhase] = useState<Phase>({ name: "idle" });
  const root = useRef<HTMLDivElement>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    root.current?.querySelector<HTMLElement>("input, select, textarea, button")?.focus();
  }, []);

  const set = (name: string, value: string) => setValues((previous) => ({ ...previous, [name]: value }));

  async function execute(args: Record<string, unknown>, confirmed: boolean) {
    controller.current?.abort();
    const mine = (controller.current = new AbortController());
    setPhase({ name: "running" });
    const outcome = await run(args, confirmed, mine.signal);
    if (mine.signal.aborted) return;
    if (!outcome.ok) setPhase({ name: "failed", message: outcome.error.kind === "signed_out" ? m.signInRow : noticeText(m, outcome.error) });
    else if (outcome.data.kind === "needsConfirm") setPhase({ name: "confirm", args, effect: outcome.data.effect });
    else setPhase({ name: "done", text: outcome.data.text, isError: outcome.data.isError });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (phase.name === "running") return;
    const built = buildArguments(form, values);
    if (!built.ok) {
      setProblem(built.problem);
      return;
    }
    setProblem(null);
    void execute(built.arguments, false);
  }

  const message = (field: string, label: string): string | undefined => {
    if (problem?.field !== field) return undefined;
    return { required: m.formRequired(label), number: m.formNumber(label), integer: m.formInteger(label), json: m.formJson }[problem.reason];
  };

  const control = (field: FormField) => {
    const id = `${base}-${field.name}`;
    const error = message(field.name, field.label);
    const common = { id, "aria-invalid": error ? true : undefined, "aria-required": field.required || undefined, "aria-describedby": error ? `${id}-error` : undefined };
    const value = values[field.name] ?? "";
    const options =
      field.kind === "boolean"
        ? [["true", m.formYes], ["false", m.formNo]]
        : field.kind === "enum"
          ? (field.options ?? []).map((option) => [String(option), String(option)])
          : null;
    return (
      <div className="fx-field" key={field.name}>
        <label className="fx-label" htmlFor={id}>
          {field.label}
          {field.required && <span aria-hidden="true"> *</span>}
        </label>
        {options ? (
          <select {...common} className="fx-select" value={value} onChange={(event) => set(field.name, event.target.value)}>
            <option value="">{m.formNotSet}</option>
            {options.map(([option, label]) => (
              <option key={option} value={option}>
                {label}
              </option>
            ))}
          </select>
        ) : (
          <input
            {...common}
            className="fx-input"
            type="text"
            inputMode={field.kind === "integer" ? "numeric" : field.kind === "number" ? "decimal" : undefined}
            autoComplete="off"
            value={value}
            onChange={(event) => set(field.name, event.target.value)}
          />
        )}
        {field.kind === "list" && <p className="fx-hint">{m.formListHint}</p>}
        {error && (
          <p id={`${id}-error`} role="alert" className="fx-error">
            {error}
          </p>
        )}
      </div>
    );
  };

  const jsonError = message(JSON_FIELD, m.formJsonLabel);
  const busy = phase.name === "running";
  const destructive = phase.name === "confirm" && /destructive/i.test(phase.effect);
  return (
    <div className="fx-palette-body" ref={root}>
      <header className="fx-palette-action-head">
        <p className="fx-palette-action-title">
          {action.appName}: {action.title}
        </p>
      </header>
      <form className="fx-palette-form" onSubmit={submit} noValidate>
        {form.mode === "json" ? (
          <div className="fx-field">
            <label className="fx-label" htmlFor={`${base}-json`}>
              {m.formJsonLabel}
            </label>
            <textarea
              id={`${base}-json`}
              className="fx-textarea"
              rows={5}
              spellCheck={false}
              value={values[JSON_FIELD] ?? ""}
              aria-invalid={jsonError ? true : undefined}
              aria-describedby={`${base}-json-hint`}
              onChange={(event) => set(JSON_FIELD, event.target.value)}
            />
            <p id={`${base}-json-hint`} className="fx-hint">
              {m.formJsonHint}
            </p>
            {jsonError && (
              <p role="alert" className="fx-error">
                {jsonError}
              </p>
            )}
          </div>
        ) : form.fields.length ? (
          form.fields.map(control)
        ) : (
          <p className="fx-hint">{m.formNoInput}</p>
        )}
        {phase.name !== "confirm" && (
          <div className="fx-palette-form-actions">
            <Button type="submit" variant="primary" size="sm" loading={busy} loadingLabel={m.formRunning}>
              {m.formRun}
            </Button>
          </div>
        )}
      </form>
      <div className="fx-palette-result" aria-live="polite" aria-busy={busy || undefined}>
        {phase.name === "confirm" && (
          <div className="fx-palette-pending" role="group" aria-label={m.formConfirmTitle}>
            <p className="fx-palette-pending-title">{m.formConfirmTitle}</p>
            <div className="fx-palette-form-actions">
              <Button type="button" variant={destructive ? "danger" : "primary"} size="sm" onClick={() => void execute(phase.args, true)}>
                {m.formConfirm}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setPhase({ name: "idle" })}>
                {m.formCancel}
              </Button>
            </div>
          </div>
        )}
        {phase.name === "failed" && <p className="fx-palette-notice">{phase.message}</p>}
        {phase.name === "done" && (
          <>
            <p className="fx-palette-result-label">{phase.isError ? m.formToolError : m.formResult}</p>
            <pre className={`fx-palette-output${phase.isError ? " is-error" : ""}`} tabIndex={0}>
              <RichText text={phase.isError ? errorText(phase.text) : phase.text} />
            </pre>
          </>
        )}
      </div>
    </div>
  );
}

