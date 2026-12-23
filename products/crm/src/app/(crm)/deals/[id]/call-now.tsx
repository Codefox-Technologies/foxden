"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Loader2, Phone } from "lucide-react";
import { Card, cx } from "@/components/ui";
import { buttonClass } from "@brand/react/controls";
import { REASON_TEXT } from "@/app/(crm)/contacts/call-button";
import { startCallAction } from "@/app/(crm)/contacts/actions";
import { dialFromViewAction } from "@/app/(crm)/deals/actions";
import type { CallableField, StartCallResult } from "@/modules/calls/click-to-call";
import type { DialClaim } from "@/modules/document-views/dial";
import { CAPE_DIAL_WINDOW, capeDialHref, cloudtalkOf, withCape, type CallButtonMode } from "@/modules/calls/cape-dial";

interface CallNumber {
  field: CallableField;
  e164: string;
  label: string;
}

const DIAL_REFUSED: Record<string, string> = {
  signed: "They have signed since: no call placed.",
  closed: "This deal is closed; no call placed.",
  not_yours: "Only the person this notification is for can place its call. Ring them below if you mean to.",
  already: "This notification has already placed its call.",
  no_view: "",
  no_number: "",
};

/**
 * Where a "they opened it" notification lands. Its Call button adds `dial`; whether that may ring the
 * customer is decided on the server by `claimDial`, which also spends it, so no reload or second device
 * rings twice.
 * A `ct+tel:` or `tel:` link does not open without a tap, so there the buttons are the call. With "Call
 * with Cape" on, the notification never dials: the agent presses Call in Cape.
 */
export function CallNow({
  contactId,
  name,
  context,
  numbers,
  mode,
  capeOrigin = null,
  dial,
}: {
  contactId: string;
  name: string;
  /** "Opened Mutual NDA 3 minutes ago.", or null. */
  context: string | null;
  numbers: CallNumber[];
  mode: CallButtonMode;
  capeOrigin?: string | null;
  dial: string | null;
}) {
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [pending, start] = useTransition();
  const once = useRef(false);
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const show = (res: StartCallResult | DialClaim, e164?: string) => {
    if (res.ok) return setMsg({ text: "Ringing your phone: pick up and you are through to them.", ok: true });
    if ((res.reason === "no_agent" || res.reason === "not_configured") && e164) {
      window.location.href = `ct+tel:${e164}`;
      return;
    }
    const text = DIAL_REFUSED[res.reason] ?? REASON_TEXT[res.reason] ?? "Couldn't place the call";
    if (text) setMsg({ text, ok: false });
  };

  const place = (field: CallableField, e164: string) =>
    start(async () => {
      setMsg(null);
      show(await startCallAction(contactId, field), e164);
    });

  useEffect(() => {
    if (!dial || once.current) return;
    once.current = true;
    const rest = new URLSearchParams(params.toString());
    rest.delete("dial");
    router.replace(`${pathname}${rest.size ? `?${rest}` : ""}`, { scroll: false });
    if (cloudtalkOf(mode) !== "api") return;
    start(async () => show(await dialFromViewAction(dial), numbers[0]?.e164));
    // One attempt per page load; the server decides whether it may be made.
  }, []);

  return (
    <Card className="p-5 ring-2 ring-primary/25 v9:ring-1 v9:ring-[var(--fx-attention-edge)]">
      <h2 className="text-sm font-semibold text-foreground">Call {name} now</h2>
      {context ? <p className="mt-1 text-xs text-muted-foreground">{context}</p> : null}
      {numbers.length === 0 ? (
        <p className="mt-3 text-xs text-muted-foreground">No number to ring, or they are marked Do Not Call.</p>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          {numbers.map((n) => {
            const cls = buttonClass({ variant: "primary" });
            const inner = (
              <>
                {pending ? <Loader2 className="size-4 animate-spin" /> : <Phone className="size-4" />}
                {n.label} · {n.e164}
              </>
            );
            const cloudtalk = cloudtalkOf(mode);
            // The page already withheld a do-not-call contact's numbers.
            const capeHref = withCape(mode) ? capeDialHref({ capeOrigin, e164: n.e164, contactId, doNotCall: false }) : null;
            const cape = capeHref ? (
              <a key={`${n.field}-cape`} href={capeHref} target={CAPE_DIAL_WINDOW} rel="noopener" className={cls} title="Call from Phone">
                {inner}
              </a>
            ) : null;
            const ctCls = cape ? buttonClass({ variant: "secondary" }) : cls;
            const ctInner = cape ? (
              <>
                <Phone className="size-4" aria-hidden />
                CloudTalk
              </>
            ) : inner;
            const ct = cloudtalk === "api" ? (
              <button key={`${n.field}-ct`} type="button" className={ctCls} disabled={pending} onClick={() => place(n.field, n.e164)} title="Call with CloudTalk">
                {ctInner}
              </button>
            ) : cloudtalk === "desktop" ? (
              <a key={`${n.field}-ct`} href={`ct+tel:${n.e164}`} className={ctCls} title="Call with CloudTalk (desktop app)">
                {ctInner}
              </a>
            ) : null;
            if (cape || ct) return [cape, ct];
            // `off` is an instance with no CloudTalk: the phone's own dialler.
            return (
              <a key={n.field} href={`tel:${n.e164}`} className={cls}>
                {inner}
              </a>
            );
          })}
        </div>
      )}
      {msg ? <p className={cx("mt-2 text-xs", msg.ok ? "text-success-600" : "text-danger-600")}>{msg.text}</p> : null}
    </Card>
  );
}
