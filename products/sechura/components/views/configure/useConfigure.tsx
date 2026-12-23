"use client";

import { attempt } from "@/lib/ui/attempt";
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/packages/brand/react/Toaster";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { confirmConfigAction, configureBoardAction as configureBoardRaw, discardConfigAction, undoConfigAction as undoConfigRaw } from "@/app/(work)/configure-actions";
import { tracked } from "@/lib/ui/in-flight";
import type { InPlaceResult } from "@/lib/ui/configure";
import type { UiState } from "@/lib/ui/run";
import { kindLabel } from "@/lib/ui/board-builder";

/**
 * `change(ops, …)` sends one change set and the server decides: applied, proposed, or confirm (the conversion
 * dialog with its impact). Nothing here assumes the outcome.
 */
export type ViewPatch = { columns?: string[]; widths?: Record<string, number>; summaries?: Record<string, string>; groupBy?: { field: string } | null; colouring?: Array<{ when: unknown; colour: string; name?: string; target?: string }> };
export interface ChangeOpts {
  summary: string; view?: { key: string; patch: ViewPatch };
  /** Don't toast a refusal: the caller shows `error` where the edit was made (the label editor). */
  quiet?: boolean;
  /** No toast when it applies (a column resized or moved: the table already shows it). */
  silent?: boolean;
  /** A column's add and then its rename are one toast, not two. */
  toastId?: string;
}
/** `revision`: the one an applied change made, for an Undo of it. */
export type ChangeOutcome = { status: InPlaceResult["status"] | "error"; error?: string; revision?: number; /** What setting a board's client did to its records, in words. */ records?: string[] };

interface Ctx {
  /** Resolves with what happened ("applied", "proposed", or "error" with why) once the server has answered. */
  change: (ops: Array<Record<string, unknown>>, opts: ChangeOpts) => Promise<ChangeOutcome>;
  /** For a caller that says the outcome itself. */
  undo: (revision: number, summary: string, opts?: Pick<ChangeOpts, "quiet" | "silent">) => Promise<ChangeOutcome>;
  instant: { type: boolean; board: boolean };
  canPropose: boolean;
  busy: boolean;
  board: string;
}

const ConfigureContext = createContext<Ctx | null>(null);

export function useConfigure(): Ctx {
  const c = useContext(ConfigureContext);
  if (!c) throw new Error("useConfigure needs a <ConfigureProvider>");
  return c;
}
/** For components also drawn outside a board (tests, cards): null when there is no provider. */
export const useMaybeConfigure = () => useContext(ConfigureContext);

/** A view's settings its public link doesn't show, and isn't paused by (lib/changesets/execute.ts). */
const UNSEEN = ["widths", "summaries"];
export const pausesLink = (view: string) => ({
  title: `Pause the public link of “${view}”?`,
  message: "Changing this view stops its public link. Visitors will see “This link isn't available” until the board's owner or a manager checks the view and turns the link on again.",
  confirmLabel: "Change the view",
});

type Confirm = Extract<InPlaceResult, { status: "confirm" }> & { summary: string };

const secs = (ms: number) => (ms < 1000 ? "under a second" : `about ${Math.round(ms / 100) / 10} s`);
const show = (v: unknown) => (v === null || v === undefined || v === "" ? "empty" : typeof v === "string" ? `“${v}”` : JSON.stringify(v));

export function ConfigureProvider({ board, instant, canPropose, ownerName, linked, children }: { board: string; instant: Ctx["instant"]; canPropose: boolean; ownerName: string;
  /** The name of the view on screen, when it has a public link that works now. */
  linked?: string; children: ReactNode }) {
  const ask = useConfirm();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [confirming, setConfirming] = useState(false);
  const resolveConfirm = useRef<((s: ChangeOutcome) => void) | null>(null);

  const report = useCallback((res: UiState<InPlaceResult>, summary: string, quiet = false, silent = false, toastId?: string): ChangeOutcome => {
    if (!res.ok || !res.data) {
      if (quiet && res.code !== "reauth_required") return { status: "error", error: res.error ?? "That change didn't go through." };
      if (res.code === "reauth_required") {
        toast("Confirm it's you to change the board.", { tone: "info", action: { label: "Sign in again", onClick: () => { window.location.href = `/reauth?next=${encodeURIComponent(window.location.pathname + window.location.search)}`; } } });
      } else toast(res.error ?? "That change didn't go through.", { tone: "danger", duration: 9_000 });
      return { status: "error", error: res.error };
    }
    const d = res.data;
    if (d.status === "applied") {
      router.refresh();
      const revision = d.revision;
      if (!silent) toast(`${summary}.`, { tone: "success", duration: 8_000, ...(toastId ? { id: toastId } : {}), action: { label: "Undo", onClick: () => void undo(revision, summary) } });
      return { status: d.status, revision, records: d.records };
    } else if (d.status === "proposed") {
      toast(d.why ? `Needs a manager: ${summary.charAt(0).toLowerCase()}${summary.slice(1)}.` : `Proposed: ${summary.charAt(0).toLowerCase()}${summary.slice(1)}.`,
        { tone: "info", description: `${d.why ? `${d.why} ` : ""}It applies once ${approverWords(d.needs)} approves it.`, ...(d.why ? { duration: 12_000 } : {}) });
    }
    return { status: d.status };
  }, [router]); // eslint-disable-line react-hooks/exhaustive-deps

  const undo = useCallback<Ctx["undo"]>(async (revision, summary, opts = {}) => {
    const res = await attempt(undoConfigAction({ revision }));
    if (!res.ok || !res.data) {
      if (!opts.quiet) toast(res.error ?? "That couldn't be undone.", { tone: "danger", duration: 9_000 });
      return { status: "error", error: res.error ?? "That couldn't be undone." };
    }
    if (res.data.status === "applied") { router.refresh(); if (!opts.silent) toast(`Undone: ${summary.charAt(0).toLowerCase()}${summary.slice(1)}.`, { tone: "info" }); }
    else if (res.data.status === "proposed") toast("The undo was sent for approval.", { tone: "info" });
    // Converting back would clear values written since: the same confirm as any risky conversion.
    else if (res.data.status === "confirm") setConfirm({ ...res.data, summary: `Undo: ${summary.charAt(0).toLowerCase()}${summary.slice(1)}` });
    return { status: res.data.status };
  }, [router]);

  const change = useCallback<Ctx["change"]>(async (ops, opts) => {
    // What a visitor is shown never changes unseen: the link stops until somebody checks it, so say so first.
    if (linked && opts.view && Object.keys(opts.view.patch).some((k) => !UNSEEN.includes(k)) && !(await ask(pausesLink(linked)))) return { status: "error" };
    setBusy(true);
    const res = await attempt(configureBoardAction({ board, operations: ops, summary: opts.summary, ...(opts.view ? { view: opts.view } : {}) }));
    setBusy(false);
    if (res.ok && res.data?.status === "confirm") {
      setConfirm({ ...res.data, summary: opts.summary });
      return new Promise((resolve) => { resolveConfirm.current = resolve; });
    }
    return report(res, opts.summary, opts.quiet, opts.silent, opts.toastId);
  }, [board, report, linked, ask]);

  async function keep() {
    if (!confirm) return;
    setConfirming(true);
    const res = await attempt(confirmConfigAction({ proposalId: confirm.proposalId, version: confirm.version, hash: confirm.hash,
      ...(confirm.requiresMaintenanceWindow ? { acknowledgedBlockingMs: confirm.expectedBlockingMs } : {}) }));
    setConfirming(false);
    const s = confirm.summary;
    setConfirm(null);
    resolveConfirm.current?.(report(res, s));
  }
  async function goBack() {
    if (!confirm) return;
    const id = confirm.proposalId;
    setConfirm(null);
    resolveConfirm.current?.({ status: "error" });
    await attempt(discardConfigAction({ proposalId: id }));
  }

  const value = useMemo(() => ({ change, undo, instant, canPropose, busy, board }), [change, undo, instant, canPropose, busy, board]);
  const total = confirm?.conversions.reduce((n, c) => n + c.records, 0) ?? 0;
  return (
    <ConfigureContext.Provider value={value}>
      {children}
      {confirm && <Dialog open onClose={() => { if (!confirming) void goBack(); }}>
        <DialogContent size="md" role="alertdialog" dismissible={!confirming} className="sx-convert-dialog">
          <DialogTitle>{confirm?.summary ?? "Change column type"}</DialogTitle>
          {confirm.conversions.length > 0 && <DialogDescription>
            This rewrites {total.toLocaleString("en-GB")} record{total === 1 ? "" : "s"}. Records of this board wait while it runs
            ({secs(confirm?.expectedBlockingMs ?? 0)}).{confirm?.requiresMaintenanceWindow ? " That is over the 30 s budget: run it at a quiet time." : ""}
          </DialogDescription>}
          {confirm.aiRecompute && (confirm.conversions.length > 0
            ? <p className="sx-convert-note">{confirm.aiRecompute.text}</p>
            : <DialogDescription>{confirm.aiRecompute.text}</DialogDescription>)}
          {confirm?.conversions.map((c) => (
            <div key={c.field} className="sx-convert-impact">
              <p className="sx-convert-line"><strong>{kindLabel(c.from)}</strong> to <strong>{kindLabel(c.to)}</strong></p>
              <dl className="sx-convert-stats">
                <div><dt>Convert cleanly</dt><dd className="fx-num">{(c.converted + c.unchanged).toLocaleString("en-GB")}</dd></div>
                <div data-tone={c.lossy ? "warn" : undefined}><dt>Lose detail</dt><dd className="fx-num">{c.lossy.toLocaleString("en-GB")}</dd></div>
                <div data-tone={c.failed ? "bad" : undefined}><dt>Can't convert, cleared</dt><dd className="fx-num">{c.failed.toLocaleString("en-GB")}</dd></div>
              </dl>
              {c.examples.length > 0 && (
                <ul className="sx-convert-examples" aria-label="Examples">
                  {c.examples.map((e) => (
                    <li key={e.displayId + e.kind}><span className="wl-cell-id">{e.displayId}</span> {show(e.before)} → {e.kind === "failed" ? "empty" : show(e.after)}{e.reason ? <span className="sx-convert-reason"> · {e.reason}</span> : null}</li>
                  ))}
                </ul>
              )}
            </div>
          ))}
          {confirm.conversions.length > 0 && <p className="sx-convert-note">The old values stay in each record's history, and Undo puts them back.</p>}
          <DialogFooter>
            <button type="button" className="fx-btn" data-autofocus="" disabled={confirming} onClick={() => void goBack()}>Go back</button>
            <button type="button" className="fx-btn fx-btn-primary" disabled={confirming} onClick={() => void keep()}>
              {confirm.conversions.length > 0 ? (confirming ? "Converting…" : "Convert") : (confirming ? "Applying…" : "Apply")}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </ConfigureContext.Provider>
  );
}

/** The server's labels each start with a capital, which read wrongly after "needs". */
export const approverWords = (needs: string) => needs.replace(/(^|, )(The owner|A manager)/g, (_m, sep: string, w: string) => sep + w.charAt(0).toLowerCase() + w.slice(1));
export const sentForApproval = (needs: unknown, tail = "") => `Sent for approval: needs ${needs ? approverWords(String(needs)) : "the board's owner"}.${tail}`;

// A board's in-place change holds the page while it is out, as a cell's save does (lib/ui/in-flight.ts).
const configureBoardAction = tracked(configureBoardRaw), undoConfigAction = tracked(undoConfigRaw);

/** "Propose" wording for anyone whose edits aren't applied at once. */
export const verb = (instant: boolean, doing: string) => (instant ? doing : `Propose: ${doing.charAt(0).toLowerCase()}${doing.slice(1)}`);
