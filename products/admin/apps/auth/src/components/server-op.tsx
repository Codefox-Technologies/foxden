"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger, useConfirm } from "@brand/react/Dialog";
import { Switch } from "@brand/react/Choice";
import { Button, buttonClass } from "@brand/react/controls";
import { Icon, type IconName } from "@brand/react/icons";
import { Alert } from "@brand/react/Notice";
import { RowActions } from "@brand/react/RowActions";
import { Spinner } from "@brand/react/Spinner";
import { toast } from "@brand/react/toast-store";
import type { ActionState } from "@codefox/shared/http/action";
import { startServerOpAction } from "@/app/(console)/server-actions";
import { ActionForm } from "@/components/action-form";
import { appMessageForDisplay } from "@/components/app-mark";
import { movedAdminOrigin } from "@/modules/server-control/ops";

type Variant = "primary" | "secondary" | "ghost" | "danger";

export type Run =
  | { state: "idle" }
  /**
   * `quiet`: the console did not answer just now (it is restarting). `restarted`: that has happened since the
   * start.
   */
  | { state: "running"; doing: string; quiet: boolean; restarted: boolean; since: number }
  /**
   * The job moved Admin itself to another address (`domain-set`). `answering`: it answers there, and the browser
   * is on its way.
   */
  | { state: "moved"; to: string; answering: boolean }
  /** `asked` false: refused before the server started anything. */
  | { state: "failed"; error: string; asked: boolean };

const POLL_MS = 2000;
const SAID_MS = 8000;
/** After the move has ended. */
const MOVE_WAIT_MS = 180_000;

/** The answer cannot be read across origins, and does not need to be. */
async function answers(origin: string): Promise<boolean> {
  try {
    await fetch(`${origin}/api/health`, { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(4000) });
    return true;
  } catch {
    return false;
  }
}

const hostOf = (origin: string) => origin.replace(/^https?:\/\//, "");

interface Failure { id: number; title: string; error: string }
const NO_FAILURES: readonly Failure[] = [];
let failures: readonly Failure[] = NO_FAILURES;
let failureId = 0;
let regions = 0;
const watchers = new Set<() => void>();
const tell = () => { for (const watcher of watchers) watcher(); };
const watch = (watcher: () => void) => { watchers.add(watcher); return () => { watchers.delete(watcher); }; };

/** On a page that mounts `ServerOpFailures` it stays until dismissed; anywhere else it is a toast. */
function reportFailure(title: string, error: string): void {
  if (regions === 0) { toast(title, { tone: "danger", description: error, duration: 20_000 }); return; }
  failures = [...failures, { id: ++failureId, title, error }].slice(-3);
  tell();
}

/**
 * Mount one per server page, above the page's content. A new failure takes the focus, so it is read out and
 * scrolled to.
 */
export function ServerOpFailures() {
  const shown = useSyncExternalStore(watch, () => failures, () => NO_FAILURES);
  const box = useRef<HTMLDivElement>(null);
  const newest = shown.at(-1)?.id ?? 0;
  useEffect(() => {
    regions += 1;
    return () => { regions -= 1; if (regions === 0 && failures.length > 0) { failures = NO_FAILURES; tell(); } };
  }, []);
  useEffect(() => {
    if (newest > 0) (box.current?.lastElementChild as HTMLElement | null)?.focus();
  }, [newest]);
  if (shown.length === 0) return null;
  return <div ref={box} className="grid gap-3">
    {shown.map((failure) => <Alert key={failure.id} tone="danger" title={failure.title} dismissLabel="Dismiss" onDismiss={() => { failures = failures.filter((item) => item.id !== failure.id); tell(); }}>{failure.error}</Alert>)}
  </div>;
}

/**
 * The job may restart Admin itself, so a question that gets no answer is not a failure: this keeps asking.
 * Following does not stop when the control leaves the page, because the job goes on and its end must be said.
 * `refreshing` is true until the new read of the page is on screen. A job that moves Admin (`moving`) sends
 * the browser to the new address once it answers.
 */
export function useServerJob(done: string, onDone?: () => void) {
  const router = useRouter();
  const [run, setRun] = useState<Run>({ state: "idle" });
  const [refreshing, startRefresh] = useTransition();
  const ended = useRef(onDone);
  ended.current = onDone;

  const follow = useCallback((job: string, doing: string, said: string, moving: string | null, after?: () => void) => {
    const since = Date.now();
    let restarted = false;
    let lost = 0;
    let movedAt: number | null = null;
    const again = () => { setTimeout(ask, POLL_MS); };
    const ask = async () => {
      let next: { state?: string; error?: string | null; origin?: string | null } = {};
      try {
        const res = await fetch(`/api/server/jobs/${encodeURIComponent(job)}`, { cache: "no-store" });
        next = res.ok ? await res.json() : { state: "waiting" };
      } catch {
        next = { state: "waiting" };
      }
      if (next.state === "failed") {
        setRun({ state: "failed", error: next.error ?? "The server could not finish it, and did not say why.", asked: true });
        return;
      }
      // The job's own word for where Admin is now, else the address worked out from the form.
      const to = moving === null ? null : (typeof next.origin === "string" && next.origin ? next.origin : moving);
      if (to !== null && to !== window.location.origin) {
        if (await answers(to)) {
          setRun({ state: "moved", to, answering: true });
          setTimeout(() => window.location.assign(`${to}/server/system`), 1500);
          return;
        }
        // A server that came back without word of the job was restarted by the move: either way the move is over.
        if ((next.state === "done" || next.state === "lost") && movedAt === null) movedAt = Date.now();
        if (movedAt !== null && Date.now() - movedAt > MOVE_WAIT_MS) { setRun({ state: "moved", to, answering: false }); return; }
        setRun({ state: "running", doing: movedAt !== null || next.state === "waiting" ? `Admin is moving to ${hostOf(to)}. This page goes there as soon as it answers.` : doing, quiet: false, restarted, since });
        again();
        return;
      }
      if (next.state === "done") {
        if (after) { after(); return; }
        setRun({ state: "idle" });
        toast(said, { tone: "success", duration: SAID_MS });
        ended.current?.();
        startRefresh(() => router.refresh());
        return;
      }
      // Jobs live in the server's memory, so a restarted one no longer knows this job. Say so instead of waiting for
      // ever.
      lost = next.state === "lost" ? lost + 1 : 0;
      if (lost >= 5) {
        setRun({ state: "idle" });
        toast("The server no longer has word of this job. The page shows where things stand now.", { duration: SAID_MS });
        startRefresh(() => router.refresh());
        return;
      }
      if (next.state === "waiting") restarted = true;
      setRun({ state: "running", doing, quiet: next.state === "waiting", restarted, since });
      again();
    };
    setRun({ state: "running", doing, quiet: false, restarted: false, since });
    again();
  }, [router]);

  // `said` replaces the control's usual last word. `then` are the operations that follow, each only when the one
  // before it has finished.
  const start = useCallback(async (form: FormData, said: string = done, then: readonly FormData[] = []) => {
    setRun({ state: "running", doing: "Asking the server.", quiet: false, restarted: false, since: Date.now() });
    try {
      const started = await startServerOpAction(form);
      if (!started.ok) { setRun({ state: "failed", error: started.error, asked: false }); return; }
      const moving = form.get("op") === "domain-set" ? movedAdminOrigin(window.location.hostname, String(form.get("domain") ?? "")) : null;
      const [next, ...rest] = then;
      follow(started.job, started.doing, said, moving, next && (() => void start(next, said, rest)));
    } catch {
      setRun({ state: "failed", error: "Admin could not reach the server. Try again in a moment.", asked: false });
    }
  }, [done, follow]);

  const reset = useCallback(() => setRun({ state: "idle" }), []);
  return { run, start, reset, refreshing };
}

function RunLine({ run }: { run: Run }) {
  if (run.state === "running") return <p className="fx-hint flex items-center gap-2" role="status"><Spinner size="sm" label="Working" />{run.quiet ? "The console is restarting. This page carries on by itself." : run.doing}</p>;
  if (run.state === "moved" && run.answering) return <p className="fx-hint flex items-center gap-2" role="status"><Spinner size="sm" label="Working" />Admin is now at {hostOf(run.to)}. Taking you there.</p>;
  if (run.state === "moved") return <Alert tone="warning" title={`Admin is now at ${hostOf(run.to)}`} action={<a className={buttonClass({ variant: "secondary", size: "sm" })} href={`${run.to}/server/system`}>Open Admin there</a>}>
    Every product has moved, and Admin is not answering at its new address yet. Its DNS record may still be on its way: try the address in a few minutes.
  </Alert>;
  if (run.state === "failed") return <Alert tone="danger" title={run.asked ? "The server could not finish it" : "Not started"}>{run.error}</Alert>;
  return null;
}

export function ServerOpButton({ op, fields, label, done, confirm, variant = "secondary", size = "sm", icon, compact = false }: {
  op: string;
  fields?: Readonly<Record<string, string>>;
  label: string;
  done: string;
  confirm?: string;
  variant?: Variant;
  size?: "sm" | "default";
  icon?: IconName;
  /** On a phone the button is its icon alone. Needs `icon`. */
  compact?: boolean;
}) {
  const ask = useConfirm();
  const { run, start, reset } = useServerJob(done);
  const busy = run.state === "running";
  // A sentence beside a button in a row would wrap, so the failure goes to the page's own place for them.
  useEffect(() => {
    if (run.state === "failed") { reportFailure(`${run.asked ? "Could not finish" : "Could not start"}: ${label}`, run.error); reset(); }
  }, [run, reset, label]);
  const press = async () => {
    if (confirm) {
      const [title, ...rest] = confirm.split("\n\n");
      if (!(await ask({ title: title!, message: rest.join("\n\n") || undefined, confirmLabel: label, tone: variant === "danger" ? "danger" : "primary" }))) return;
    }
    const form = new FormData();
    form.set("op", op);
    for (const [key, value] of Object.entries(fields ?? {})) form.set(key, value);
    await start(form);
  };
  const narrow = compact && icon !== undefined;
  return <Button type="button" variant={variant} size={size} onClick={press} loading={busy} title={narrow ? label : undefined}
    loadingLabel={narrow ? <span className="max-sm:sr-only">Working…</span> : "Working…"} leading={icon ? <Icon name={icon} /> : undefined}>
    {narrow ? <span className="max-sm:sr-only">{label}</span> : label}
  </Button>;
}

const withOp = (form: FormData, op: string): FormData => { form.set("op", op); return form; };

function inTurn({ product, keys }: { product: string; keys: readonly string[] }, form: FormData): FormData[] {
  const ask = (op: string, fields: Record<string, string>) => {
    const one = new FormData();
    for (const [key, value] of Object.entries({ product, ...fields })) one.set(key, value);
    return withOp(one, op);
  };
  return [...keys.map((key) => ask("config-set", { key, value: String(form.get(key) ?? "") })), ask("restart", {})];
}

/**
 * Stays open while the server works and closes itself when it has finished. A move to another domain ends at
 * Admin's new address instead.
 */
export function ServerOpDialog({ op, settings, trigger, title, description, done, submit = "Save", variant = "secondary", size = "sm", icon, children }: {
  op?: string;
  /**
   * Settings of one product that work only together, each field named after its key: saved one after another
   * (`config-set`), then one restart at the end.
   */
  settings?: { product: string; keys: readonly string[] };
  trigger: string;
  title: string;
  description: ReactNode;
  done: string;
  submit?: string;
  variant?: Variant;
  size?: "sm" | "default";
  icon?: IconName;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { run, start, reset } = useServerJob(done, () => setOpen(false));
  // The form is not to be closed or sent again.
  const busy = run.state === "running" || (run.state === "moved" && run.answering);
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) { setOpen(next); if (!next) reset(); } }}>
      <DialogTrigger className={buttonClass({ variant, size })}>{icon && <Icon name={icon} />}{trigger}</DialogTrigger>
      <DialogContent closeLabel="Close">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        <form className="mt-4 grid gap-4" onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const [first, ...then] = settings ? inTurn(settings, form) : [withOp(form, op ?? "")];
          void start(first!, done, then);
        }}>
          <fieldset disabled={busy} className="m-0 grid min-w-0 gap-4 border-0 p-0">{children}</fieldset>
          <RunLine run={run} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => { setOpen(false); reset(); }} disabled={busy}>Cancel</Button>
            <Button type="submit" variant="primary" loading={run.state === "running"} disabled={run.state === "moved"} loadingLabel="Working…">{submit}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Never shows a state the server has not confirmed: it waits, then holds the confirmed state until the page's
 * own read is back on screen.
 * `opOff` is for a switch whose off is a different operation (a config key: on sets it, off clears it).
 * Without it the one operation receives the `on` parameter.
 */
export function ServerOpSwitch({ op, fields, on, label, doneOn, doneOff, opOff, fieldsOff }: {
  op: string;
  /** `on` is added as the state being asked for. */
  fields: Readonly<Record<string, string>>;
  on: boolean;
  label: string;
  doneOn: string;
  doneOff: string;
  opOff?: string;
  /** Without it the switch posts `fields` both ways. */
  fieldsOff?: Readonly<Record<string, string>>;
}) {
  const [asked, setAsked] = useState(on);
  const [confirmed, setConfirmed] = useState<boolean | null>(null);
  const { run, start, reset, refreshing } = useServerJob(doneOn, () => setConfirmed(asked));
  const busy = run.state === "running";
  useEffect(() => {
    if (run.state === "failed") { reportFailure(`${run.asked ? "Could not finish" : "Could not start"}: ${label}`, run.error); reset(); }
  }, [run, reset, label]);
  useEffect(() => { if (!busy && !refreshing) { setAsked(on); setConfirmed(null); } }, [on, busy, refreshing]);
  const shown = busy ? asked : (confirmed ?? on);
  const flip = async () => {
    const next = !shown;
    setAsked(next);
    setConfirmed(null);
    const form = new FormData();
    form.set("op", next || opOff === undefined ? op : opOff);
    for (const [key, value] of Object.entries(next ? fields : (fieldsOff ?? fields))) form.set(key, value);
    if (opOff === undefined) form.set("on", String(next));
    await start(form, next ? doneOn : doneOff);
  };
  return <span className="inline-flex items-center gap-2">
    <Switch checked={shown} onChange={flip} disabled={busy} aria-label={label} />
    {busy ? <Spinner size="sm" label="Working" /> : <span className="fx-hint">{shown ? "On" : "Off"}</span>}
  </span>;
}

/**
 * `action` is for a product asked through its own updater. `confirm` is a headline, a blank line and the
 * consequence.
 */
export type ServerOpMenuEntry = {
  label: string;
  confirm?: string;
  fields?: Readonly<Record<string, string>>;
} & (
  | { op: string; done: string; action?: undefined }
  | { action: (state: ActionState, form: FormData) => Promise<ActionState>; op?: undefined; done?: undefined }
);

/**
 * An entry made for a product's own updater is a form action, so it still posts, and is still confirmed, with
 * scripts off.
 */
export function ServerOpMenu({ name, entries }: { name: string; entries: readonly ServerOpMenuEntry[] }) {
  const { run, start, reset } = useServerJob("Done.");
  const asked = useRef("");
  const busy = run.state === "running";
  useEffect(() => {
    if (run.state === "failed") { reportFailure(`${run.asked ? "Could not finish" : "Could not start"}: ${asked.current} ${name}`, run.error); reset(); }
  }, [run, reset, name]);
  if (entries.length === 0) return null;
  const form = (entry: ServerOpMenuEntry) => {
    const data = new FormData();
    if (entry.op !== undefined) data.set("op", entry.op);
    for (const [key, value] of Object.entries(entry.fields ?? {})) data.set(key, value);
    return data;
  };
  const withoutScripts = entries.flatMap((entry) => (entry.action ? [{ ...entry, action: entry.action }] : []));
  return <div className="admin-inline-actions">
    {busy && <Spinner size="sm" label="Working" />}
    {/* Outside noscript, as in `ConsoleRowActions`: a streamed placeholder cannot resolve inside it. */}
    {withoutScripts.length > 0 && <>
      <noscript><style>{`.admin-row-fallback { display: block; } .admin-row-menu { display: none; }`}</style></noscript>
      <div className="admin-row-fallback">
        {withoutScripts.map((entry) => <ActionForm key={entry.label} action={entry.action} submitLabel={entry.label} size="sm" confirm={entry.confirm} plainConfirm className="mt-1 text-left">
          {Object.entries(entry.fields ?? {}).map(([field, value]) => <input key={field} type="hidden" name={field} value={value} />)}
        </ActionForm>)}
      </div>
    </>}
    <div className="admin-row-menu"><RowActions label={`Actions for ${name}`} actions={entries.map((entry) => {
      const [title, ...rest] = (entry.confirm ?? "").split("\n\n");
      return {
        label: entry.label,
        disabled: busy,
        confirm: entry.confirm ? { title: title ?? "", message: rest.join("\n\n"), confirmLabel: entry.label, tone: "primary" as const } : undefined,
        run: async () => {
          asked.current = entry.label.toLowerCase();
          if (entry.op !== undefined) { await start(form(entry), entry.done); return undefined; }
          const result = await entry.action({}, form(entry));
          if (result.error) return { error: appMessageForDisplay(result.error) };
          if (result.notice) toast(appMessageForDisplay(result.notice));
          return result;
        },
      };
    })} /></div>
  </div>;
}
