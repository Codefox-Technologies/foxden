"use client";

import { createContext, useCallback, useContext, useId, type KeyboardEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { DialogContent, DialogDescription, DialogTitle, type DialogContentProps } from "@brand/react/Dialog";
import { isSubmitChord } from "@brand/react/submit-chord";
import { Button } from "./action-form";
import { cn as cx } from "@/lib/utils";
import styles from "./modal.module.css";

/**
 * The inside of every dialog. Every form inside gets: a refused field says why under itself instead of in
 * the browser's bubble, and the first one takes the focus; Cmd/Ctrl+Enter submits from any field.
 */

type ModalRecordValue = { face: ReactNode; name: string };
const RecordContext = createContext<ModalRecordValue | null>(null);
const InModal = createContext(false);

export function ModalRecord({ face, name, children }: ModalRecordValue & { children: ReactNode }) {
  return <RecordContext.Provider value={{ face, name }}>{children}</RecordContext.Provider>;
}

export function useInModal(): boolean {
  return useContext(InModal);
}

const SELECT_TRIGGER = ".fx-select-trigger";

/** A ref callback rather than an effect: the body mounts each time the dialog opens. */
function useInlineValidation(words: { required: string; choose: string }) {
  return useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    // A radio's refusal is its group's, said once under the choices.
    const radio = (el: Element) => el instanceof HTMLInputElement && el.type === "radio";
    const holder = (el: Element) =>
      (radio(el) ? el.closest<HTMLElement>('[role="radiogroup"], fieldset') : null) ??
      el.closest<HTMLElement>(".fx-field, [data-field], label") ??
      el.parentElement;
    const reason = (el: HTMLInputElement) =>
      el.validity.valueMissing && !el.validity.customError
        ? el instanceof HTMLSelectElement || radio(el) ? words.choose : words.required
        : el.validationMessage;
    let focusing = false;
    const onInvalid = (event: Event) => {
      const el = event.target as HTMLInputElement;
      event.preventDefault();
      holder(el)?.setAttribute("data-error", reason(el));
      el.setAttribute("aria-invalid", "true");
      el.setAttribute("aria-description", reason(el));
      if (focusing) return;
      // The form fires one `invalid` per refused field in order: the first takes the focus.
      focusing = true;
      queueMicrotask(() => {
        focusing = false;
        // A searchable select's native element is hidden behind its trigger.
        const trigger = el.previousElementSibling?.matches(SELECT_TRIGGER) ? (el.previousElementSibling as HTMLElement) : null;
        (trigger ?? el).focus();
      });
    };
    const onEdit = (event: Event) => {
      const el = event.target as HTMLInputElement;
      if (!el.validity) return;
      const box = holder(el);
      if (!box?.hasAttribute("data-error")) return;
      if (el.validity.valid) {
        box.removeAttribute("data-error");
        // A picked radio makes its whole group valid.
        for (const field of radio(el) ? box.querySelectorAll(`input[name="${CSS.escape(el.name)}"]`) : [el]) {
          field.removeAttribute("aria-invalid");
          field.removeAttribute("aria-description");
        }
      } else box.setAttribute("data-error", reason(el));
    };
    node.addEventListener("invalid", onInvalid, true);
    node.addEventListener("input", onEdit, true);
    node.addEventListener("change", onEdit, true);
    return () => {
      node.removeEventListener("invalid", onInvalid, true);
      node.removeEventListener("input", onEdit, true);
      node.removeEventListener("change", onEdit, true);
    };
  }, [words.required, words.choose]);
}

/** Sends the form the key was pressed in, unless it is already saving. */
function chordSubmit(event: KeyboardEvent<HTMLDivElement>) {
  if (event.defaultPrevented || !isSubmitChord(event)) return;
  const form = (event.target as Element).closest("form");
  if (!form || form.querySelector('[type="submit"]:disabled')) return;
  event.preventDefault();
  form.requestSubmit();
}

export function ModalContent({
  title,
  description,
  icon,
  record,
  size = "md",
  closeLabel = "Close dialog",
  role,
  dismissible,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  /** By default the page's (`ModalRecord`), `null` for none. */
  record?: ModalRecordValue | null;
  size?: DialogContentProps["size"];
  closeLabel?: string;
  role?: DialogContentProps["role"];
  dismissible?: boolean;
  children: ReactNode;
}) {
  const t = useTranslations("common.modal");
  const page = useContext(RecordContext);
  const shown = record === undefined ? page : record;
  const body = useInlineValidation({ required: t("required"), choose: t("choose") });
  return (
    <DialogContent size={size} closeLabel={closeLabel} role={role} dismissible={dismissible} className={styles.modal}>
      <header className={styles.head}>
        {shown ? <span className={styles.face}>{shown.face}</span> : icon ? <span className={styles.icon} aria-hidden>{icon}</span> : null}
        <div className={styles.headText}>
          {shown ? <p className={styles.eyebrow}>{shown.name}</p> : null}
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </div>
      </header>
      <div ref={body} className={styles.body} onKeyDown={chordSubmit}>
        <InModal.Provider value>{children}</InModal.Provider>
      </div>
    </DialogContent>
  );
}

/** The server's refusal sits over the buttons, so it is read where the next click goes. */
export function ModalFooter({
  label,
  pendingLabel,
  pending,
  error,
  tone,
  extra,
  secondary,
  disabled,
  className,
}: {
  label: ReactNode;
  pendingLabel?: ReactNode;
  /** For a form that saves without `<form action>`; one with it is read from the form. */
  pending?: boolean;
  error?: ReactNode;
  tone?: "danger";
  extra?: ReactNode;
  secondary?: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  const tc = useTranslations("common");
  const inModal = useInModal();
  return (
    <div className={cx(styles.foot, className)} data-modal-foot="">
      {error ? (
        <p role="alert" className={styles.footError}>
          {error}
        </p>
      ) : null}
      <div className={styles.footRow}>
        {extra ? <div className={styles.footExtra}>{extra}</div> : null}
        {inModal ? (
          <button type="button" className="fx-btn fx-btn-ghost" onClick={(event) => event.currentTarget.closest("dialog")?.close()}>
            {tc("cancel")}
          </button>
        ) : null}
        {secondary}
        <Button type="submit" variant={tone === "danger" ? "danger" : "primary"} loading={pending} loadingLabel={pendingLabel ?? tc("saving")} disabled={disabled}>
          {label}
        </Button>
      </div>
    </div>
  );
}

export function FormSection({ title, className, children }: { title: ReactNode; className?: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className={cx(styles.section, className)}>
      <p id={id} className={styles.legend}>
        {title}
      </p>
      {children}
    </div>
  );
}
