"use client";

import Link from "next/link";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Avatar } from "./Avatar";
import { RadioGroup, Radio } from "./Choice";
import { Button, buttonClass } from "./controls";
import { cx } from "./cx";
import { Icon } from "./icons";
import { useLocale } from "./locale";
import type { PersonHue } from "./person-hues";
import { Loading, Skeleton } from "./Skeleton";

/**
 * One to a home, at the top. The product owns the queue: when an action has gone through, pass the next item
 * together with `done`, which stays until the next thing is done.
 * The focus goes to the new item's title, never to its button, so a second Enter presses nothing nobody has read.
 */
export interface FirstThingAction {
  /** What the button says: the act, with its real number ("Send to 186 people"). */
  label: ReactNode;
  /** Does it. */
  onPress?: () => void;
  /** A page to open instead (the action is then a link). */
  href?: string;
}

export interface FirstThingChoice {
  /** The option's value, handed to `onChoice`. */
  value: string;
  /** Its name under the picture ("Version B"). */
  label: string;
  /** What the picture shows, in words, for whoever cannot see it; read out, not drawn. */
  shows?: string;
  /** The picture or a small still preview. Decoration to a screen reader. */
  picture: ReactNode;
}

export interface FirstThingItem {
  /** Stable id: a new one hands over to the next item. */
  id: string;
  /** Who it is from. */
  who?: {
    /** Display name, printed and used for the initials. */
    name: string;
    /** Photo URL; a missing or failed image falls back to initials. */
    image?: string | null;
    /** The person's resolved hue (see `Avatar`). */
    hue?: PersonHue;
    /** The person's stable id (see `Avatar`). */
    person?: string | null;
    /** An agent's head instead of a person's face. */
    mark?: ReactNode;
  };
  /** What it is, in one line ("Check the open day page"). */
  title: ReactNode;
  /** What they said or what would happen. A long text folds after six lines behind "Read all of it". */
  text?: ReactNode;
  /** The small print after the name: when, and for what. */
  meta?: ReactNode;
  /** One picture or still preview of the thing. */
  picture?: ReactNode;
  /** Pictures to choose between, instead of `picture`. */
  choices?: readonly FirstThingChoice[];
  /** The main action. */
  action: FirstThingAction;
  /** One or two quiet actions beside it. */
  others?: readonly [FirstThingAction] | readonly [FirstThingAction, FirstThingAction];
}

export interface FirstThingProps {
  /** The part's heading, over the item ("3 things need you"). */
  heading: string;
  /** The item that is first now; null when nothing needs the person. */
  item: FirstThingItem | null;
  /** The items are still on their way: a placeholder of the same shape. */
  loading?: boolean;
  /** The chosen picture's value. */
  choice?: string;
  /** Called with the value of the picture a person picks. */
  onChoice?: (value: string) => void;
  /** The main action is running: it shows so and nothing here can be pressed twice. */
  busy?: boolean;
  /** Why the last action failed, and what is still true ("It did not send. Nobody got it."); the item stays. */
  error?: ReactNode;
  /** What was just finished, above the item that follows it. */
  done?: {
    /** What happened, in the past tense ("Version B approved."). */
    words: string;
    /** Takes it back; the button is not drawn without it. */
    onUndo?: () => void;
  } | null;
  /** The words when nothing needs the person, each with its default. */
  empty?: { title?: string; hint?: ReactNode };
  /** Additional classes on the section. */
  className?: string;
}

/** The first thing on a home, finished in place: who, what, a picture to choose, one main action, then the next. */
export function FirstThing({ heading, item, loading = false, choice, onChoice, busy = false, error, done, empty, className }: FirstThingProps) {
  const m = useLocale().messages.feedback;
  const headingId = useId();
  const key = loading ? "loading" : item ? `item-${item.id}` : "empty";
  const stage = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const height = useRef<number | null>(null);
  const shown = useRef(key);
  // Whether the person was working in this part when the item changed: only then does the focus follow it.
  const working = useRef(false);

  useEffect(() => {
    const node = stage.current;
    if (!node || typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(() => { height.current = node.offsetHeight; });
    watch.observe(node);
    return () => watch.disconnect();
  }, []);

  useLayoutEffect(() => {
    const node = stage.current;
    if (shown.current === key || !node) return;
    shown.current = key;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const from = height.current;
    const to = node.offsetHeight;
    if (!still && from != null && from !== to && node.animate) {
      node.animate([{ blockSize: `${from}px`, overflow: "clip" }, { blockSize: `${to}px`, overflow: "clip" }], { duration: 260, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
    }
    if (!working.current || !title.current) return;
    title.current.focus({ preventScroll: true });
    // A tall item may have been finished far below where the next one starts; a title already in view stays put.
    title.current.scrollIntoView({ block: "nearest" });
  }, [key]);

  return (
    <section
      className={cx("fx-first", className)}
      aria-labelledby={headingId}
      onFocusCapture={() => { working.current = true; }}
      onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) working.current = false; }}
      onClickCapture={() => { working.current = true; }}
    >
      <header className="fx-first-head">
        <h2 className="fx-first-heading" id={headingId}>{heading}</h2>
        <div className="fx-first-done">
          <p role="status">{done && <><Icon name="check" size={16} />{done.words}</>}</p>
          {done?.onUndo && <Button size="sm" variant="ghost" onClick={done.onUndo}>{m.undo}</Button>}
        </div>
      </header>
      <div className="fx-first-stage" ref={stage}>
        {loading ? <Waiting /> : item ? (
          <Item key={key} item={item} titleRef={title} choice={choice} onChoice={onChoice} busy={busy} error={error} />
        ) : (
          <div key={key} className="fx-first-item fx-first-empty">
            <span className="fx-first-empty-mark" aria-hidden="true"><Icon name="check" size={20} /></span>
            <div className="fx-first-words">
              <h3 className="fx-first-title" ref={title} tabIndex={-1}>{empty?.title ?? m.nothingNeedsYou}</h3>
              <p className="fx-first-meta">{empty?.hint ?? m.nothingNeedsYouHint}</p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function Item({ item, titleRef, choice, onChoice, busy, error }: { item: FirstThingItem; titleRef: RefObject<HTMLHeadingElement | null>; choice?: string; onChoice?: (value: string) => void; busy: boolean; error?: ReactNode }) {
  const m = useLocale().messages.feedback;
  const titleId = useId();
  const [unchosen, setUnchosen] = useState(false);
  const pictures = useRef<HTMLDivElement>(null);
  const choices = item.choices?.length ? item.choices : null;
  const wrong = unchosen && choice == null ? m.chooseFirst : error;
  const act = (action: FirstThingAction) => () => { if (!busy) action.onPress?.(); };
  const main = () => {
    if (busy) return;
    if (choices && choice == null) {
      setUnchosen(true);
      pictures.current?.querySelector("input")?.focus();
      return;
    }
    item.action.onPress?.();
  };
  const print = item.who || item.meta != null;
  return (
    <article className="fx-first-item" aria-labelledby={titleId} data-pictures={choices || item.picture != null ? "" : undefined}>
      <div className="fx-first-what">
        {item.who && <Avatar name={item.who.name} image={item.who.image} hue={item.who.hue} person={item.who.person} mark={item.who.mark} size="lg" />}
        <div className="fx-first-words">
          <h3 className="fx-first-title" id={titleId} ref={titleRef} tabIndex={-1}>{item.title}</h3>
          {item.text != null && <LongText>{item.text}</LongText>}
          {print && <p className="fx-first-meta">{item.who && <b>{item.who.name}</b>}{item.who && item.meta != null ? ", " : null}{item.meta}</p>}
        </div>
      </div>
      {choices ? (
        <div className="fx-first-pictures" ref={pictures}>
          <RadioGroup aria-labelledby={titleId} value={choice ?? ""} onValueChange={onChoice} disabled={busy}>
            {choices.map((option) => (
              <Radio
                key={option.value}
                value={option.value}
                className="fx-first-choice"
                label={<><span className="fx-first-picture" aria-hidden="true" inert>{option.picture}</span><span className="fx-first-choice-name">{option.label}{option.shows && <span className="fx-sr-only">, {option.shows}</span>}</span></>}
              />
            ))}
          </RadioGroup>
        </div>
      ) : item.picture != null ? <div className="fx-first-pictures"><div className="fx-first-picture">{item.picture}</div></div> : null}
      <div className="fx-first-foot">
        {/* Mounted empty, so a failure is announced when it is written in. */}
        <div role="alert" className="fx-first-error">{wrong != null && <p><Icon name="alert" size={16} /><span>{wrong}</span></p>}</div>
        <div className="fx-first-actions">
          {item.action.href
            ? <Link href={item.action.href} className={buttonClass({ variant: "primary" })} onClick={act(item.action)}>{item.action.label}</Link>
            // asChild: a busy button that is disabled would drop the focus, and with it the person's place.
            : <Button asChild variant="primary" loading={busy}><button type="button" onClick={main}>{item.action.label}</button></Button>}
          {item.others?.map((other, i) => other.href
            ? <Link key={i} href={other.href} className={buttonClass({ variant: "ghost" })} onClick={act(other)}>{other.label}</Link>
            : <Button key={i} asChild variant="ghost" disabled={busy}><button type="button" onClick={act(other)}>{other.label}</button></Button>)}
        </div>
      </div>
    </article>
  );
}

/** The button is drawn only when there is a rest. */
function LongText({ children }: { children: ReactNode }) {
  const m = useLocale().messages.feedback;
  const id = useId();
  const text = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const node = text.current;
    if (!node || open) return;
    const measure = () => setLong(node.scrollHeight > node.clientHeight + 1);
    measure();
    if (typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    return () => watch.disconnect();
  }, [open, children]);
  return (
    <>
      <div className="fx-first-text" id={id} ref={text} data-open={open || undefined}>{children}</div>
      {(long || open) && <button type="button" className="fx-first-more" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>{open ? m.showLess : m.readAll}</button>}
    </>
  );
}

function Waiting() {
  return (
    <Loading>
      <div className="fx-first-item">
        <div className="fx-first-what">
          <Skeleton width={40} height={40} pill />
          <div className="fx-first-words">
            <Skeleton width="min(320px, 80%)" height={26} />
            <Skeleton width="min(460px, 100%)" height={16} />
            <Skeleton width="min(200px, 60%)" height={14} />
          </div>
        </div>
        <div className="fx-first-foot"><div className="fx-first-actions"><Skeleton width={168} height={36} /><Skeleton width={104} height={36} /></div></div>
      </div>
    </Loading>
  );
}
