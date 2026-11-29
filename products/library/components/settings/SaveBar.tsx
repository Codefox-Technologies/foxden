"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { SubmitButton, type ActionMessage } from "@/packages/brand/react/ActionForm";
import { Button } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { FormActions } from "@/packages/brand/react/FormLayout";

/** A form's fields as one string, in order: what it would post now. A file counts by its name and size. */
function snapshot(form: HTMLFormElement): string {
  return [...new FormData(form)].map(([key, value]) => `${key}=${typeof value === "string" ? value : `${value.name}:${value.size}`}`).join("&");
}

/**
 * Whether a form holds a change that is not saved (Settings' long forms): what it would post now, against what it
 * would have posted when it was drawn or last saved. `bar` goes on an element inside the form; `saved` is called
 * from the form's `onSuccess`, so what was just saved is the new starting point; `discard` puts every field back.
 * `watch` is any state the form's fields follow outside a field's own change (a look picked from a grid of buttons).
 *
 * While there is a change, leaving asks first: a reload or a closed tab by the browser's own question, a link to
 * another page here (the settings menu, the rail) by the suite's confirm. Saving or discarding ends the question.
 */
export function useUnsaved(watch?: unknown) {
  const form = useRef<HTMLFormElement | null>(null);
  const start = useRef<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const confirm = useConfirm();
  const router = useRouter();
  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    // In the capture phase, before Next's own link handler: a plain left click on a link to another page of this site.
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]");
      if (!(link instanceof HTMLAnchorElement) || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      const to = new URL(link.href, window.location.href);
      if (to.origin !== window.location.origin || (to.pathname === window.location.pathname && to.search === window.location.search)) return;
      event.preventDefault();
      event.stopPropagation();
      void confirm({ title: "Leave without saving?", message: "Your changes on this page are not saved. Leave, and they are lost.", confirmLabel: "Leave without saving", tone: "danger" })
        .then((leave) => leave && router.push(`${to.pathname}${to.search}${to.hash}`))
        .catch(() => undefined);
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", click, true);
    };
  }, [dirty, confirm, router]);
  const check = useCallback(() => {
    if (form.current && start.current !== null) setDirty(snapshot(form.current) !== start.current);
  }, []);
  const bar = useCallback(
    (node: HTMLElement | null) => {
      const found = node?.closest("form") ?? null;
      if (found === form.current) return;
      form.current?.removeEventListener("input", check);
      form.current?.removeEventListener("change", check);
      form.current = found;
      if (!found) return;
      start.current = snapshot(found);
      found.addEventListener("input", check);
      found.addEventListener("change", check);
    },
    [check],
  );
  useEffect(check, [check, watch]);
  const saved = useCallback(() => {
    // After the fields have drawn what was saved.
    requestAnimationFrame(() => {
      if (form.current) start.current = snapshot(form.current);
      setDirty(false);
    });
  }, []);
  const discard = useCallback(() => {
    form.current?.reset();
    requestAnimationFrame(check);
  }, [check]);
  return { bar, dirty, saved, discard };
}

/**
 * A long form's Save (Settings): nothing while the form is as it was saved, and the moment a field changes, a bar
 * that stays in reach at the foot of the window, saying there is a change, with Discard beside Save. It is the suite's
 * sticky action row (`FormActions`), so its look is the library's. `always` keeps Save drawn for a form that makes
 * something new, where there is nothing saved to compare with.
 */
export function SaveBar({ unsaved, label = "Save", always = false, onDiscard, children }: {
  unsaved: ReturnType<typeof useUnsaved>;
  label?: ReactNode;
  always?: boolean;
  /** Puts back what the form's fields follow outside the form (state a `reset` does not reach). */
  onDiscard?: () => void;
  children?: ReactNode;
}) {
  const shown = always || unsaved.dirty;
  return (
    <div ref={unsaved.bar} className="lib-save-bar" data-shown={shown || undefined}>
      {shown && (
        <FormActions sticky className="lib-form-save">
          {!always && <span className="fx-hint" role="status">You have changes that are not saved.</span>}
          {children}
          {!always && (
            <Button type="button" variant="ghost" onClick={() => (onDiscard?.(), unsaved.discard())}>
              Discard
            </Button>
          )}
          <SubmitButton className="fx-btn fx-btn-primary" pendingLabel={label}>{label}</SubmitButton>
        </FormActions>
      )}
    </div>
  );
}

/**
 * A form's message where a toast already says what was saved (`toastNotice`): only a refusal is drawn in the form,
 * beside Save, and it takes focus as `ActionForm`'s own line does. Pass it as `renderMessage`, with `messageAt="end"`.
 */
export function refusalOnly(message: ActionMessage): ReactNode {
  return message.tone === "error" ? (
    <p ref={message.ref as RefObject<HTMLParagraphElement>} role="alert" tabIndex={-1} className="fx-error">
      {message.text}
    </p>
  ) : null;
}
