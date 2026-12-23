"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale } from "./locale";
import { COPY_MESSAGES, type CopyMessages } from "./messages/copy";

/**
 * The outcome goes in an `aria-live` span: a label change alone is silent to assistive tech. Falls back to a
 * hidden textarea because `navigator.clipboard` is missing over plain HTTP.
 */

export type CopyStatus = "idle" | "copied" | "failed";

/** False when the browser refused. Never throws. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Missing (non-secure context) or denied: try the legacy path.
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;top:0;left:0;opacity:0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

/** The button's label for a status; `words` is messages.copy, and the idle label defaults to its Copy. */
export const copyLabel = (status: CopyStatus, idle?: string, words: Pick<CopyMessages, "copy" | "copied" | "copyFailed"> = COPY_MESSAGES): string =>
  status === "copied" ? words.copied : status === "failed" ? words.copyFailed : idle ?? words.copy;

/** `key` (a row id) lets one hook serve a list: `key === row.id && status === "copied"`. */
export function useCopy() {
  const [state, setState] = useState<{ status: CopyStatus; key?: string }>({ status: "idle" });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = useCallback(async (text: string, key?: string) => {
    const ok = await copyText(text);
    setState({ status: ok ? "copied" : "failed", key });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState({ status: "idle" }), ok ? 2000 : 3000);
    return ok;
  }, []);

  return { status: state.status, key: state.key, copy };
}

/** Copies a string to the clipboard and announces the result in its label. */
export function CopyButton({
  value,
  label: suppliedLabel,
  className = "fx-btn fx-btn-sm",
  icon,
}: {
  /** Exact text written to the clipboard. */
  value: string;
  /** Idle button label; defaults to Copy. */
  label?: string;
  /** Button classes, replacing the default fx-btn fx-btn-sm classes. */
  className?: string;
  /** Renders an optional icon, receiving true while the copy succeeded state is visible. */
  icon?: (copied: boolean) => ReactNode;
}) {
  const { status, copy } = useCopy();
  const m = useLocale().messages.copy;
  const label = suppliedLabel ?? m.copy;
  const copied = status === "copied";
  return (
    <button type="button" className={className} data-copied={copied ? "" : undefined} onClick={() => void copy(value)}>
      {icon?.(copied)}
      <span aria-live="polite" data-idle={copied ? label : undefined}>{copied ? <CopiedFace mark={!icon} words={m} /> : copyLabel(status, label, m)}</span>
    </button>
  );
}

/**
 * "Copied" is laid over the idle label, which holds the width under the kit; without the kit the button just reads
 * "Copied". Never use the `hidden` attribute for a rule to lift: Tailwind's reset hides it with `!important`,
 * leaving an empty button.
 */
function CopiedFace({ mark, words }: { mark: boolean; words: CopyMessages }) {
  return (
    <span className="fx-copy-done">
      {mark && (
        <span className="fx-copy-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="0" height="0" focusable="false"><path d="M20 6 9 17l-5-5" /></svg>
        </span>
      )}
      <span className="fx-copy-word">{copyLabel("copied", undefined, words)}</span>
    </span>
  );
}

/** Selects itself on focus, so copying by hand works where the button cannot. */
export function CopyField({
  value,
  label,
  action,
  buttonClassName,
  icon,
  prose,
  children,
}: {
  /** Exact text displayed by the default field and written to the clipboard. */
  value: string;
  /** Accessible name of the default read-only field; defaults to Copy value. Prose is read as the text it is. */
  label?: string;
  /** The button's idle label. */
  action?: string;
  /** Classes replacing the copy button's default fx-btn fx-btn-sm classes. */
  buttonClassName?: string;
  /** Renders the copy button's optional icon from its copied state. */
  icon?: (copied: boolean) => ReactNode;
  /**
   * Shows the value whole, as wrapping text in the body font, for words a person copies to post or send (a post, a
   * message), instead of the one-line field a token or an address wants. Line breaks are kept.
   */
  prose?: boolean;
  /** Custom value display replacing the default read-only input. */
  children?: ReactNode;
}) {
  const m = useLocale().messages.copy;
  return (
    <div className="fx-copy-field" data-prose={prose ? "" : undefined}>
      {children ??
        (prose ? (
          <p className="fx-copy-value">{value}</p>
        ) : (
          <input
            aria-label={label ?? m.copyValue}
            className="fx-input fx-input-sm fx-copy-value"
            readOnly
            value={value}
            onFocus={(e) => e.currentTarget.select()}
          />
        ))}
      <CopyButton value={value} label={action} className={buttonClassName} icon={icon} />
    </div>
  );
}

/** A secret the server will never hand over again (an API key at creation). */
export function SecretReveal({
  secret,
  note,
  buttonClassName,
}: {
  /** One-time secret displayed in full and copied by the adjacent button. */
  secret: string;
  /** Optional context before the warning to store the secret immediately. */
  note?: ReactNode;
  /** Classes replacing the copy button's default fx-btn fx-btn-sm classes. */
  buttonClassName?: string;
}) {
  const m = useLocale().messages.copy;
  return (
    <div className="fx-secret" role="status">
      <p className="fx-hint">
        {note ? <>{note} </> : null}{m.storeSecret}
      </p>
      <CopyField value={secret} buttonClassName={buttonClassName}>
        <code className="fx-copy-value">{secret}</code>
      </CopyField>
    </div>
  );
}
