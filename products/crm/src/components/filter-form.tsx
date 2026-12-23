"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useRef, useTransition, type FormEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { cx } from "@/components/ui";

/**
 * A native GET submit is a full navigation that lands at scroll top, so submit goes through
 * `router.push(..., { scroll: false })`. It stays a real form, so it works without JavaScript.
 * The query is built with `FormData`, never a loop that skips empty values: on Leads `status` absent means
 * "default to New" and `status=` means "All".
 * `carry` names query params that are not fields but must survive a submit, drawn as hidden inputs so the
 * no-JavaScript path keeps them too.
 */
/** Forms whose next submit is the search box settling, not a choice. */
const typedSubmits = new WeakSet<HTMLFormElement>();

/**
 * As typing: `FilterForm` replaces the history entry and keeps its busy chrome down. Only the search box
 * calls this; a filter pill's `requestSubmit()` is a choice.
 */
export function submitTyped(form: HTMLFormElement) {
  typedSubmits.add(form);
  form.requestSubmit();
  // The submit event fires synchronously and consumes the mark; a submit the form's own validation refused
  // must not leave it behind.
  typedSubmits.delete(form);
}

export function FilterForm({
  className,
  children,
  action,
  carry,
}: {
  className?: string;
  children: ReactNode;
  /** Defaults to the current path, as a bare form does. */
  action?: string;
  /** Query params to preserve that are not fields of this form. */
  carry?: readonly string[];
}) {
  const t = useTranslations("common");
  const router = useRouter();
  const search = useSearchParams();
  const [pending, start] = useTransition();
  // Whether the submit in flight came from typing: the dim and "Filtering..." would blink under a search
  // that refetches every 180ms.
  const typing = useRef(false);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    const form = event.currentTarget;
    event.preventDefault();
    const query = new URLSearchParams();
    for (const [key, value] of new FormData(form).entries()) {
      if (typeof value === "string") query.append(key, value);
    }
    const path = action ?? window.location.pathname;
    const href = query.toString() ? `${path}?${query.toString()}` : path;
    // Only typing replaces: a history entry per keystroke would make Back walk the word backwards. A pill's
    // pick, Enter and the Filter button each push.
    const typed = typedSubmits.delete(form);
    typing.current = typed;
    start(() => {
      if (typed) router.replace(href, { scroll: false });
      else router.push(href, { scroll: false });
    });
  }

  return (
    <form
      method="get"
      action={action}
      onSubmit={onSubmit}
      aria-busy={pending}
      className={cx(className, pending && !typing.current && "opacity-70 transition-opacity")}
    >
      {carry?.map((name) => {
        const value = search.get(name);
        return value ? <input key={name} type="hidden" name={name} value={value} /> : null;
      })}
      {children}
      {/* Polite, so a screen reader is told without the filter controls losing focus. */}
      <span
        role="status"
        aria-live="polite"
        className={pending && !typing.current ? "text-xs text-muted-foreground" : "sr-only"}
      >
        {pending ? t("filtering") : ""}
      </span>
    </form>
  );
}
