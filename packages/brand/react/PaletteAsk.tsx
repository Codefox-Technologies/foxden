"use client";

import { Fragment, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { suiteHead } from "./AppSwitcher";
import { Button, IconButton } from "./controls";
import { useDialogClose } from "./Dialog";
import { Facts, type FactItem } from "./Frame";
import { Icon, type IconName } from "./icons";
import { Textarea } from "./inputs";
import { useLocale } from "./locale";
import type { PaletteMessages } from "./messages/palette";
import { Prose } from "./Reading";
import { Spinner } from "./Spinner";
import {
  ask,
  askState,
  confirmChange,
  declineChange,
  heardWarm,
  look,
  onAsk,
  openPage,
  QUESTION_MAX,
  rememberAsking,
  reset,
  retry,
  setSharing,
  stop,
  type AskEntry,
  type AskState,
  type AskStep,
} from "./palette-ask";
import type { AskRecord, ChangeCard, ChangeKind } from "./palette-codefox";
import { parseMarkdown, plainAnswer, suiteAddress, type Block, type Inline, type SuiteOrigins } from "./palette-markdown";

/**
 * The assistant in place of the palette's list. The conversation is `palette-ask.ts`'s and outlives this view. A
 * change is a card, and its button is the only thing here that can run one. Escape goes back to the list; the
 * answer goes on.
 */
export function askView(props: AskViewProps) {
  return <AskView {...props} />;
}

export type AskViewProps = {
  /** Text to start the field with: what was typed in the list while an answer was still on its way. */
  draft?: string;
  /** Where each app of this suite answers: the only places a link may go. */
  origins: SuiteOrigins;
  /** The product's own router, for a link into the app this palette is drawn in. */
  navigate: (href: string) => void;
  onExit: () => void;
};

/** Admin has this long to say whether there is an assistant, when a product opened it before the palette had asked. */
const WARM_PATIENCE_MS = 8_000;

function AskView({ draft = "", origins, navigate, onExit }: AskViewProps) {
  const m = useLocale().messages.palette;
  const state = useSyncExternalStore(onAsk, askState, askState);
  const { entries, busy, queued } = state;
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(draft);
  // The page cannot change under an open dialog, so what is shared is read once.
  const [page] = useState(openPage);

  // On a touch screen focusing the field brings the keyboard up over the answer: the view takes it, for Escape.
  const [touch] = useState(() => window.matchMedia("(pointer: coarse)").matches);
  const focus = () => (touch ? root.current : field.current)?.focus();
  useEffect(() => {
    rememberAsking(true);
    focus();
  }, []);
  useEffect(() => {
    if (state.status !== "unknown") return;
    const timer = setTimeout(() => heardWarm({ ok: false, error: { kind: "network", message: "no answer" } }), WARM_PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [state.status]);

  // The newest line stays in view unless the person scrolled up to read.
  const follow = useRef(true);
  const count = entries.length;
  const lastQuestion = entries.at(-1)?.kind === "question";
  useEffect(() => {
    if (lastQuestion) follow.current = true;
    if (follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [entries, count, lastQuestion, busy, queued]);

  const back = () => {
    rememberAsking(false);
    onExit();
  };
  function send(question: string) {
    if (busy || !question.trim()) return;
    ask(question);
    setText("");
    focus();
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    back();
  }

  const record = state.sharing ? page?.record : null;
  const empty = !entries.length && !queued;
  const lastSteps = entries.map((entry) => entry.kind).lastIndexOf("steps");
  return (
    <div className="fx-palette-ask" ref={root} tabIndex={-1} onKeyDown={onKeyDown}>
      <div className="fx-palette-search">
        <button type="button" className="fx-palette-back" onClick={back} aria-label={m.backFrom(m.askTitle)}>
          <Icon name="chevron-left" size={14} />
          <span>{m.askTitle}</span>
        </button>
        <span className="fx-palette-spacer" />
        {!empty && (
          <Button type="button" variant="ghost" size="xs" disabled={state.changing} onClick={() => (reset(), focus())}>
            {m.askNew}
          </Button>
        )}
        <kbd className="fx-palette-key">{m.escKey}</kbd>
      </div>

      <div
        className="fx-palette-ask-log"
        ref={log}
        role="log"
        aria-live="off"
        aria-label={m.askLog}
        tabIndex={0}
        onScroll={(event) => {
          const at = event.currentTarget;
          follow.current = at.scrollHeight - at.scrollTop - at.clientHeight < 48;
        }}
      >
        {empty ? (
          <div className="fx-palette-ask-empty">
            <p className="fx-palette-ask-welcome">{m.askWelcome}</p>
            <ul>
              {m.askStarters(record?.noun, record ? `${record.app}:${record.type}` : undefined).map((starter) => (
                <li key={starter}>
                  <button type="button" className="fx-palette-ask-starter" onClick={() => send(starter)}>
                    <Icon name="message-circle" size={14} />
                    <span>{starter}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          entries.map((entry, i) => <Entry key={entry.id} entry={entry} open={busy && i === lastSteps && i > entries.length - 2} m={m} origins={origins} navigate={navigate} last={i === entries.length - 1} busy={busy} focus={focus} />)
        )}
        {queued && <p className="fx-palette-ask-question">{queued}</p>}
        {(queued || busy) && !working(entries) && (
          <p className="fx-palette-ask-thinking" aria-hidden="true">
            <Spinner size="sm" />
            {m.askThinking}
          </p>
        )}
      </div>

      <p className="fx-visually-hidden" role="status" aria-atomic="true">
        {announce(state, m, origins)}
      </p>

      <div className="fx-palette-ask-composer">
        {page && (
          <div className="fx-palette-ask-share">
            {state.sharing ? (
              <>
                <Icon name="eye" size={14} />
                <span className="fx-palette-ask-shared" title={page.title}>
                  {m.askSharing(page.record?.noun ?? null, page.title)}
                </span>
                <IconButton type="button" className="fx-palette-ask-unshare" aria-label={m.askShareOff} title={m.askShareOff} onClick={() => (setSharing(false), focus())}>
                  <Icon name="x" size={14} />
                </IconButton>
              </>
            ) : (
              <button type="button" className="fx-palette-ask-reshare" onClick={() => (setSharing(true), focus())}>
                <Icon name="eye-off" size={14} />
                {m.askShareOn}
              </button>
            )}
          </div>
        )}
        <div className="fx-palette-ask-field">
          <Textarea
            ref={field}
            // Opened straight here, the dialog chooses the focus after this view did.
            data-autofocus={touch ? undefined : ""}
            aria-label={m.askPlaceholder}
            placeholder={m.askPlaceholder}
            autoGrow
            rows={1}
            maxRows={6}
            maxLength={QUESTION_MAX}
            value={text}
            onValueChange={setText}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              send(text);
            }}
          />
          {busy && !state.changing ? (
            <Button type="button" variant="secondary" leading={<Icon name="stop" size={14} />} onClick={() => (stop(), focus())}>
              {m.askStop}
            </Button>
          ) : (
            <Button type="button" variant="primary" disabled={busy || !text.trim()} leading={<Icon name="send" size={14} />} onClick={() => send(text)}>
              {m.askSend}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

const working = (entries: readonly AskEntry[]): boolean => {
  const last = entries.at(-1);
  return (last?.kind === "steps" && last.steps.some((s) => s.state === "running")) || (last?.kind === "card" && last.state === "running");
};

/** What a screen reader hears: that it is working, then the newest thing said, once. */
function announce(state: AskState, m: PaletteMessages, origins: SuiteOrigins): string {
  const last = state.entries.at(-1);
  if (last?.kind === "answer") return plainAnswer(parseMarkdown(last.text, origins));
  if (last?.kind === "note") return m.askNotes[last.reason];
  if (last?.kind === "card") return last.state === "waiting" ? m.askCardWaiting(last.card.title, last.card.appName) : m.askCardStates[last.state];
  return state.busy || state.queued ? m.askThinking : "";
}

type Way = { origins: SuiteOrigins; navigate: (href: string) => void };

/** A link into this suite, or the words alone where the address is not one of its pages. */
function SuiteLink({ href, children, origins, navigate }: Way & { href: string | null; children: ReactNode }) {
  const close = useDialogClose();
  const to = suiteAddress(href, origins);
  if (!to) return <>{children}</>;
  const url = new URL(to.href);
  const here = url.origin === window.location.origin;
  return (
    <a
      href={to.href}
      // Another app opens beside this one, so the conversation stays where it is.
      {...(here ? {} : { target: "_blank", rel: "noopener noreferrer" })}
      onClick={(event) => {
        if (!here || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        close();
        requestAnimationFrame(() => navigate(`${url.pathname}${url.search}`));
      }}
    >
      {children}
    </a>
  );
}

function Entry({ entry, open, m, last, busy, focus, ...way }: Way & { entry: AskEntry; open: boolean; m: PaletteMessages; last: boolean; busy: boolean; focus: () => void }) {
  if (entry.kind === "question") return <p className="fx-palette-ask-question">{entry.text}</p>;
  if (entry.kind === "steps") return <Steps steps={entry.steps} open={open} m={m} />;
  if (entry.kind === "answer")
    return (
      <div className="fx-palette-ask-answer">
        <Answer text={entry.text} {...way} />
        {entry.records.length > 0 && (
          <p className="fx-palette-ask-records">
            <span>{m.askRecords}</span>
            {entry.records.map((record) => (
              <span key={`${record.app}:${record.href ?? record.label}`} className="fx-palette-ask-record">
                <Named record={record} {...way} />
              </span>
            ))}
          </p>
        )}
      </div>
    );
  if (entry.kind === "card") return <Card entry={entry} busy={busy} m={m} focus={focus} {...way} />;
  return (
    <div className="fx-palette-ask-note">
      <span>{m.askNotes[entry.reason]}</span>
      {last && entry.reason === "signed_out" && entry.href ? (
        <a className="fx-btn fx-btn-secondary fx-btn-xs" href={entry.href}>
          {m.askSignIn}
        </a>
      ) : last && entry.reason !== "off" ? (
        <Retry m={m} focus={focus} />
      ) : null}
    </div>
  );
}

function Retry({ m, focus }: { m: PaletteMessages; focus: () => void }) {
  const { entries } = useSyncExternalStore(onAsk, askState, askState);
  // After a card there is no question left to ask again: what happened to the change is on the card.
  const since = entries.slice(entries.map((e) => e.kind).lastIndexOf("question"));
  if (since[0]?.kind !== "question" || since.some((e) => e.kind === "card" || e.kind === "answer")) return null;
  return (
    <Button type="button" variant="secondary" size="xs" onClick={() => (retry(), focus())}>
      {m.askRetry}
    </Button>
  );
}

function StepLine({ step }: { step: AskStep }) {
  return (
    <li data-state={step.state}>
      {step.state === "running" ? <Spinner size="sm" /> : <Icon name={step.state === "done" ? "check" : "minus"} size={14} />}
      <span>{step.label}</span>
    </li>
  );
}

/** What it looked at: each line as it happens, then one line that opens; a single step stays as it is. */
function Steps({ steps, open, m }: { steps: AskStep[]; open: boolean; m: PaletteMessages }) {
  const list = (
    <ol className="fx-palette-ask-steps">
      {steps.map((step) => (
        <StepLine key={step.id} step={step} />
      ))}
    </ol>
  );
  if (open || steps.length === 1) return list;
  return (
    <details className="fx-palette-ask-did">
      <summary>
        <Icon name="chevron-right" size={14} />
        {m.askSteps(steps.length)}
      </summary>
      {list}
    </details>
  );
}

function Named({ record, ...way }: Way & { record: AskRecord }) {
  return (
    <>
      {suiteHead(record.app)}
      <SuiteLink href={record.href} {...way}>
        {record.label}
      </SuiteLink>
    </>
  );
}

const CARD_ICON: Record<ChangeKind, IconName> = { edit: "pencil", send: "send", publish: "megaphone", delete: "alert-triangle" };

/**
 * What a change does, for a person to check before it runs. The title, the records and every value come from the call
 * Admin keeps, never from the assistant's words.
 */
export function ChangeFacts({ card, titleId, warn, way }: { card: ChangeCard; titleId: string; warn: boolean; /** Null where there is nowhere to link from: the name alone. */ way: Way | null }) {
  const m = useLocale().messages.palette;
  const items: FactItem[] = [
    ...card.records.map((record, i) => ({
      key: `record:${i}`,
      label: record.noun.charAt(0).toUpperCase() + record.noun.slice(1),
      value: <span className="fx-palette-ask-record">{way ? <Named record={record} {...way} /> : record.label}</span>,
    })),
    ...card.fields.map((field, i) => ({
      key: `field:${i}`,
      label: field.label,
      value: (
        <span className="fx-palette-ask-value">
          {field.value}
          {field.id && <small>{field.id}</small>}
        </span>
      ),
    })),
  ];
  return (
    <>
      <header>
        <Icon name={CARD_ICON[card.kind]} size={16} />
        <h3 id={titleId}>{card.title}</h3>
        <span className="fx-palette-ask-app">
          {suiteHead(card.app)}
          {card.appName}
        </span>
      </header>
      {items.length > 0 && <Facts items={items} />}
      {card.kind !== "edit" && warn && <p className="fx-palette-ask-warning">{m.askCardWarnings[card.kind]}</p>}
    </>
  );
}

/** One change the assistant proposed. The button says what the call does; pressing it sends the card's id and nothing else. */
function Card({ entry, busy, m, focus, ...way }: Way & { entry: Extract<AskEntry, { kind: "card" }>; busy: boolean; m: PaletteMessages; focus: () => void }) {
  const titleId = useId();
  const { card, state } = entry;
  const waiting = state === "waiting";
  return (
    <section className="fx-palette-ask-card" data-kind={card.kind} data-state={state} aria-labelledby={titleId}>
      <ChangeFacts card={card} titleId={titleId} warn={waiting} way={way} />
      {waiting ? (
        <div className="fx-palette-form-actions">
          <Button
            type="button"
            size="sm"
            variant={card.kind === "delete" ? "danger" : "primary"}
            disabled={busy}
            onClick={() => {
              confirmChange(entry.id);
              focus();
            }}
          >
            {card.title}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              declineChange(entry.id);
              focus();
            }}
          >
            {m.askDecline}
          </Button>
        </div>
      ) : (
        <p className="fx-palette-ask-outcome" data-state={state}>
          {state === "running" ? <Spinner size="sm" /> : <Icon name={state === "done" ? "check" : state === "declined" ? "minus" : "alert"} size={14} />}
          <span>
            {m.askCardStates[state]}
            {state === "failed" && entry.message ? ` ${entry.message}` : null}
          </span>
          {state === "done" && entry.record && (
            <span className="fx-palette-ask-record">
              <Named record={entry.record} {...way} />
            </span>
          )}
          {state === "unsure" && (
            <Button type="button" size="xs" variant="secondary" onClick={() => void look(entry.id)}>
              {m.askCheckAgain}
            </Button>
          )}
        </p>
      )}
    </section>
  );
}

/** An answer's markdown as elements built here, from the parser's plain values: no HTML from the text ever reaches the page. */
function Answer({ text, ...way }: Way & { text: string }) {
  const { origins } = way;
  const blocks = useMemo(() => parseMarkdown(text, origins), [text, origins]);
  const inline = (nodes: readonly Inline[]): ReactNode =>
    nodes.map((node, i) => {
      switch (node.type) {
        case "text":
          return <Fragment key={i}>{node.text}</Fragment>;
        case "code":
          return <code key={i}>{node.text}</code>;
        case "strong":
          return <strong key={i}>{inline(node.children)}</strong>;
        case "em":
          return <em key={i}>{inline(node.children)}</em>;
        case "link":
          return (
            <SuiteLink key={i} href={node.href} {...way}>
              {inline(node.children)}
            </SuiteLink>
          );
      }
    });
  const block = (b: Block, key: number): ReactNode => {
    switch (b.type) {
      case "p":
        return <p key={key}>{inline(b.children)}</p>;
      case "heading":
        return <h4 key={key}>{inline(b.children)}</h4>;
      case "quote":
        return <blockquote key={key}>{inline(b.children)}</blockquote>;
      case "pre":
        return <pre key={key} tabIndex={0}>{b.text}</pre>;
      case "hr":
        return <hr key={key} />;
      case "list": {
        const items = b.items.map((item, i) => (
          <li key={i}>
            {inline(item.children)}
            {item.nested && block(item.nested, 0)}
          </li>
        ));
        return b.ordered ? <ol key={key} start={b.start}>{items}</ol> : <ul key={key}>{items}</ul>;
      }
      case "table":
        return (
          <div key={key} className="fx-palette-ask-table" tabIndex={0}>
            <table>
              <thead>
                <tr>{b.head.map((cell, i) => <th key={i} scope="col">{inline(cell)}</th>)}</tr>
              </thead>
              <tbody>
                {b.rows.map((row, r) => (
                  <tr key={r}>{row.map((cell, i) => <td key={i}>{inline(cell)}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  };
  return <Prose>{blocks.map(block)}</Prose>;
}
