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

/** How a started job is doing, as the page that asked reads it. */
export type Run =
  | { state: "idle" }
  /** `quiet`: the console did not answer just now (it is restarting). `restarted`: that has happened since the start. */
  | { state: "running"; doing: string; quiet: boolean; restarted: boolean; since: number }
  /** The job moved Admin itself to another address (`domain-set`). `answering`: it answers there, and the browser is on its way. */
  | { state: "moved"; to: string; answering: boolean }
  /** `asked` false: refused before the server started anything (a form that does not add up). */
  | { state: "failed"; error: string; asked: boolean };

const POLL_MS = 2000;
/** How long a job's last word stays on screen: long enough to be read by someone who looked away while it ran. */
const SAID_MS = 8000;
/** How long the page waits for Admin's new address after the move has ended, before it says so and stops. */
const MOVE_WAIT_MS = 180_000;

/** Whether a web address answers at all. The answer cannot be read across origins, and does not need to be. */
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

/**
 * Say that a button's or a switch's job failed, with the reason the server gave. On a page that mounts
 * `ServerOpFailures` it stays there until it is dismissed; anywhere else it is a toast, the only place left.
 */
function reportFailure(title: string, error: string): void {
  if (regions === 0) { toast(title, { tone: "danger", description: error, duration: 20_000 }); return; }
  failures = [...failures, { id: ++failureId, title, error }].slice(-3);
  tell();
}

/**
 * Where a page keeps what its server buttons could not do: under the heading, with the reason, until the person
 * dismisses it (a toast was gone before it could be read, and the page went on saying all was well). Mount one
 * per server page, above the page's content. A new failure takes the focus, so it is read out and scrolled to.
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
 * Follow one server job to its end. The job runs on the server and may restart Admin itself, so a question that
 * gets no answer is not a failure: this keeps asking, and says the console is coming back.
 *
 * When it ends there is always a word: the success line as a toast, or the failure with the reason the job
 * returned. The following is not stopped when the control leaves the page (a table that redraws, a dialog that
 * closes): the job goes on either way, and its end should be said either way. The page's data is read again
 * afterwards; `refreshing` is true until that read is on screen, so a control can hold what the server confirmed
 * in the meantime.
 *
 * A job that moves Admin (`moving`, its new address) ends differently: the address this page is on stops
 * answering, so once the new one answers the browser is sent there.
 */
export function useServerJob(done: string, onDone?: () => void) {
  const router = useRouter();
  const [run, setRun] = useState<Run>({ state: "idle" });
  const [refreshing, startRefresh] = useTransition();
  const ended = useRef(onDone);
  ended.current = onDone;

  const follow = useCallback((job: string, doing: string, said: string, moving: string | null) => {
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
      // The job's own word for where Admin is now, when it gives one; else the address worked out from the form.
      const to = moving === null ? null : (typeof next.origin === "string" && next.origin ? next.origin : moving);
      if (to !== null && to !== window.location.origin) {
        if (await answers(to)) {
          setRun({ state: "moved", to, answering: true });
          setTimeout(() => window.location.assign(`${to}/server/system`), 1500);
          return;
        }
        // Done, or a server that came back without word of the job (it was restarted by the move): either way the
        // move is over, and what is left is waiting for the new address.
        if ((next.state === "done" || next.state === "lost") && movedAt === null) movedAt = Date.now();
        if (movedAt !== null && Date.now() - movedAt > MOVE_WAIT_MS) { setRun({ state: "moved", to, answering: false }); return; }
        setRun({ state: "running", doing: movedAt !== null || next.state === "waiting" ? `Admin is moving to ${hostOf(to)}. This page goes there as soon as it answers.` : doing, quiet: false, restarted, since });
        again();
        return;
      }
      if (next.state === "done") {
        setRun({ state: "idle" });
        toast(said, { tone: "success", duration: SAID_MS });
        ended.current?.();
        startRefresh(() => router.refresh());
        return;
      }
      // The server answers and no longer knows the job: it was restarted, and jobs live in its memory. Say so
      // and show where things stand, instead of waiting for ever.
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

  // `said` is what the toast says at the end when it differs from the control's usual word (a switch says which
  // way it went).
  const start = useCallback(async (form: FormData, said: string = done) => {
    setRun({ state: "running", doing: "Asking the server.", quiet: false, restarted: false, since: Date.now() });
    try {
      const started = await startServerOpAction(form);
      if (!started.ok) { setRun({ state: "failed", error: started.error, asked: false }); return; }
      const moving = form.get("op") === "domain-set" ? movedAdminOrigin(window.location.hostname, String(form.get("domain") ?? "")) : null;
      follow(started.job, started.doing, said, moving);
    } catch {
      setRun({ state: "failed", error: "Admin could not reach the server. Try again in a moment.", asked: false });
    }
  }, [done, follow]);

  const reset = useCallback(() => setRun({ state: "idle" }), []);
  return { run, start, reset, refreshing };
}

/** What is happening, said beside the control: the work in progress, where Admin went, or why it stopped. */
function RunLine({ run }: { run: Run }) {
  if (run.state === "running") return <p className="fx-hint flex items-center gap-2" role="status"><Spinner size="sm" label="Working" />{run.quiet ? "The console is restarting. This page carries on by itself." : run.doing}</p>;
  if (run.state === "moved" && run.answering) return <p className="fx-hint flex items-center gap-2" role="status"><Spinner size="sm" label="Working" />Admin is now at {hostOf(run.to)}. Taking you there.</p>;
  if (run.state === "moved") return <Alert tone="warning" title={`Admin is now at ${hostOf(run.to)}`} action={<a className={buttonClass({ variant: "secondary", size: "sm" })} href={`${run.to}/server/system`}>Open Admin there</a>}>
    Every product has moved, and Admin is not answering at its new address yet. Its DNS record may still be on its way: try the address in a few minutes.
  </Alert>;
  if (run.state === "failed") return <Alert tone="danger" title={run.asked ? "The server could not finish it" : "Not started"}>{run.error}</Alert>;
  return null;
}

/**
 * One thing the server does at a press: back up now, update, restart. `fields` are the operation's parameters;
 * `confirm` is asked first when the press interrupts people. While it runs the button waits; when it ends a line
 * says what happened and the page reads the new state. A failure is kept on the page with its reason
 * (`ServerOpFailures`).
 */
export function ServerOpButton({ op, fields, label, done, confirm, variant = "secondary", size = "sm", icon, compact = false }: {
  op: string;
  fields?: Readonly<Record<string, string>>;
  label: string;
  /** What the toast says when the server has finished. */
  done: string;
  /** A headline, a blank line and the consequence, asked before anything starts. */
  confirm?: string;
  variant?: Variant;
  size?: "sm" | "default";
  icon?: IconName;
  /** In a table row: on a phone the button is its icon alone (the name stays for a screen reader), so it does not
   * crowd the row's second line. Needs `icon`. */
  compact?: boolean;
}) {
  const ask = useConfirm();
  const { run, start, reset } = useServerJob(done);
  const busy = run.state === "running";
  // A button sits in a table row or a heading, where a sentence beside it would wrap: its failure goes to the
  // page's own place for them.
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

/**
 * A setting the server holds, changed in a form that opens over the page: the email sender, the Google client, the
 * domain. The form's fields are the operation's parameters. It stays open while the server works, so the person
 * sees it finish, and closes itself when it has. A move to another domain ends at Admin's new address instead.
 */
export function ServerOpDialog({ op, trigger, title, description, done, submit = "Save", variant = "secondary", size = "sm", icon, children }: {
  op: string;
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
  // Working, or on its way to Admin's new address: the form is not to be closed or sent again.
  const busy = run.state === "running" || (run.state === "moved" && run.answering);
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) { setOpen(next); if (!next) reset(); } }}>
      <DialogTrigger className={buttonClass({ variant, size })}>{icon && <Icon name={icon} />}{trigger}</DialogTrigger>
      <DialogContent closeLabel="Close">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        <form className="mt-4 grid gap-4" onSubmit={(event) => { event.preventDefault(); const form = new FormData(event.currentTarget); form.set("op", op); void start(form); }}>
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
 * A setting the server holds that is simply on or off (a product installing new versions by itself, a kill
 * switch). The switch shows what the server last said; pressing it asks the server to change it and waits, so
 * it never shows a state the server has not confirmed. Once the server has confirmed, it shows that until the
 * page's own read of the server is back on screen, so it does not fall back to the old state in between.
 *
 * A switch whose off is a different operation says so with `opOff` (a config key: on sets it, off clears it,
 * as `foxden config set` and `foxden config unset` do). Without `opOff` the one operation receives the `on`
 * parameter itself.
 */
export function ServerOpSwitch({ op, fields, on, label, doneOn, doneOff, opOff, fieldsOff }: {
  op: string;
  /** The operation's other parameters; `on` is added as the state being asked for. */
  fields: Readonly<Record<string, string>>;
  on: boolean;
  /** What the switch is, for a screen reader: "Fennec CRM updates itself". */
  label: string;
  /** What the toast says once it is on, and once it is off. */
  doneOn: string;
  doneOff: string;
  /** The operation turning it off, when that is not `op` (a config key's off is `config-unset`). */
  opOff?: string;
  /** `fieldsOff`'s parameters; without it the switch posts `fields` both ways. */
  fieldsOff?: Readonly<Record<string, string>>;
}) {
  const [asked, setAsked] = useState(on);
  // What the server confirmed at the end of the last job, held until the page has read the server again.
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
 * One entry of a row's menu: a job the server runs (`op`, with `done` said when it ends), or a form-shaped action of
 * this console (`action`), for a product asked through its own updater. `confirm` is a headline, a blank line and the
 * consequence, asked first.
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
 * What a table row can ask the server to do, behind one ⋯ button, where a button on every row would repeat (restart on
 * eight products). Each entry runs as `ServerOpButton` does: the job is followed to its end, a spinner stands beside
 * the menu while it runs, and a failure is kept on the page with its reason (`ServerOpFailures`). An entry made for a
 * product's own updater is a form action, so it still posts, and is still confirmed, with scripts off.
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
    {/* Forms stay outside noscript, as `ConsoleRowActions` keeps them: a streamed placeholder cannot resolve inside it. */}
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
