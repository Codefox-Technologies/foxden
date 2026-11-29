"use client";

import { toast } from "@brand/react/toast-store";
import { useToastError } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { Loader2, Phone, PhoneOutgoing } from "lucide-react";
import { buttonClass } from "@brand/react/controls";
import { cx } from "@/components/ui";
import { startCallAction } from "./actions";
import type { CallableField, StartCallResult } from "@/modules/calls/click-to-call";
import { CAPE_DIAL_WINDOW, capeDialHref, cloudtalkOf, withCape, type CallButtonMode, type CloudTalkMode } from "@/modules/calls/cape-dial";

const ICON_CLASS =
  "inline-flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground/60 fx-press hover:bg-secondary hover:text-accent-700";

/** Friendly text for the states the rep should see (the two "fall back to the
 * desktop link" reasons never reach here — they redirect instead). */
export const REASON_TEXT: Record<string, string> = {
  agent_offline: "Your CloudTalk phone is offline; open the app",
  agent_busy: "You're already on a call",
  rate_limited: "Too many calls just now; try again",
  invalid_number: "That number can't be dialled",
  no_number: "No number to call",
  do_not_call: "Marked Do Not Call",
  error: "Couldn't place the call: try again",
};

/**
 * Click-to-call button beside a phone number. In `apiMode` it rings the rep's
 * CloudTalk phone via the Make Call API (which then dials the client); otherwise —
 * or if the rep isn't set up — it's a `ct+tel:` link that opens the CloudTalk
 * desktop app. The caller only renders this when the number normalises and the
 * contact isn't Do-Not-Call; the server re-checks DNC regardless.
 */
export function CallButton({
  contactId,
  field,
  e164,
  mode,
  capeOrigin = null,
  label,
}: {
  contactId: string;
  field: CallableField;
  e164: string;
  /** Drawn as a labelled primary button (the lead page's header) instead of the icon beside a number. */
  label?: string;
  /**
   * `api` rings the rep's phone through the Make Call API; `desktop` is the
   * `ct+tel:` link; `off` is an instance with no CloudTalk at all, which draws
   * nothing. `cape+api` / `cape+desktop` draw Cape's button with
   * CloudTalk's beside it.
   *
   * A three-state mode rather than the old `apiMode: boolean` because "off"
   * has to be impossible to forget: with a boolean, every caller that did not
   * think about it rendered a button that opens a URL scheme nothing on the
   * machine handles.
   */
  mode: CallButtonMode;
  /**
   * Stage 9: `cape` opens Cape's hand-off window (`/console/dial`), which passes
   * the number to the agent's open console; the agent presses Call there (D26).
   * Fennec never dials through Cape itself.
   */
  capeOrigin?: string | null;
}) {
  if (mode === "off") return null;
  const cloudtalk = cloudtalkOf(mode);
  // The caller already withheld the number of a do-not-call contact.
  const capeHref = withCape(mode) ? capeDialHref({ capeOrigin, e164, contactId, doNotCall: false }) : null;
  const both = !!capeHref && !!cloudtalk;
  const cape = capeHref ? (
    // A named window, so a second press reuses it; noopener because Cape's
    // page talks to its console over its own BroadcastChannel, never to us.
    <a href={capeHref} target={CAPE_DIAL_WINDOW} rel="noopener" title="Call with Cape" aria-label={label ? undefined : "Call with Cape"}
      className={label ? buttonClass({ variant: "primary" }) : ICON_CLASS}>
      {both ? <PhoneOutgoing className={label ? "size-4" : "size-3"} aria-hidden /> : <Phone className={label ? "size-4" : "size-3"} aria-hidden={label ? true : undefined} />}
      {label}
    </a>
  ) : null;
  if (!cloudtalk) return cape;
  const ct = <CloudTalkButton contactId={contactId} field={field} e164={e164} mode={cloudtalk} label={both && label ? "CloudTalk" : label} named={both} />;
  return cape ? <span className="inline-flex items-center gap-1">{cape}{ct}</span> : ct;
}

/** CloudTalk's button: the Make Call API (`api`), or the `ct+tel:` link that opens its desktop app. */
function CloudTalkButton({ contactId, field, e164, mode, label, named }: {
  contactId: string; field: CallableField; e164: string; mode: CloudTalkMode; label?: string;
  /** Beside Cape's button: its name says CloudTalk, and a labelled one is the quieter of the two. */
  named: boolean;
}) {
  const dialUri = `ct+tel:${e164}`;
  const [pending, start] = useTransition();
  const tt = useTranslations("common.toast");
  const fail = useToastError();

  const look = label ? buttonClass({ variant: named ? "secondary" : "primary" }) : ICON_CLASS;
  const icon = label ? "size-4" : "size-3";
  const name = named ? "Call with CloudTalk" : "Call";

  if (mode === "desktop") {
    return (
      <a href={dialUri} title="Call with CloudTalk (desktop app)" aria-label={label ? undefined : name} className={look}>
        <Phone className={icon} aria-hidden={label ? true : undefined} />
        {label}
      </a>
    );
  }

  const onClick = () =>
    start(async () => {
      let res: StartCallResult;
      try {
        res = await startCallAction(contactId, field);
      } catch (error) {
        fail(tt("callFailed"), error);
        return;
      }
      if (res.ok) {
        toast(tt("ringing"));
      } else if (res.reason === "no_agent" || res.reason === "not_configured") {
        window.location.href = dialUri; // API path unavailable — open the desktop app
      } else {
        fail(tt("callFailed"), new Error(REASON_TEXT[res.reason] ?? "Couldn't place the call"));
      }
    });

  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        onClick={onClick}
        disabled={pending}
        title="Call with CloudTalk"
        aria-label={label ? undefined : name}
        className={look}
      >
        {pending ? <Loader2 className={cx(icon, "animate-spin")} /> : <Phone className={icon} aria-hidden={label ? true : undefined} />}
        {label}
      </button>
    </span>
  );
}
