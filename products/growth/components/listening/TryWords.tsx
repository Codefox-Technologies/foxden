"use client";

import { Fragment, useRef, useState, useTransition, type ReactNode } from "react";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { SourceMark } from "./ItemFace";
import { tryWordsAction, type TryState } from "@/app/(app)/listening/try-actions";
import { clip } from "@/lib/listening/sources/text";
import { TRY_COPY } from "@/lib/listening/sources/words";
import "./sources.css";

/** A phrase without its quotes, a tag without its #. */
function marked(text: string, terms: readonly string[]): ReactNode {
  const words = terms.map((t) => t.replace(/^["#@]|"$/g, "").trim()).filter((t) => t.length > 1);
  if (!words.length) return text;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "giu");
  return text.split(re).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : <Fragment key={i}>{part}</Fragment>));
}

/** Read from the form's hidden fields (a read-only form's are disabled, and still read). */
function formValues(from: HTMLElement | null) {
  const form = from?.closest(".growth-watch-form")?.querySelector("form");
  const all = (name: string) => (form ? [...form.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)].map((i) => i.value).filter((v) => v.trim()) : []);
  return { terms: all("terms"), ruleOut: all("rule_out"), languages: all("languages") };
}

/** Nothing is kept. */
export function TryWords() {
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<TryState | null>(null);
  const [pending, start] = useTransition();
  const tryNow = () =>
    start(async () => {
      const values = formValues(ref.current);
      if (!values.terms.length) return setState({ error: TRY_COPY.noTerms });
      setState(await answerOf(tryWordsAction(values)));
    });
  return (
    <div ref={ref} className="growth-try" aria-live="polite">
      <div className="growth-try-head">
        <h2 className="growth-try-title">{TRY_COPY.title}</h2>
        <p className="growth-try-line">{TRY_COPY.line}</p>
        <Button size="sm" loading={pending} loadingLabel={TRY_COPY.trying} onClick={tryNow}>
          <Icon name="search" size={14} />
          {state && !("error" in state) ? TRY_COPY.again : TRY_COPY.button}
        </Button>
      </div>
      {state && "error" in state ? <p className="growth-try-error">{state.error}</p> : null}
      {state && !("error" in state) ? (
        <div className="growth-try-result">
          <p className="growth-try-sentence">{state.sentence}</p>
          {state.ruledOut.length ? (
            <p className="growth-try-ruled">
              {state.ruledOut.map((r, i) => (
                <span key={r.phrase}>
                  {i ? ", " : ""}
                  {TRY_COPY.ruledOut(r.phrase, r.n)}
                </span>
              ))}
            </p>
          ) : null}
          {state.failed.length ? <p className="growth-try-error">{state.failed.map(TRY_COPY.failed).join(" ")}</p> : null}
          {state.waited.length ? <p className="growth-try-ruled">{TRY_COPY.notNow(state.waited.join(" and "))}</p> : null}
          {state.matches.length ? (
            <List label={TRY_COPY.matched} variant="dense" className="growth-try-list">
              {state.matches.map((m) => (
                <ListItem
                  key={`${m.source}:${m.url}`}
                  asChild
                  wrap
                  title={m.title ?? m.author ?? m.outlet ?? clip(m.words ?? m.url, 120)}
                  lead={
                    <span className="growth-try-mark" aria-hidden="true">
                      <SourceMark source={m.source} network={null} size="row" />
                    </span>
                  }
                  sub={
                    <span className="growth-try-body">
                      {m.words && m.words !== m.title ? <span className="growth-try-words">{marked(m.words, m.matched)}</span> : null}
                      <span className="growth-try-meta">
                        {m.label}
                        {m.title && (m.author ?? m.outlet) ? `, ${m.author ?? m.outlet}` : ""}
                        {m.publishedAt ? (
                          <>
                            {", "}
                            <LocalTime at={m.publishedAt} format="relative" />
                          </>
                        ) : null}
                        {m.credit ? `, ${m.credit.words}` : ""}
                      </span>
                    </span>
                  }
                >
                  <a href={m.url} target="_blank" rel="nofollow noopener noreferrer" />
                </ListItem>
              ))}
            </List>
          ) : null}
          {Array.from(new Map(state.matches.flatMap(m => m.credit ? [[m.credit.url, m.credit.tryWords ?? m.credit.words] as const] : [])), ([url, words]) =>
            <a key={url} className="growth-try-credit" href={url} target="_blank" rel="noopener noreferrer">{words}</a>
          )}
        </div>
      ) : null}
    </div>
  );
}
