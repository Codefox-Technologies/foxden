"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useRef, useTransition, type FormEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { cx } from "@/components/ui";

/**
 * A list page's filter bar — the same `<form>` as before, minus the jump.
 *
 * Bastian, twice: "server side filters that scrolls up again". Splitting Reports
 * into tabs treated one symptom; this is the cause. Every filter bar in the CRM
 * is a native `method="get"` form, and a native GET submit is a full document
 * navigation: the browser tears the page down, rebuilds it, and lands at scroll
 * top. `scroll={false}` — already on the sortable headings and the reports
 * pills — is a `<Link>` prop and does nothing for a form. So filtering a long
 * list put you back above the list you were filtering, on every submit, on
 * every page.
 *
 * Intercepting submit and routing through `router.push(..., { scroll: false })`
 * keeps the position. It also buys the second half of the complaint: a server
 * round-trip used to have no visible state at all, so a slow filter looked like
 * a dead page. `useTransition` gives us `pending`, and the bar dims and says so.
 *
 * The query string is built from the form's own fields via `FormData`, which
 * follows the same successful-controls rules as a native submit — empty selects
 * are sent, unchecked boxes are not. That distinction is load-bearing on Leads,
 * where `status` absent means "default to New" and `status=` means "All". A
 * hand-rolled "skip empty values" loop would silently break it.
 *
 * The search box submits the bar itself as you type (`SearchInput`, through
 * `submitTyped`), which is why the submit handler splits push from replace and
 * why the busy chrome stands down for a typed submit — see the comments below.
 *
 * It stays a real form with a real `method`/`action`, so it still submits
 * normally with JavaScript off — this only removes the jump, never the
 * function.
 *
 * `carry` names query params that are not form fields but must survive a
 * submit. Only `sort`/`dir` today, and they matter: the sortable headings write
 * them, the filter bar did not carry them, so filtering silently threw away the
 * column you had just sorted by. Rendering them as hidden inputs — rather than
 * appending them in the submit handler — keeps the no-JavaScript path correct
 * too, which is the same reason Reports uses `hiddenParams()`.
 */
/** Forms whose next submit is the search box settling, not a choice. */
const typedSubmits = new WeakSet<HTMLFormElement>();

/**
 * Submit `form` as typing: `FilterForm` replaces the history entry and keeps
 * its busy chrome down. Only the search box calls this. A filter pill's
 * `requestSubmit()` is a choice the reader made, and like the Filter button it
 * pushes and shows "Filtering…" — it used to be taken for typing only because
 * it, too, submits with no submitter.
 */
export function submitTyped(form: HTMLFormElement) {
  typedSubmits.add(form);
  form.requestSubmit();
  // The submit event fires synchronously and consumes the mark; a submit the
  // form's own validation refused never fired, and must not leave it behind.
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
  /** Path to submit to. Defaults to the current path, as a bare form does. */
  action?: string;
  /** Query params to preserve that are not fields of this form. */
  carry?: readonly string[];
}) {
  const t = useTranslations("common");
  const router = useRouter();
  const search = useSearchParams();
  const [pending, start] = useTransition();
  // Whether the submit in flight came from typing rather than a press. The
  // bar's own busy chrome — the dim and the visible "Filtering…" — is right
  // for a press you are waiting on and wrong for a search that refetches
  // every 180ms: it would blink and reflow under the words being typed.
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
    // Only the search box settling as you type (`submitTyped`) replaces:
    // pushing there would put one history entry behind every keystroke, so
    // Back would walk the word backwards a letter at a time instead of
    // returning to the unfiltered list. A pill's pick, Enter and the Filter
    // button are each one deliberate step, and each pushes.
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
      {/* Polite, so a screen reader is told the list is being refetched without
          the filter controls losing focus mid-edit. */}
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
