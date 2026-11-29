"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button, buttonClass } from "./controls";
import { EmptyState } from "./feedback";
import { useLocale } from "./locale";
import { safeLocal } from "./storage";
import {
  ASK_AFTER_LOAD_MS,
  ASK_FRAME_TIMEOUT_MS,
  agentFrameUrl,
  agentOrigin,
  agentPageUrl,
  askMessage,
  parseFrameMessage,
  readAgentToken,
  rememberAsking,
  writeAgentToken,
  type AskAgent,
  type ParentMessage,
} from "./palette-ask";

/**
 * Ask Codefox, in place of the palette's list: Codefox's own Culpeo agent (`palette-ask.ts`), in its chat frame. The
 * palette greets the frame until it answers, then opens it and hands it the question typed in the list, which lands in
 * the agent's composer. The conversation is the agent's (it persists there, with its team behind it), so the palette
 * keeps nothing but whether to reopen here. A frame that never answers (an origin the agent's widget does not allow,
 * or no network) is said once, with the hosted chat page to open instead. Escape, here or in the frame, goes back.
 */
export function askView(props: { agent: AskAgent; question: string; onExit: () => void }) {
  return <AskView {...props} />;
}

type FrameState = "connecting" | "ready" | "failed";

function AskView({ agent, question, onExit }: { agent: AskAgent; question: string; onExit: () => void }) {
  const m = useLocale().messages.palette;
  const frame = useRef<HTMLIFrameElement | null>(null);
  // Focus lives in the view (the list's field is gone): the view itself while the frame connects, the frame once it
  // answers, the hosted page's link if it never does. So Escape, here, always goes back to the list.
  const view = useRef<HTMLDivElement | null>(null);
  const fallback = useRef<HTMLAnchorElement | null>(null);
  const [state, setState] = useState<FrameState>("connecting");
  // A new attempt is a new frame; the question is handed over again only if it was never delivered.
  const [attempt, setAttempt] = useState(0);
  const asked = useRef(false);
  // The current attempt's `load` handler: the frame calls it through this, since on a retry it mounts after the effect.
  const frameLoaded = useRef<() => void>(() => {});
  // Back to the list, by the button, Escape or the frame's own close: ⌘K then opens on the list again.
  const back = () => {
    rememberAsking(false);
    onExit();
  };
  const exit = useRef(back);
  exit.current = back;

  useEffect(() => {
    rememberAsking(true);
    view.current?.focus();
  }, []);

  useEffect(() => {
    if (state === "failed") fallback.current?.focus();
  }, [state]);

  useEffect(() => {
    const origin = agentOrigin(agent);
    let ready = false;
    setState("connecting");
    // A message to a frame still on about:blank is dropped by the browser, so hello is simply said until answered.
    const post = (message: ParentMessage) => frame.current?.contentWindow?.postMessage(message, origin);
    const hello = () => {
      const token = readAgentToken(safeLocal, agent);
      post(token ? { type: "hello", token } : { type: "hello" });
    };
    const greeting = setInterval(hello, 250);
    const fail = () => {
      clearInterval(greeting);
      clearTimeout(deadline);
      clearTimeout(afterLoad);
      if (!ready) setState("failed");
    };
    // A refused frame loads too (the browser's own error page) and never answers, so the clock that matters starts
    // at `load`; the longer one is for a page that never loads at all.
    let afterLoad: ReturnType<typeof setTimeout> | undefined;
    const deadline = setTimeout(fail, ASK_FRAME_TIMEOUT_MS);
    frameLoaded.current = () => {
      clearTimeout(afterLoad);
      afterLoad = setTimeout(fail, ASK_AFTER_LOAD_MS);
    };
    function onMessage(event: MessageEvent) {
      if (event.origin !== origin || !frame.current || event.source !== frame.current.contentWindow) return;
      const message = parseFrameMessage(event.data);
      if (!message) return;
      if (message.type === "session") writeAgentToken(safeLocal, agent, message);
      else if (message.type === "close") exit.current();
      else if (!ready) {
        ready = true;
        clearInterval(greeting);
        clearTimeout(deadline);
        clearTimeout(afterLoad);
        setState("ready");
        post({ type: "open" });
        const ask = asked.current ? null : askMessage(question);
        if (ask) {
          post(ask);
          asked.current = true;
        }
        frame.current.focus();
      }
    }
    window.addEventListener("message", onMessage);
    return () => {
      clearInterval(greeting);
      clearTimeout(deadline);
      clearTimeout(afterLoad);
      frameLoaded.current = () => {};
      window.removeEventListener("message", onMessage);
    };
    // The question is the one the view opened with; a retry is a new attempt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent, attempt]);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    back();
  }

  const page = agentPageUrl(agent);
  return (
    <div className="fx-palette-ask" ref={view} tabIndex={-1} onKeyDown={onKeyDown}>
      <div className="fx-palette-search">
        <button
          type="button"
          className="fx-palette-back"
          onClick={back}
          aria-label={m.backFrom(m.askTitle)}
        >
          <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m15 18-6-6 6-6" />
          </svg>
          <span>{m.askTitle}</span>
        </button>
        <span className="fx-palette-ask-note">{m.askSubtitle}</span>
        <span className="fx-palette-spacer" />
        <a className={buttonClass({ variant: "ghost", size: "xs" })} href={page} target="_blank" rel="noopener noreferrer">
          {m.askOpenPage}
        </a>
        <kbd className="fx-palette-key">{m.escKey}</kbd>
      </div>
      <div className="fx-palette-agent" data-state={state}>
        {state !== "failed" && (
          <iframe
            key={attempt}
            ref={frame}
            className="fx-palette-agent-frame"
            src={agentFrameUrl(agent)}
            title={m.askFrameTitle}
            onLoad={() => frameLoaded.current()}
            referrerPolicy="strict-origin"
            allow="clipboard-write"
          />
        )}
        {state === "connecting" && (
          <div className="fx-palette-agent-cover">
            <EmptyState moment="waiting" title={m.askConnecting} bare headingLevel={3} />
          </div>
        )}
        {state === "failed" && (
          <div className="fx-palette-agent-cover" role="alert">
            <EmptyState
              moment="error"
              title={m.askUnavailable}
              hint={m.askUnavailableHint}
              bare
              headingLevel={3}
              action={
                <>
                  <a ref={fallback} className={buttonClass({ variant: "primary", size: "sm" })} href={page} target="_blank" rel="noopener noreferrer">
                    {m.askOpenPage}
                  </a>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setAttempt((n) => n + 1)}>
                    {m.askRetry}
                  </Button>
                </>
              }
            />
          </div>
        )}
      </div>
    </div>
  );
}
