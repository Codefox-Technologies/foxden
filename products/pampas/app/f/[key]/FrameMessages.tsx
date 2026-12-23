"use client";
import { useEffect, useRef } from "react";
import { heightMessage, type PampasFrameMessage, submittedMessage } from "./frame-messages";

/**
 * The target origin is `*` because neither message holds anything private and the framing page is not known
 * here. This form acts on no message from the page.
 */
function post(message: PampasFrameMessage): void {
  if (window.parent !== window) window.parent.postMessage(message, "*");
}

/** The form's own content, which the frame may shrink to (`.pf-host[data-embed]` takes no minimum height). */
const contentElement = (): Element => document.querySelector(".pf-host") ?? document.body;

/** Posts `pampas:height` on load and whenever the content's height changes; returns the one-shot `pampas:submitted`. */
export function useFrameMessages(enabled: boolean, form: string): () => void {
  const sent = useRef(false);
  useEffect(() => {
    if (!enabled) return;
    let last = -1;
    const report = () => {
      const message = heightMessage(form, contentElement().getBoundingClientRect().height);
      if (message.type !== "pampas:height" || message.height === last) return;
      last = message.height;
      post(message);
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(contentElement());
    return () => observer.disconnect();
  }, [enabled, form]);
  return () => {
    if (!enabled || sent.current) return;
    sent.current = true;
    post(submittedMessage(form));
  };
}

/** For a page with no form to mount (the closed card): it still tells the frame how tall it is. */
export function FrameHeight({ form }: { form: string }) {
  useFrameMessages(true, form);
  return null;
}
