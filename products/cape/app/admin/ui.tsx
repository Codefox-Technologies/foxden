"use client";

import { cloneElement, createContext, isValidElement, useContext, useEffect, useId, useRef, useState, useCallback, type ReactNode, type ReactElement, type Ref, type Dispatch, type SetStateAction, type FormEvent } from "react";
import styles from "./Admin.module.css";
import { adminRefusal } from "./refusals";
import { Loading as SkeletonStatus, SkeletonCard, SkeletonText } from "@/packages/brand/react/Skeleton";
import { Alert } from "@/packages/brand/react/Notice";
import { Field as LibraryField, FormActions } from "@/packages/brand/react/Form";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { VisuallyHidden } from "@/packages/brand/react/Spinner";
import { LoadFailed } from "../components/States";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, useConfirm, type Confirm } from "@/packages/brand/react/Dialog";
import { dismissToast, toast } from "@/packages/brand/react/Toaster";

export class ApiError extends Error {
  /** `body` is the whole refusal: a 409's `inFlight` count and `message`. */
  constructor(public status: number, public code: string, public issues: unknown, public body: Record<string, unknown> = {}) {
    super(adminRefusal(status, code, body));
  }
}
export async function request<T>(url: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { method, credentials: "same-origin", cache: "no-store", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000), ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  // A proxy's page (not JSON) is a failure of the request, worded by its status.
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) throw new ApiError(response.ok ? 502 : response.status, data?.code, data?.issues, data ?? {});
  return data;
}
export function errorMessage(error: unknown) {
  return error instanceof ApiError ? error.message : "Connection lost or request timed out. Refresh to check the saved state before retrying.";
}
/** Not the library's `toastError`, which would say "signal timed out" for `request`'s timeout. */
export function toastFailure(title: string, error: unknown, words: (error: unknown) => string = errorMessage) {
  return toast(title, { tone: "danger", description: words(error) });
}
export function useResource<T>(url: string, poll = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    async function read() {
      try {
        const result = await request<T>(url, "GET", undefined, controller.signal);
        if (!stopped) { setData(result); setError(null); }
      } catch (failure) {
        if (!stopped) { setError(failure); if (failure instanceof ApiError && [401, 403].includes(failure.status)) setData(null); }
      } finally {
        if (!stopped) { setLoading(false); if (poll) timer = setTimeout(read, poll); }
      }
    }
    setLoading(true); void read();
    return () => { stopped = true; controller.abort(); clearTimeout(timer); };
  }, [url, revision, poll]);
  return { data, setData, error, loading, refresh };
}
function refusalWords(error: unknown) {
  return <>{errorMessage(error)}{error instanceof ApiError && error.status === 401 && <> <a href="/login">Sign in</a></>}</>;
}
export function Feedback({ error, ref }: { error: unknown; ref?: Ref<HTMLDivElement> }) {
  if (!error) return null;
  return <Alert ref={ref} tone="danger" live="assertive">{refusalWords(error)}</Alert>;
}
export function Loading({ resource, shape = "page", message }: { resource: { error: unknown; loading: boolean; refresh: () => void }; shape?: "page" | "inline"; message?: ReactNode }) {
  if (!resource.loading) return <LoadFailed bare={shape === "inline"} message={message ?? refusalWords(resource.error)} onRetry={resource.refresh} />;
  return <SkeletonStatus>{shape === "page" ? <div className={styles.stack}><SkeletonCard lines={3} /><SkeletonCard lines={3} /></div> : <SkeletonText lines={3} />}</SkeletonStatus>;
}

// Shared only by these forms; none of this module is imported by Console.
const dirtyForms = new Set<symbol>();
let allowLeave = false;
/** True when nothing is unsaved. Otherwise the navigation is held, the den confirm asks, and `proceed` replays it
 *  once she agrees (the replay passes, since `allowLeave` is set for a second). */
function leaveNow(confirm: Confirm, proceed: () => void) {
  if (!dirtyForms.size || allowLeave) return true;
  void confirm({ title: "Leave without saving?", message: "You have unsaved changes on this page. They will be lost.", confirmLabel: "Leave", cancelLabel: "Stay", tone: "danger" })
    .then(leave => { if (!leave) return; allowLeave = true; setTimeout(() => { allowLeave = false; }, 1000); proceed(); })
    .catch(() => { /* No ConfirmProvider: stay. */ });
  return false;
}
export function useDirty(dirty: boolean) {
  const key = useRef(Symbol());
  const confirm = useConfirm();
  const confirmRef = useRef(confirm);
  confirmRef.current = confirm;
  useEffect(() => {
    if (dirty) { dirtyForms.add(key.current); allowLeave = false; }
    else dirtyForms.delete(key.current);
    return () => { dirtyForms.delete(key.current); };
  }, [dirty]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (dirtyForms.size && !allowLeave) { event.preventDefault(); event.returnValue = ""; } };
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !(event.target instanceof Element)) return;
      const link = event.target.closest<HTMLAnchorElement>("a[href]");
      if (!link || link.download || (link.target && link.target !== "_self")) return;
      const destination = new URL(link.href, location.href);
      if (destination.href === location.href) { event.preventDefault(); return; }
      if (destination.origin === location.origin && destination.pathname === location.pathname && destination.search === location.search && destination.hash) return;
      if (!leaveNow(confirmRef.current, () => link.click())) { event.preventDefault(); event.stopImmediatePropagation(); }
    };
    const submit = (event: Event) => {
      const form = event.target;
      if (form instanceof HTMLFormElement && form.action.endsWith("/api/auth/logout") && !leaveNow(confirmRef.current, () => form.requestSubmit())) { event.preventDefault(); event.stopImmediatePropagation(); }
    };
    // The Navigation API can cancel Back/Forward before the router unmounts a form.
    type Destination = { url: string; key?: string };
    const navigation = (window as Window & { navigation?: EventTarget & { traverseTo(key: string): unknown; navigate(url: string): unknown } }).navigation;
    const navigate = (event: Event) => {
      if (!event.cancelable || !navigation) return;
      const { destination, navigationType } = event as Event & { destination: Destination; navigationType: string };
      if (!leaveNow(confirmRef.current, () => { if (navigationType === "traverse" && destination.key) navigation.traverseTo(destination.key); else navigation.navigate(destination.url); })) event.preventDefault();
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", click, true);
    document.addEventListener("submit", submit, true);
    navigation?.addEventListener("navigate", navigate);
    return () => { window.removeEventListener("beforeunload", beforeUnload); document.removeEventListener("click", click, true); document.removeEventListener("submit", submit, true); navigation?.removeEventListener("navigate", navigate); };
  }, []);
}

type Fields = Record<string, string>;
export function issueFields(issues: unknown): Fields {
  const fields: Fields = {};
  if (Array.isArray(issues)) for (const issue of issues) {
    if (issue && typeof issue === "object" && "path" in issue && "message" in issue) fields[Array.isArray(issue.path) ? issue.path.join(".") : String(issue.path)] = String(issue.message);
  }
  else if (issues && typeof issues === "object") {
    const source = "fieldErrors" in issues ? issues.fieldErrors : issues;
    if (source && typeof source === "object") for (const [name, messages] of Object.entries(source)) fields[name] = Array.isArray(messages) ? messages.join(" ") : String(messages);
  }
  return fields;
}
const FieldErrors = createContext<Fields>({});
/** A form that isn't an `Editor` gives its fields the API's issues by path (`Field`'s `name`). */
export const FieldErrorsProvider = FieldErrors.Provider;
export function Field({ name, label, children, hint, hiddenPrefix, hiddenSuffix, width = "full" }: { name: string; label: string; children: (props: { id: string; "aria-invalid": boolean; "aria-describedby"?: string }) => ReactNode; hint?: string; hiddenPrefix?: string; hiddenSuffix?: string; width?: "full" | "short" | "medium" }) {
  const id = useId();
  const error = useContext(FieldErrors)[name];
  const described = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;
  const control = children({ id, "aria-invalid": !!error, "aria-describedby": described });
  // A native control is described by the library's Field itself; anything else carries the ids it was handed.
  const native = isValidElement(control) && typeof control.type === "string" && ["input", "select", "textarea"].includes(control.type);
  return <LibraryField id={id} className={width === "full" ? styles.field : styles[width]} error={error} hint={hint}
    label={<>{hiddenPrefix && <VisuallyHidden>{hiddenPrefix} </VisuallyHidden>}<span className={hiddenPrefix ? styles.capitalize : undefined}>{label}</span>{hiddenSuffix && <VisuallyHidden> {hiddenSuffix}</VisuallyHidden>}</>}>
    {native ? cloneElement(control as ReactElement<{ "aria-describedby"?: string }>, { "aria-describedby": undefined }) : control}
  </LibraryField>;
}
function useEditor<T>(initial: T, save: (draft: T) => Promise<T>, done: (value: T) => void, title: string, savedLabel?: string | null) {
  const [draft, setDraft] = useState(initial);
  const [baseline, setBaseline] = useState(initial);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const answer = `saved${useId()}`;
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  useDirty(dirty);
  const errors = error instanceof ApiError ? issueFields(error.issues) : {};
  const refusal = useRef<HTMLDivElement>(null);
  useEffect(() => { if (error) refusal.current?.focus(); }, [error]);
  const submit = async (event: FormEvent) => {
    event.preventDefault(); if (lock.current) return; lock.current = true; setBusy(true); setError(null); dismissToast(answer);
    try {
      const result = await save(draft); setDraft(result); setBaseline(result); done(result);
      if (savedLabel !== null) toast(savedLabel ?? `${title} saved.`, { tone: "success", id: answer });
    }
    catch (failure) { setError(failure); toastFailure(`${title}: not saved`, failure); }
    finally { lock.current = false; setBusy(false); }
  };
  const change: Dispatch<SetStateAction<T>> = value => { setError(null); setDraft(value); };
  const refused = !!error && <div className={styles.refusal}><Feedback ref={refusal} error={error} />
    {Object.keys(errors).length > 0 && <ul className={styles.issues}>{Object.entries(errors).map(([name, message]) => <li key={name}>{message}</li>)}</ul>}</div>;
  return { draft, change, dirty, busy, errors, refused, submit };
}

export function Editor<T>({ id, initial, save, children, title, onSaved, savedLabel, description, submitLabel = "Save", submitName, aside, heading, className, extraActions, allowUnchanged = false, actions }: {
  id?: string;
  initial: T; save: (draft: T) => Promise<T>; children: (draft: T, setDraft: Dispatch<SetStateAction<T>>) => ReactNode; title: string; onSaved?: (value: T) => void;
  /**
   * The success toast's words; "<title> saved." unless given. `null`: the save posts its own (its words depend on the
   * answer).
   */
  savedLabel?: string | null;
  description?: ReactNode; submitLabel?: string;
  aside?: (draft: T) => ReactNode;
  heading?: ReactNode; className?: string;
  extraActions?: ReactNode | ((dirty: boolean) => ReactNode);
  submitName?: string;
  /** Save works before anything is changed: the defaults on screen are themselves the choice (a list's first Save). */
  allowUnchanged?: boolean;
  actions?: ReactNode;
}) {
  const form = useEditor(initial, save, value => onSaved?.(value), title, savedLabel);
  return <form id={id} aria-label={title} className={className} onSubmit={form.submit}><SettingsSection title={heading ?? title} description={description} actions={actions}>
    <div className={aside ? styles.withAside : undefined}>
      <FieldErrors.Provider value={form.errors}><fieldset disabled={form.busy} className={styles.fields}>{children(form.draft, form.change)}</fieldset></FieldErrors.Provider>
      {aside && <div className={styles.aside}>{aside(form.draft)}</div>}
    </div>
    {form.refused}
    <FormActions className={styles.actions}><span role="status" className={styles.saveState} data-dirty={form.dirty || undefined}>{form.dirty ? "Unsaved changes" : ""}</span>{typeof extraActions === "function" ? extraActions(form.dirty) : extraActions}<button className="fx-btn fx-btn-primary" disabled={form.busy || !(form.dirty || allowUnchanged)} aria-label={submitName && !form.busy ? submitName : undefined}>{form.busy ? "Saving…" : submitLabel}</button></FormActions>
  </SettingsSection></form>;
}

export function EditorDialog<T>({ open, onClose, title, description, initial, save, children, submitLabel = "Save", savedLabel, onSaved, size = "md", extraActions }: {
  open: boolean; onClose: () => void; title: string; description?: ReactNode; initial: T; save: (draft: T) => Promise<T>;
  children: (draft: T, setDraft: Dispatch<SetStateAction<T>>) => ReactNode; submitLabel?: string; savedLabel?: string | null; onSaved?: (value: T) => void;
  size?: "sm" | "md" | "lg" | "xl";
  extraActions?: ReactNode;
}) {
  const confirm = useConfirm();
  const dirty = useRef(false);
  const close = async () => {
    if (dirty.current && !(await confirm({ title: "Close without saving?", message: "Your changes in this window will be lost.", confirmLabel: "Close", cancelLabel: "Keep editing", tone: "danger" }).catch(() => false))) return;
    onClose();
  };
  return <Dialog open={open} onOpenChange={next => { if (!next) void close(); }}>
    <DialogContent size={size} closeLabel="Close">
      <DialogTitle>{title}</DialogTitle>
      {description != null && <DialogDescription>{description}</DialogDescription>}
      {open && <DialogForm title={title} initial={initial} save={save} savedLabel={savedLabel} submitLabel={submitLabel} extraActions={extraActions} dirtyRef={dirty}
        onDone={value => { dirty.current = false; onSaved?.(value); onClose(); }} onCancel={() => void close()}>{children}</DialogForm>}
    </DialogContent>
  </Dialog>;
}
function DialogForm<T>({ title, initial, save, savedLabel, submitLabel, extraActions, dirtyRef, onDone, onCancel, children }: {
  title: string; initial: T; save: (draft: T) => Promise<T>; savedLabel?: string | null; submitLabel: string; extraActions?: ReactNode;
  dirtyRef: { current: boolean }; onDone: (value: T) => void; onCancel: () => void; children: (draft: T, setDraft: Dispatch<SetStateAction<T>>) => ReactNode;
}) {
  const form = useEditor(initial, save, onDone, title, savedLabel);
  dirtyRef.current = form.dirty;
  return <form aria-label={title} onSubmit={form.submit} className={styles.dialogForm}>
    <FieldErrors.Provider value={form.errors}><fieldset disabled={form.busy} className={styles.fields}>{children(form.draft, form.change)}</fieldset></FieldErrors.Provider>
    {form.refused}
    <DialogFooter className={styles.dialogFoot}>{extraActions}<span role="status" className={styles.saveState} data-dirty={form.dirty || undefined}>{form.dirty ? "Unsaved changes" : ""}</span>
      <button type="button" className="fx-btn" onClick={onCancel}>Cancel</button>
      <button className="fx-btn fx-btn-primary" disabled={form.busy || !form.dirty}>{form.busy ? "Saving…" : submitLabel}</button></DialogFooter>
  </form>;
}
