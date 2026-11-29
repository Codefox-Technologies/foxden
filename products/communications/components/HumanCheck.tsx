"use client";
import { useEffect, useRef, useState } from "react";
import { CAPTCHA_ACTION } from "@/lib/http/captcha";

type Turnstile = {
  render(element: HTMLElement, options: Record<string, unknown>): string;
  reset(id: string): void;
  remove(id: string): void;
};
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<Turnstile> | null = null;
function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile missing")));
    script.onerror = () => reject(new Error("turnstile blocked"));
    document.head.appendChild(script);
  }).catch((error) => {
    loading = null; // a later mount may try again (a blocker switched off, a network back)
    throw error;
  });
  return loading;
}

// The Cloudflare Turnstile check on the visitor's intro form. It reports a token (or null once it expires or errors)
// and starts over whenever `resetKey` changes, which the form does after a refused start: tokens are single-use.
export function HumanCheck({
  siteKey,
  resetKey,
  onToken,
}: {
  siteKey: string;
  resetKey: number;
  onToken: (token: string | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const widget = useRef<{ api: Turnstile; id: string } | null>(null);
  const report = useRef(onToken);
  report.current = onToken;
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    let cancelled = false;
    loadTurnstile()
      .then((api) => {
        if (cancelled || !host.current) return;
        const id = api.render(host.current, {
          sitekey: siteKey,
          action: CAPTCHA_ACTION,
          theme: "light",
          size: "flexible",
          callback: (token: string) => report.current(token),
          "expired-callback": () => report.current(null),
          "error-callback": () => report.current(null),
        });
        widget.current = { api, id };
      })
      .catch(() => !cancelled && setBlocked(true));
    return () => {
      cancelled = true;
      if (widget.current) widget.current.api.remove(widget.current.id);
      widget.current = null;
    };
  }, [siteKey]);
  useEffect(() => {
    if (resetKey === 0 || !widget.current) return;
    report.current(null);
    widget.current.api.reset(widget.current.id);
  }, [resetKey]);
  return (
    <div>
      <div ref={host} style={{ minHeight: 65 }} />
      {blocked && (
        <p role="alert" className="error">
          The human check could not load. Allow challenges.cloudflare.com or turn off a content blocker, then reload.
        </p>
      )}
    </div>
  );
}
