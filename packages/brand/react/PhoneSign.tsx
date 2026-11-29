"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
// Relative and extensionless, for the reason BugReportDialog gives: it is the
// one form every consumer's bundler and tsc agree on. `../../shared` resolves
// both from the real path and through a product's committed symlinks.
import { createSignaturePad, pointIn, type SignaturePad } from "../../shared/src/signature/index";

type Phase = "resolving" | "ready" | "sending" | "done" | "dead";

type PhoneSignSlot =
  | "shell"
  | "title"
  | "note"
  | "error"
  | "canvas"
  | "actions"
  | "btn"
  | "btnPrimary";

/**
 * The phone leg of a signing handoff, drawn identically by Corsac and Pampas.
 *
 * Unlike the other screens here it is NOT written against `fx-*` classes, and
 * that is deliberate: the page is a light, thumb-sized surface whose ground,
 * canvas and primary fill are literal in each product's `phone.module.css`.
 * Pampas imports `den-dark.css`, so chassis vars would flip the canvas to ink
 * under a dark stroke on a dark-mode phone. The product passes its module as
 * `classes`; what differs besides that is which routes the phone talks to.
 */
export interface PhoneSignProps {
  /** Handoff code resolved to the desktop signing session. */
  code: string;
  /** POST `{ code }` → `{ id }`. */
  resolveUrl: string;
  /** POST `{ handoffId, pngBase64 }`. */
  deliverUrl: string;
  /** Product CSS module classes for the light phone surface and its controls. */
  classes: Partial<Record<PhoneSignSlot, string>>;
}

/**
 * Draw, then hand the image back. That is the entire capability.
 *
 * This screen never learns what is being signed, and the mark it uploads is a
 * PROPOSAL — the signer at the desktop looks at it and decides. Saying so here
 * matters: someone drawing on a phone should not believe they have just signed
 * something.
 */
export function PhoneSign({ code, resolveUrl, deliverUrl, classes }: PhoneSignProps) {
  const [phase, setPhase] = useState<Phase>("resolving");
  const [error, setError] = useState<string | null>(null);
  const [handoffId, setHandoffId] = useState<string | null>(null);
  const [hasInk, setHasInk] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const padRef = useRef<SignaturePad | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetch(resolveUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code }),
        });
        if (!res.ok) throw new Error(await serverError(res, "That code is not valid"));
        const body = (await res.json()) as { id: string };
        if (!live) return;
        setHandoffId(body.id);
        setPhase("ready");
      } catch (e) {
        if (!live) return;
        setError(e instanceof Error ? e.message : "That code is not valid");
        setPhase("dead");
      }
    })();
    return () => {
      live = false;
    };
  }, [code, resolveUrl]);

  // The shared pad, once the canvas exists. DPR capped at 2: the phone canvas
  // fills most of the screen, so a full 3x backing store turns even a modest
  // signature into a PNG that blows past the server's 200KB cap.
  useEffect(() => {
    if (phase !== "ready") return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const pad = createSignaturePad(canvas, { maxDpr: 2 });
    padRef.current = pad;
    return () => {
      pad.destroy();
      padRef.current = null;
    };
  }, [phase]);

  function onPointerDown(e: PointerEvent<HTMLCanvasElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    padRef.current?.begin(pointIn(e.currentTarget, e));
    setHasInk(true);
  }

  function onPointerMove(e: PointerEvent<HTMLCanvasElement>) {
    padRef.current?.extend(pointIn(e.currentTarget, e));
  }

  function onPointerUp() {
    padRef.current?.end();
  }

  function clear() {
    padRef.current?.clear();
    setHasInk(false);
  }

  async function send() {
    const dataUrl = padRef.current?.toPngDataUrl();
    if (!dataUrl || !handoffId) return;
    setPhase("sending");
    setError(null);
    try {
      const res = await fetch(deliverUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handoffId, pngBase64: dataUrl.split(",")[1] }),
      });
      if (!res.ok) throw new Error(await serverError(res, "Could not send"));
      setPhase("done");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send");
      setPhase("ready");
    }
  }

  if (phase === "resolving") {
    return <main className={classes.shell}><p className={classes.note}>Checking that code&hellip;</p></main>;
  }

  if (phase === "dead") {
    return (
      <main className={classes.shell}>
        <h1 className={classes.title}>That code is not valid</h1>
        <p className={classes.note}>
          It may have expired, or already been used. Go back to the computer you started on and
          ask for a new one.
        </p>
      </main>
    );
  }

  if (phase === "done") {
    return (
      <main className={classes.shell}>
        <h1 className={classes.title}>Sent</h1>
        {/* Said plainly: drawing here did not sign anything. */}
        <p className={classes.note}>
          Your signature is on the computer you started on. Check it there and accept it to
          finish signing. You can close this page.
        </p>
      </main>
    );
  }

  return (
    <main className={classes.shell}>
      <h1 className={classes.title}>Draw your signature</h1>
      <canvas
        ref={canvasRef}
        className={classes.canvas}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      />
      {error && (
        <p className={classes.error} role="alert">
          {error}
        </p>
      )}
      <p className={classes.note}>
        It goes back to the computer you started on. You will accept it there.
      </p>
      <div className={classes.actions}>
        <button type="button" className={classes.btn} onClick={clear} disabled={!hasInk}>
          Clear
        </button>
        <button
          type="button"
          className={classes.btnPrimary}
          onClick={() => void send()}
          disabled={!hasInk || phase === "sending"}
        >
          {phase === "sending" ? "Sending…" : "Send to my computer"}
        </button>
      </div>
    </main>
  );
}

/**
 * The route's own `error` string when it sent one, else the fallback. Corsac's
 * routes send human copy under `error`; Pampas' send a machine `code` and no
 * `error`, so Pampas lands on the fallback, as it always did.
 */
async function serverError(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: unknown };
  return typeof body.error === "string" ? body.error : fallback;
}
