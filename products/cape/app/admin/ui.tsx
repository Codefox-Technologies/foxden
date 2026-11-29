"use client";

import { cloneElement, createContext, isValidElement, useContext, useEffect, useId, useRef, useState, useCallback, type ReactNode, type ReactElement, type Ref, type Dispatch, type SetStateAction } from "react";
import styles from "./Admin.module.css";
import { adminRefusal } from "./refusals";
import { Loading as SkeletonStatus, SkeletonCard, SkeletonText } from "@/packages/brand/react/Skeleton";
import { Alert } from "@/packages/brand/react/Notice";
import { Field as LibraryField, FormActions } from "@/packages/brand/react/Form";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { VisuallyHidden } from "@/packages/brand/react/Spinner";
import { LoadFailed } from "../components/States";
import { useConfirm, type Confirm } from "@/packages/brand/react/Dialog";
import { dismissToast, toast } from "@/packages/brand/react/Toaster";

export class ApiError extends Error {
  /** `body`: the whole refusal (stage 8b-2: a 409's `inFlight` count and `message`). Words: `./refusals` (review F5, I6). */
  constructor(public status: number, public code: string, public issues: unknown, public body: Record<string, unknown> = {}) {
    super(adminRefusal(status, code, body));
  }
}
export async function request<T>(url: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { method, credentials: "same-origin", cache: "no-store", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000), ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  // Review F5 (I6): a proxy's page (not JSON) is a failure of the request, worded by its status.
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) throw new ApiError(response.ok ? 502 : response.status, data?.code, data?.issues, data ?? {});
  return data;
}
export function errorMessage(error: unknown) {
  return error instanceof ApiError ? error.message : "Connection lost or request timed out. Refresh to check the saved state before retrying.";
}
/** CC-32: an action that failed, as the den toast: `title` in the action's own words, the reason in Cape's (`words`: a
 *  screen's own refusal words where it has them, Provider's or a campaign's). Not the library's `toastError`, which
 *  would say "signal timed out" for `request`'s timeout. A form's refusal stays under its fields instead. */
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
/** What went wrong, in words; signed out, the way back in. */
function refusalWords(error: unknown) {
  return <>{errorMessage(error)}{error instanceof ApiError && error.status === 401 && <> <a href="/login">Sign in</a></>}</>;
}
/** A refusal, where it happened (G7): the library's danger alert, which `Editor` focuses. */
export function Feedback({ error, ref }: { error: unknown; ref?: Ref<HTMLDivElement> }) {
  if (!error) return null;
  return <Alert ref={ref} tone="danger" live="assertive">{refusalWords(error)}</Alert>;
}
/** The wait as the screen's shape (announced once), then — the read refused — what went wrong and Try again. `shape`:
 * "page" — two section cards, for a screen with nothing yet; "inline" — a few lines, inside a section already drawn.
 * `message`: a screen's own words for the refusal (Provider's), in place of the shared admin words. */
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
/** Stage 8b-2: a form that isn't an `Editor` gives its fields the API's issues by path (`Field`'s `name`). */
export const FieldErrorsProvider = FieldErrors.Provider;
/** A labelled control: the library's `Field`, its error read from the form's refusal by `name`. `hiddenPrefix` and
 * `hiddenSuffix` are read by assistive tech but not drawn (a schedule row shows "opens" beside "Monday" and is
 * announced "Monday opens"). `width` caps a short value's field. */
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
export function Editor<T>({ id, initial, save, children, title, onSaved, savedLabel, description, submitLabel = "Save", submitName, aside, heading, className, extraActions }: {
  /** The form's id, for a link to this section (Calling's "#where"). */
  id?: string;
  initial: T; save: (draft: T) => Promise<T>; children: (draft: T, setDraft: Dispatch<SetStateAction<T>>) => ReactNode; title: string; onSaved?: (value: T) => void;
  /** CC-32: the success toast's words; "<title> saved." unless given. `null`: the save posts its own (its words depend on the answer). */
  savedLabel?: string | null;
  /** One line under the heading saying what the section changes. */
  description?: ReactNode; submitLabel?: string;
  /** Drawn beside the fields on wide screens (the Numbers offer-card preview). */
  aside?: (draft: T) => ReactNode;
  /** The section's visible title in place of `title`; the form keeps `title` as its accessible name. */
  heading?: ReactNode; className?: string;
  /** Review F5 (M8): drawn after Save; a function is told whether the form has unsaved changes. */
  extraActions?: ReactNode | ((dirty: boolean) => ReactNode);
  /** Review F5 (M8): Save's accessible name where several forms share a page (Users: "Save agent@…"). */
  submitName?: string;
}) {
  const [draft, setDraft] = useState(initial);
  const [baseline, setBaseline] = useState(initial);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  // One toast per form: pressing Save again takes the last answer away first, as the inline "Saved." used to go.
  const answer = `saved${useId()}`;
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  useDirty(dirty);
  const errors = error instanceof ApiError ? issueFields(error.issues) : {};
  const refusal = useRef<HTMLDivElement>(null);
  useEffect(() => { if (error) refusal.current?.focus(); }, [error]);
  return <form id={id} aria-label={title} className={className} onSubmit={async event => {
    event.preventDefault(); if (lock.current) return; lock.current = true; setBusy(true); setError(null); dismissToast(answer);
    try {
      const result = await save(draft); setDraft(result); setBaseline(result); onSaved?.(result);
      if (savedLabel !== null) toast(savedLabel ?? `${title} saved.`, { tone: "success", id: answer });
    }
    catch (failure) { setError(failure); }
    finally { lock.current = false; setBusy(false); }
  }}><SettingsSection title={heading ?? title} description={description}>
    <div className={aside ? styles.withAside : undefined}>
      <FieldErrors.Provider value={errors}><fieldset disabled={busy} className={styles.fields}>{children(draft, value => { setError(null); setDraft(value); })}</fieldset></FieldErrors.Provider>
      {aside && <div className={styles.aside}>{aside(draft)}</div>}
    </div>
    {/* The refusal takes the focus (G7); the draft stays as typed. */}
    {!!error && <div className={styles.refusal}><Feedback ref={refusal} error={error} />
      {Object.keys(errors).length > 0 && <ul className={styles.issues}>{Object.entries(errors).map(([name, message]) => <li key={name}>Validation: {message}</li>)}</ul>}</div>}
    <FormActions className={styles.actions}><span role="status" className={styles.saveState} data-dirty={dirty || undefined}>{dirty ? "Unsaved changes" : ""}</span>{typeof extraActions === "function" ? extraActions(dirty) : extraActions}<button className="fx-btn fx-btn-primary" disabled={busy || !dirty} aria-label={submitName && !busy ? submitName : undefined}>{busy ? "Saving…" : submitLabel}</button></FormActions>
  </SettingsSection></form>;
}
