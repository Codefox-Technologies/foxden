"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  collectBugReportContext,
  installBugReportTracking,
  type BugReportContext,
  // Extensionless on purpose. A `.js` specifier pointing at a file that only
  // exists as `.ts` typechecks under `moduleResolution: bundler` and resolves
  // under NO bundler — the trap `packages/shared`'s AGENTS.md documents, which
  // went unnoticed there until the first value import broke a build. A `.ts`
  // specifier needs `allowImportingTsExtensions`, which not every consumer
  // sets. Extensionless is the one form all five products' bundlers agree on.
} from "./bug-report-context";
import {
  SubmitChordHint,
  SUBMIT_CHORD_ARIA,
  useChordFormSubmit,
} from "./submit-chord";

/**
 * The suite's bug-report button and its dialog — one component, five products.
 *
 * **Why this is shared and the rail's siblings are.** Every product in the den
 * and the machine family needs the same three things from a bug report: the
 * paragraph somebody typed, a severity, and a screenshot; and every one of them
 * needs the same context attached without asking for it. Five copies of that
 * would be five dialogs that ask slightly different questions, which is five
 * shapes of ticket arriving in one triage queue.
 *
 * It renders against `css/bug-report.css` and nothing else — no icon package,
 * no dialog primitive, no toast — because the five products between them have
 * three different dialog primitives, two toast implementations and two icon
 * sets. Chrome icons are inline 1.5px strokes, the same choice `Rail.tsx` made.
 *
 * The modal is a native `<dialog>` opened with `showModal()`, not a portal.
 * The top layer is above every stacking context on the page, so nothing an
 * enclosing rail does — `overflow: hidden`, a transform on a sliding drawer, a
 * z-index somebody picked in 2024 — can clip it or re-anchor it; and the
 * browser owns the focus trap and the inert background, which is the half of a
 * modal that gets reimplemented and gets subtly wrong. It also means this file
 * imports no `react-dom`, which two of the five products do not have types for.
 *
 * **The dialog never talks to Pulse.** It posts to `endpoint` on the product's
 * OWN origin, under the product's own session cookie; that route signs the
 * report and forwards it. A shared secret shipped to a browser is not a shared
 * secret, and this is the component that would have shipped it.
 *
 * One field, on purpose: a form asking for a title, steps to reproduce and an
 * expected-versus-actual is a form nobody fills in. The title is derived from
 * the first line server-side (`titleFromDescription`), and everything else is
 * read off the session by `bug-report-context.ts`.
 */

/* ---------------------------------------------------------------- icons -- */

const svg = (children: ReactNode, size = 16) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    stroke="currentColor"
    strokeWidth={1.6}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    {children}
  </svg>
);

const IconBug = (size = 16) =>
  svg(
    <>
      <path d="M8 2v1.5a4 4 0 0 0 8 0V2" />
      <rect x="8" y="6" width="8" height="12" rx="4" />
      <path d="M8 10H4m16 0h-4M8 14H5m16 0h-3M9.5 18.5 8 21m6.5-2.5L16 21" />
    </>,
    size,
  );

const IconSpark = (size = 16) =>
  svg(
    <>
      <path d="M12 3v3m0 12v3M5.6 5.6l2.1 2.1m8.6 8.6 2.1 2.1M3 12h3m12 0h3M5.6 18.4l2.1-2.1m8.6-8.6 2.1-2.1" />
      <circle cx="12" cy="12" r="3.2" />
    </>,
    size,
  );

const IconClose = svg(<path d="M18 6 6 18M6 6l12 12" />, 16);
const IconImage = svg(
  <>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <circle cx="8.5" cy="9.5" r="1.5" />
    <path d="m21 15-4.5-4.5L7 20" />
  </>,
  16,
);
const IconLoader = svg(<path d="M12 3a9 9 0 1 0 9 9" />, 16);
const IconSend = svg(<path d="M4 12 20 4l-8 16-2-6-6-2Z" />, 14);
const IconTick = (
  <svg viewBox="0 0 24 24" width={22} height={22} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </svg>
);
const IconRemove = svg(<path d="M18 6 6 18M6 6l12 12" />, 11);

/* ------------------------------------------------------------- vocabulary -- */

export type BugKind = "bug" | "feature";
export type BugSeverity = "low" | "medium" | "high" | "critical";

const KINDS: { value: BugKind; label: string; title: string; blurb: string; prompt: string; placeholder: string }[] = [
  {
    value: "bug",
    label: "Something broke",
    title: "Report a bug",
    blurb: "The page, the browser and your last few actions come along automatically.",
    prompt: "What happened?",
    placeholder: "What you did, what you expected, what happened instead…",
  },
  {
    value: "feature",
    label: "An idea",
    title: "Suggest something",
    blurb: "What would make this easier? The screen you are on comes along automatically.",
    prompt: "What would you like?",
    placeholder: "What you need, and what it would let you stop doing by hand…",
  },
];

const SEVERITIES: { value: BugSeverity; label: string }[] = [
  { value: "low", label: "Minor" },
  { value: "medium", label: "Annoying" },
  { value: "high", label: "Blocking" },
  { value: "critical", label: "Critical" },
];

/** Must agree with `BUG_IMAGE_MAX_BYTES` in the shared contract. */
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_SHOTS = 3;
/** The field's own cap. `maxLength` enforces it by silently refusing the next
 *  keystroke, so the counter below is what makes that refusal legible. */
const MAX_CHARS = 5000;
/** How close to the cap the counter appears. Far enough out to be a warning
 *  rather than a surprise; not so far that it is on screen for a normal report. */
const COUNTER_FROM = 500;
const ALLOWED = ["image/png", "image/jpeg", "image/gif", "image/webp"];

interface Shot {
  id: string;
  filename: string;
  contentType: string;
  contentBase64: string;
  preview: string;
}

/* ----------------------------------------------------------------- props -- */

export interface BugReportButtonProps {
  /** The row's text. Left as a prop because Fennec is localised. */
  label?: string;
  /** Collapsed rail: the label goes, the mark stays. */
  compact?: boolean;
  /** The product's own name for the current screen ("Deals"). */
  route?: string | null;
  /** The relay route on THIS product's origin. */
  endpoint?: string;
  /** Pin the palette. Dark-only consoles pass `"dark"`. */
  theme?: "auto" | "light" | "dark";
}

/** Opens the product bug-report dialog from a full or collapsed rail row. */
export function BugReportButton({
  label = "Report a bug",
  compact = false,
  route = null,
  endpoint = "/api/bug-report",
  theme = "auto",
}: BugReportButtonProps) {
  const [open, setOpen] = useState(false);

  // Recording starts when the shell mounts, not when the dialog opens — by the
  // time somebody reaches for this button the interesting requests have
  // already happened. Idempotent; see bug-report-context.ts.
  useEffect(() => installBugReportTracking(), []);

  return (
    <>
      <button
        type="button"
        className="fxbug fxbug-trigger"
        data-fxbug-compact={compact ? "true" : undefined}
        data-fxbug-theme={theme === "auto" ? undefined : theme}
        onClick={() => setOpen(true)}
        title={compact ? label : undefined}
      >
        <span className="fxbug-trigger-mark">
          <span className="fxbug-trigger-icon" style={{ display: "flex" }}>
            {IconBug(14)}
          </span>
        </span>
        <span className="fxbug-trigger-label">{label}</span>
      </button>
      {open && (
        <BugReportDialog
          onClose={() => setOpen(false)}
          route={route}
          endpoint={endpoint}
          theme={theme}
        />
      )}
    </>
  );
}

export interface BugReportDialogProps {
  /** Called when the dialog is dismissed. */
  onClose: () => void;
  /** Product screen name included in report context; defaults to null. */
  route?: string | null;
  /** Relay URL on the current product origin; defaults to "/api/bug-report". */
  endpoint?: string;
  /** Dialog palette preference; defaults to "auto". */
  theme?: "auto" | "light" | "dark";
}

/* ---------------------------------------------------------------- dialog -- */

/** Collects a bug report or feature request and sends it through the current product relay. */
export function BugReportDialog({
  onClose,
  route = null,
  endpoint = "/api/bug-report",
  theme = "auto",
}: BugReportDialogProps) {
  const [kind, setKind] = useState<BugKind>("bug");
  const [severity, setSeverity] = useState<BugSeverity>("medium");
  const [description, setDescription] = useState("");
  const [shots, setShots] = useState<Shot[]>([]);
  const [dragging, setDragging] = useState(false);
  const [reading, setReading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentRef, setSentRef] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  /** The live list, for the two places a stale closure would be wrong: the
   *  room-left check inside an async read, and the unmount cleanup below. */
  const shotsRef = useRef<Shot[]>([]);
  const closeTimer = useRef<number | undefined>(undefined);
  const titleId = useId();
  const errorId = useId();

  const kindMeta = KINDS.find((k) => k.value === kind) ?? KINDS[0]!;
  const busy = sending || reading;
  // Cmd/Ctrl+Enter, bound on the form below so it fires from the severity row
  // and the dropzone too, not only from the field.
  const onChordKeyDown = useChordFormSubmit(!busy);
  const left = MAX_CHARS - description.length;

  /**
   * Dismissal, refused while the report is in flight.
   *
   * Escape and a backdrop press both reach this, and both are things a person
   * does absently in the two seconds a POST takes. Closing there unmounts the
   * dialog mid-request: the report may well have been filed, and the reporter
   * is never told which. Waiting for `sending` to settle costs them a moment
   * and is the only answer that cannot lose a ticket.
   */
  const dismiss = useCallback(() => {
    if (sending) return;
    onClose();
  }, [sending, onClose]);

  // Opened imperatively: `showModal()` is what puts the element in the top
  // layer, traps focus and makes the rest of the page inert. The `open`
  // ATTRIBUTE does none of that — a <dialog open> is just a visible box.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    // Focus starts in the one field the reporter is here to fill in, rather
    // than on the first control the browser happens to reach.
    const id = requestAnimationFrame(() => textareaRef.current?.focus());
    return () => {
      cancelAnimationFrame(id);
      if (dialog.open) dialog.close();
    };
  }, []);

  // The page behind a modal must not scroll — showModal makes it inert, not
  // unscrollable, and a wheel over the backdrop otherwise moves the app the
  // reporter is trying to describe.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  // Object URLs are a document-lifetime leak until they are revoked, and the
  // dialog is unmounted rather than hidden when it closes.
  //
  // Through the ref, not through `shots`: an unmount-only effect closes over
  // the state as it was on the FIRST render, which is the empty list — so the
  // obvious version of this revokes nothing at all and leaks every screenshot
  // anyone ever attached. Revoking on every change is the other wrong answer;
  // it kills the preview of a shot still on screen.
  useEffect(() => {
    return () => {
      for (const shot of shotsRef.current) URL.revokeObjectURL(shot.preview);
      if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current);
    };
  }, []);

  /**
   * Read, validate and keep a batch of files.
   *
   * Reading is async, so the room left is counted against `shotsRef` — the
   * live list — rather than against `shots`, which is whatever this closure
   * captured when it was created. Two files pasted at once would otherwise
   * both see the same "room for two" and land as three.
   *
   * A bad file is skipped and named, not fatal: dragging four screenshots in
   * because one of them is the interesting one should keep the three that are
   * fine.
   */
  const addFiles = useCallback(async (files: File[]) => {
    setError(null);
    setReading(true);
    try {
      for (const file of files) {
        if (shotsRef.current.length >= MAX_SHOTS) {
          setError(`Up to ${MAX_SHOTS} screenshots.`);
          break;
        }
        if (!ALLOWED.includes(file.type)) {
          setError(`${file.name || "That file"} is not a PNG, JPEG, GIF or WEBP.`);
          continue;
        }
        if (file.size > MAX_BYTES) {
          setError(`${file.name || "That file"} is over 4 MB.`);
          continue;
        }
        const contentBase64 = await readAsBase64(file);
        setShots((current) => {
          if (current.length >= MAX_SHOTS) return current;
          const next = [
            ...current,
            {
              id: `${Date.now()}-${current.length}`,
              filename: file.name || `screenshot-${Date.now()}.png`,
              contentType: file.type,
              contentBase64,
              preview: URL.createObjectURL(file),
            },
          ];
          shotsRef.current = next;
          return next;
        });
      }
    } catch {
      setError("That screenshot could not be read.");
    } finally {
      setReading(false);
    }
  }, []);

  const removeShot = useCallback((id: string) => {
    setShots((current) => {
      const going = current.find((s) => s.id === id);
      if (going) URL.revokeObjectURL(going.preview);
      const next = current.filter((s) => s.id !== id);
      shotsRef.current = next;
      return next;
    });
  }, []);

  /**
   * Paste is the fastest way to attach a screenshot and the reason there is no
   * "capture the page" button: every OS already has a shortcut that puts a
   * region of the screen on the clipboard, and this catches it. A text paste
   * carries no image items and falls through to the field unchanged.
   */
  const onPaste = useCallback(
    (e: React.ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const images: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) images.push(file);
        }
      }
      if (images.length > 0) {
        e.preventDefault();
        void addFiles(images);
      }
    },
    [addFiles],
  );

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (description.trim().length < 10) {
      setError("A sentence or two, so somebody can act on it.");
      textareaRef.current?.focus();
      return;
    }
    setError(null);
    setSending(true);
    try {
      const context: BugReportContext = collectBugReportContext(route);
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          kind,
          severity,
          description: description.trim(),
          context,
          screenshots: shots.map(({ filename, contentType, contentBase64 }) => ({
            filename,
            contentType,
            contentBase64,
          })),
        }),
      });
      if (!response.ok) {
        // Never the response body verbatim: it is an upstream error string and
        // this is a dialog, not a log.
        setError(
          response.status === 503
            ? "Bug reporting is not configured on this deployment."
            : "That did not send. Try again in a moment.",
        );
        return;
      }
      const filed = (await response.json().catch(() => ({}))) as { ref?: string };
      setSentRef(filed.ref ?? "");
      // Long enough to read the ref, short enough not to need dismissing. Held
      // so the unmount effect can cancel it — a parent that closes the shell
      // first would otherwise be called back after this component is gone.
      closeTimer.current = window.setTimeout(onClose, 2200);
    } catch {
      setError("That did not send. Check your connection and try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="fxbug fxbug-dialog"
      data-fxbug-theme={theme === "auto" ? undefined : theme}
      aria-labelledby={titleId}
      onCancel={(e) => {
        // Escape. Prevented so the close goes through our own handler and the
        // parent's `open` state cannot drift from the element's.
        e.preventDefault();
        dismiss();
      }}
      onMouseDown={(e) => {
        // A click on the backdrop targets the dialog element itself; a click
        // anywhere inside targets a descendant. Only a press that STARTS there
        // closes, or a selection dragged out of the textarea would dismiss the
        // dialog and take the paragraph with it.
        if (e.target === e.currentTarget) dismiss();
      }}
    >
      <div className="fxbug-card" onPaste={onPaste}>
        <div className="fxbug-stripe" />

        {sentRef !== null ? (
          <div className="fxbug-sent">
            <span className="fxbug-sent-mark">{IconTick}</span>
            <span className="fxbug-sent-ref">{sentRef ? `Filed as ${sentRef}` : "Report filed"}</span>
            <p className="fxbug-sent-note">Thanks, it is in the triage queue.</p>
          </div>
        ) : (
          <form onSubmit={submit} onKeyDown={onChordKeyDown} style={{ display: "contents" }}>
            <div className="fxbug-head" data-fxbug-kind={kind}>
              <span className="fxbug-head-mark">{kind === "bug" ? IconBug(17) : IconSpark(17)}</span>
              <div style={{ minWidth: 0 }}>
                <h2 className="fxbug-title" id={titleId}>
                  {kindMeta.title}
                </h2>
                <p className="fxbug-subtitle">{kindMeta.blurb}</p>
              </div>
              <button
                type="button"
                className="fxbug-close"
                onClick={dismiss}
                disabled={sending}
                aria-label="Close"
              >
                {IconClose}
              </button>
            </div>

            <div className="fxbug-body">
              <div>
                <span className="fxbug-field-label">Kind</span>
                <div
                  className="fxbug-segments"
                  data-fxbug-index={kind === "bug" ? "0" : "1"}
                  role="group"
                  aria-label="What kind of report"
                >
                  <span className="fxbug-segments-indicator" aria-hidden />
                  {KINDS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className="fxbug-segment"
                      aria-pressed={kind === option.value}
                      onClick={() => setKind(option.value)}
                    >
                      {option.value === "bug" ? IconBug(14) : IconSpark(14)}
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="fxbug-field-head">
                  <label className="fxbug-field-label" htmlFor={`${titleId}-text`}>
                    {kindMeta.prompt}
                  </label>
                  {/* Silent until the cap is in sight: `maxLength` stops the
                      next keystroke without saying so, and a reporter who has
                      typed 5000 characters deserves to know why the field went
                      dead rather than to lose the rest of the sentence. */}
                  {left <= COUNTER_FROM && (
                    <span className="fxbug-hint" data-fxbug-spent={left <= 0 ? "true" : undefined}>
                      {left} left
                    </span>
                  )}
                </div>
                <textarea
                  ref={textareaRef}
                  id={`${titleId}-text`}
                  className="fxbug-textarea"
                  placeholder={kindMeta.placeholder}
                  value={description}
                  maxLength={MAX_CHARS}
                  aria-invalid={error !== null && description.trim().length < 10}
                  aria-describedby={error ? errorId : undefined}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>

              <div>
                <span className="fxbug-field-label">How much is it hurting?</span>
                <div className="fxbug-severities" role="group" aria-label="Severity">
                  {SEVERITIES.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className="fxbug-severity"
                      data-fxbug-severity={option.value}
                      aria-pressed={severity === option.value}
                      onClick={() => setSeverity(option.value)}
                    >
                      <span className="fxbug-severity-dot" aria-hidden />
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="fxbug-field-head">
                  <span className="fxbug-field-label">Screenshots</span>
                  <span className="fxbug-hint">
                    {shots.length}/{MAX_SHOTS}
                  </span>
                </div>
                <button
                  type="button"
                  className="fxbug-dropzone"
                  data-fxbug-dragging={dragging ? "true" : undefined}
                  disabled={shots.length >= MAX_SHOTS}
                  onClick={() => fileRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragging(false);
                    if (e.dataTransfer.files.length > 0) void addFiles(Array.from(e.dataTransfer.files));
                  }}
                >
                  <span className={reading ? "fxbug-spin" : undefined} style={{ display: "flex" }}>
                    {reading ? IconLoader : IconImage}
                  </span>
                  {reading ? "Reading…" : "Drop one here, paste it, or click to pick"}
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept={ALLOWED.join(",")}
                  multiple
                  hidden
                  onChange={(e) => {
                    if (e.target.files) void addFiles(Array.from(e.target.files));
                    e.target.value = "";
                  }}
                />
                {shots.length > 0 && (
                  <div className="fxbug-thumbs">
                    {shots.map((shot) => (
                      <span key={shot.id} className="fxbug-thumb">
                        <img src={shot.preview} alt={shot.filename} />
                        <button
                          type="button"
                          className="fxbug-thumb-remove"
                          aria-label={`Remove ${shot.filename}`}
                          onClick={() => removeShot(shot.id)}
                        >
                          {IconRemove}
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {error && (
                <p className="fxbug-error" id={errorId} role="alert">
                  {error}
                </p>
              )}
            </div>

            <div className="fxbug-foot">
              <span className="fxbug-foot-note">Page, browser and your last few actions are attached.</span>
              <div className="fxbug-actions">
                <button
                  type="button"
                  className="fxbug-btn fxbug-btn-quiet"
                  onClick={dismiss}
                  disabled={sending}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="fxbug-btn fxbug-btn-primary"
                  disabled={busy}
                  // The badge below is `aria-hidden`, so this is where the
                  // shortcut is announced. Both modifiers, because both work.
                  aria-keyshortcuts={SUBMIT_CHORD_ARIA}
                >
                  <span className={sending ? "fxbug-spin" : undefined} style={{ display: "flex" }}>
                    {sending ? IconLoader : IconSend}
                  </span>
                  {sending ? "Sending" : "Send"}
                  {!sending && <SubmitChordHint className="fxbug-kbd" />}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );
}

/** `FileReader` gives `data:<type>;base64,<payload>`; the wire wants the payload. */
function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}
