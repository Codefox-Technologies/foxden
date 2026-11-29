"use client";
import { useEffect, useRef } from "react";

// The APP owns the third-party captcha script — the renderer package never loads it (its
// render-prop seam hands the widget slot to us). The script is injected once per page and
// per provider; the hosted-page CSP (proxy.ts) allowlists exactly these hosts when
// CAPTCHA_PROVIDER is configured.
type Provider = "turnstile" | "hcaptcha";
// render=explicit: the widget is drawn only by our render() call, never by the script scanning
// the page. onload names the global the provider calls once its API is ready to render; the
// script's own load event comes earlier than that for hCaptcha.
const SRC: Record<Provider, string> = {
  turnstile: "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=",
  hcaptcha: "https://js.hcaptcha.com/1/api.js?render=explicit&onload=",
};
interface RenderOptions {
  sitekey: string;
  callback: (token: string) => void;
  "expired-callback": () => void;
  "error-callback": () => void;
}
interface CaptchaApi { render(el: HTMLElement, opts: RenderOptions): string; remove?(id: string): void }

const loading: Partial<Record<Provider, Promise<void>>> = {};
function ensureScript(provider: Provider): Promise<void> {
  return (loading[provider] ??= new Promise<void>((resolve, reject) => {
    const ready = `__pampasCaptchaReady_${provider}`;
    (window as unknown as Record<string, () => void>)[ready] = () => resolve();
    const s = document.createElement("script");
    s.src = SRC[provider] + ready;
    s.async = true;
    s.onerror = () => { delete loading[provider]; s.remove(); reject(new Error(`captcha script failed: ${provider}`)); };
    document.head.appendChild(s);
  }));
}

// The form remounts this component (a new `key`) whenever the token it handed over has been
// spent by a submit, so each mount draws one widget and removes it again on unmount.
export function CaptchaWidget({ provider, siteKey, onToken }: { provider: Provider; siteKey: string; onToken(token: string): void }) {
  const slot = useRef<HTMLDivElement | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  useEffect(() => {
    let cancelled = false;
    let widget: { api: CaptchaApi; id: string } | null = null;
    ensureScript(provider).then(() => {
      if (cancelled || !slot.current) return;
      const api = (window as unknown as Record<string, CaptchaApi | undefined>)[provider];
      if (!api) return;
      // An expired or failed challenge leaves no usable token: clear it so the next submit
      // asks again instead of sending a dead one. Both providers then offer a fresh challenge.
      const clear = () => onTokenRef.current("");
      const id = api.render(slot.current, { sitekey: siteKey, callback: (token) => onTokenRef.current(token), "expired-callback": clear, "error-callback": clear });
      widget = { api, id };
    }).catch(() => { /* script blocked or offline: submit keeps failing captcha_required, message stays visible */ });
    return () => {
      cancelled = true;
      if (widget) { try { widget.api.remove?.(widget.id); } catch { /* already gone */ } }
    };
  }, [provider, siteKey]);
  return <div ref={slot} />;
}
