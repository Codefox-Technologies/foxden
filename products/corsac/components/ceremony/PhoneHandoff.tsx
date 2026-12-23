"use client";

import { useEffect, useState } from "react";
import styles from "./ceremony.module.css";
import { Button } from "@/packages/brand/react/controls";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/packages/brand/react/Dialog";

export interface HandoffPoll {
  state: "pending" | "captured" | "consumed" | "discarded";
  pngBase64?: string;
}

interface Minted {
  id: string;
  url: string;
  expiresAt: string;
}

/**
 * A poll, not a socket: a socket would be a second transport to operate and secure for a screen open at most
 * ten minutes.
 */
export default function PhoneHandoff({
  qrSvg,
  minted,
  onDecide,
  onCancel,
  poll,
}: {
  qrSvg: string;
  minted: Minted;
  onDecide(decision: "accept" | "discard"): Promise<void>;
  onCancel(): void;
  poll(): Promise<HandoffPoll>;
}) {
  const [{ state, pngBase64 }, setState] = useState<HandoffPoll>({ state: "pending" });
  const [busy, setBusy] = useState(false);
  // A dialog of its own, or it renders under the still-mounted adoption modal's backdrop.

  useEffect(() => {
    if (state !== "pending") return;
    let live = true;
    const timer = setInterval(() => {
      void poll()
        .then((s) => {
          if (live) setState(s);
        })
        .catch(() => {
          /* A dropped poll is not shown: the next one retries. */
        });
    }, 3000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [state, poll]);

  const decide = (decision: "accept" | "discard") => {
    setBusy(true);
    void onDecide(decision).finally(() => setBusy(false));
  };

  return (
    <Dialog open onClose={onCancel}>
      <DialogContent size="sm">
        {state === "captured" ? (
          <>
            <DialogTitle>A signature arrived from your phone</DialogTitle>
            {/*
             * Everything before this point is a proposal from a device that authenticated nothing, and the wording says
             * so.
             */}
            <DialogDescription>
              Check it before you accept. Anything drawn on a phone that scanned your code arrives
              here, so accept it only if it is yours.
            </DialogDescription>
            {pngBase64 && (
              // eslint-disable-next-line @next/next/no-img-element -- a data: URI of the phone's own ink, not a page asset
              <img className={styles.uploadPreview} src={`data:image/png;base64,${pngBase64}`} alt="The signature drawn on your phone" />
            )}
            <DialogFooter>
              <Button size="touch" disabled={busy} onClick={() => decide("discard")}>
                Discard
              </Button>
              <Button variant="primary" size="touch" loading={busy} onClick={() => decide("accept")}>
                Use this signature
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogTitle>Scan with your phone</DialogTitle>
            {/* eslint-disable-next-line react/no-danger -- our own generated SVG, no user input */}
            <div className={styles.handoffQr} dangerouslySetInnerHTML={{ __html: qrSvg }} />
            <DialogDescription>
              Draw on your phone, then come back here to accept it. The code works once and
              expires in ten minutes.
            </DialogDescription>
            <DialogFooter>
              <Button size="touch" onClick={onCancel}>
                Cancel
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
